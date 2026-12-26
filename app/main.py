"""API y servidor web de Finanzas (multiusuario)."""
import asyncio
import calendar
import csv
import hashlib
import io
import json
import math
import os
import re
import secrets
import sqlite3
from contextlib import asynccontextmanager
from datetime import date
from typing import List, Literal, Optional
from urllib.parse import urlsplit

from fastapi import Depends, FastAPI, File, Form, HTTPException, Query, Request, Response, UploadFile
from fastapi.responses import FileResponse, JSONResponse, StreamingResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field, field_validator

from . import auth as A
from . import backup as B
from .db import ICONS, adopt_orphan_accounts, db, init_db, seed_user_defaults
from .importer import StatementError, norm, parse_statement

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
STATIC_DIR = os.path.join(BASE_DIR, "static")
COOKIE_SECURE = os.environ.get("FINANZAS_COOKIE_SECURE", "0") == "1"
MAX_UPLOAD = 8 * 1024 * 1024
limiter = A.LoginLimiter()                                         # inicios de sesión, por IP
invite_limiter = A.LoginLimiter(max_fails=8, lock_seconds=15 * 60)  # códigos de invitación erróneos
_DUMMY_HASH = A.hash_password("no-existe")  # para que "usuario inexistente" tarde igual que "clave incorrecta"


@asynccontextmanager
async def lifespan(_app):
    init_db()
    # Primer usuario opcional por variables de entorno (solo si todavía no hay usuarios).
    pw = os.environ.get("FINANZAS_PASSWORD")
    if pw:
        with db() as con:
            if not A.has_users(con):
                create_user(con, os.environ.get("FINANZAS_USER", "admin"), "Propietario", pw, "owner")
    task = asyncio.create_task(B.scheduler())
    try:
        yield
    finally:
        task.cancel()


app = FastAPI(title="Finanzas", docs_url=None, redoc_url=None, openapi_url=None, lifespan=lifespan)


EXTRA_ORIGINS = {o.strip().lower() for o in os.environ.get("FINANZAS_ALLOWED_ORIGINS", "").split(",") if o.strip()}
SAFE_METHODS = {"GET", "HEAD", "OPTIONS"}


def _same_origin(url: str, host: str) -> bool:
    """¿La URL (Origin o Referer) apunta al mismo sitio que se está visitando?"""
    try:
        parts = urlsplit(url)
    except ValueError:
        return False
    if parts.scheme not in ("http", "https") or not parts.netloc:
        return False
    netloc = parts.netloc.lower()
    return netloc == host.lower() or f"{parts.scheme}://{netloc}" in EXTRA_ORIGINS


def _cross_site(request: Request) -> bool:
    """Defensa contra CSRF además de SameSite: una petición que modifica datos debe venir de esta misma página."""
    h = request.headers
    host = h.get("host", "")
    origin = h.get("origin")
    if origin is not None:
        return not _same_origin(origin, host)
    referer = h.get("referer")
    if referer:
        return not _same_origin(referer, host)
    return h.get("sec-fetch-site", "same-origin") not in ("same-origin", "none")


@app.middleware("http")
async def security_headers(request: Request, call_next):
    if request.method not in SAFE_METHODS and _cross_site(request):
        resp = JSONResponse({"detail": "Origen no permitido"}, status_code=403)
    else:
        resp = await call_next(request)
    resp.headers["X-Content-Type-Options"] = "nosniff"
    resp.headers["X-Frame-Options"] = "DENY"
    resp.headers["Referrer-Policy"] = "same-origin"
    resp.headers["Content-Security-Policy"] = (
        "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; "
        "script-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'"
    )
    if request.url.path.startswith("/api/"):
        resp.headers["Cache-Control"] = "no-store"
    elif request.url.path.startswith("/static/") or request.url.path in ("/", "/manifest.webmanifest", "/sw.js"):
        resp.headers["Cache-Control"] = "no-cache"
    return resp


# ------------------------------------------------------------------ sesión y permisos

SESSION_HEADER = "X-Nummus-Session"


def _session_token(request: Request):
    """La cookie manda; la cabecera es el respaldo para la app de Android."""
    return request.cookies.get(A.COOKIE) or request.headers.get(SESSION_HEADER)


def current_user(request: Request) -> dict:
    with db() as con:
        u = A.user_from_token(con, _session_token(request))
        if not u:
            raise HTTPException(401, "No autenticado")
        return dict(u)


def owner_only(user: dict = Depends(current_user)) -> dict:
    if user["role"] != "owner":
        raise HTTPException(403, "Solo el propietario puede hacer esto")
    return user


SIZES = ("normal", "grande", "enorme")
CORNERS = ("recta", "suave", "redonda")
MODES = ("auto", "light", "dark")
FONTS = ("sistema", "nunito", "quicksand", "baloo", "fredoka", "comfortaa", "lexend", "poppins")
BTNS = ("auto", "redondos", "suaves", "rectos")
DENSE = ("normal", "compacta")
MENUS = ("texto", "iconos")
EFFECTS = {"glow": 100, "tint": 20, "glass": 60}  # resplandor, color y transparencia de las tarjetas: el máximo de cada uno
MAX_THEMES = 12
PALETTE_RE = r"^(bosque|oceano|atardecer|lavanda|rosa|grafito|propia|t-[a-z-]{2,30})$"  # t-…: los temas listos de app.js
DEFAULT_PREFS = {"palette": "bosque", "mode": "auto", "anim": 1, "custom": None, "size": "normal", "corners": "suave",
                 "mine": [], "font": "sistema", "btns": "auto", "dense": "normal", "menu": "texto",
                 "glow": 0, "tint": 0, "glass": 0}
HEX_COLOR = r"^#[0-9a-fA-F]{6}$"
CUSTOM_KEYS = ("accent", "bg", "income", "expense")


def clean_colors(c) -> Optional[dict]:
    """Los cuatro colores de una gama y, si viene, el de avisos. None si algo no es un color."""
    if not isinstance(c, dict) or not all(re.fullmatch(HEX_COLOR, str(c.get(k, ""))) for k in CUSTOM_KEYS):
        return None
    out = {k: c[k] for k in CUSTOM_KEYS}
    if re.fullmatch(HEX_COLOR, str(c.get("warn", ""))):
        out["warn"] = c["warn"]
    return out


def user_prefs(u) -> dict:
    """Preferencias de apariencia, siempre con valores válidos (ignora lo que no reconozca)."""
    try:
        raw = json.loads(u["prefs"] or "{}")
    except (ValueError, KeyError, TypeError, IndexError):
        raw = {}
    if not isinstance(raw, dict):
        raw = {}
    p = {**DEFAULT_PREFS, "mine": []}
    if re.fullmatch(PALETTE_RE, str(raw.get("palette", ""))):
        p["palette"] = raw["palette"]
    if raw.get("anim") in (1, 2, 3):
        p["anim"] = raw["anim"]
    for key, options in (("mode", MODES), ("size", SIZES), ("corners", CORNERS), ("font", FONTS),
                         ("btns", BTNS), ("dense", DENSE), ("menu", MENUS)):
        if raw.get(key) in options:
            p[key] = raw[key]
    for key, top in EFFECTS.items():
        if type(raw.get(key)) is int and 0 <= raw[key] <= top:
            p[key] = raw[key]
    p["custom"] = clean_colors(raw.get("custom"))
    for t in raw["mine"][:MAX_THEMES] if isinstance(raw.get("mine"), list) else []:
        colors = clean_colors(t)
        if colors and isinstance(t.get("name"), str) and t["name"].strip():
            p["mine"].append({"name": t["name"].strip()[:30], **colors})
    if p["palette"] == "propia" and not p["custom"]:
        p["palette"] = DEFAULT_PREFS["palette"]
    return p


def public_user(u) -> dict:
    return {"id": u["id"], "username": u["username"], "display_name": u["display_name"], "role": u["role"],
            "email": u["email"] or "", "prefs": user_prefs(u)}


def my_role(con, user_id: int, account_id: int):
    r = con.execute(
        "SELECT role FROM account_members WHERE account_id=? AND user_id=?", (account_id, user_id)
    ).fetchone()
    return r["role"] if r else None


def require_account(con, user_id: int, account_id: int, owner: bool = False) -> str:
    """Confirma que el usuario ve la cuenta. No distingue «no existe» de «no es tuya» a propósito."""
    role = my_role(con, user_id, account_id)
    if role is None:
        raise HTTPException(404, "Cuenta no encontrada")
    if owner and role != "owner":
        raise HTTPException(403, "Solo quien creó la cuenta puede hacer esto")
    return role


ACCESS = "t.account_id IN (SELECT account_id FROM account_members WHERE user_id = ?)"
# Una cuenta es «compartida» cuando tiene más de una persona; si no, es privada.
_MEMBERS = "(SELECT COUNT(*) FROM account_members x WHERE x.account_id = t.account_id)"
Scope = Literal["private", "shared"]


def scope_sql(scope: str) -> str:
    return f"{_MEMBERS} > 1" if scope == "shared" else f"{_MEMBERS} = 1"


# ------------------------------------------------------------------ utilidades

MONTH_RE = re.compile(r"^\d{4}-(0[1-9]|1[0-2])$")


def month_bounds(m: str):
    if not m or not MONTH_RE.match(m):
        raise HTTPException(400, "Mes inválido (usa AAAA-MM)")
    y, mo = int(m[:4]), int(m[5:])
    return date(y, mo, 1).isoformat(), date(y + (mo == 12), mo % 12 + 1, 1).isoformat()


def shift_month(m: str, delta: int) -> str:
    y, mo = int(m[:4]), int(m[5:])
    idx = y * 12 + (mo - 1) + delta
    return f"{idx // 12:04d}-{idx % 12 + 1:02d}"


def parse_iso_date(s: str) -> str:
    try:
        return date.fromisoformat(s).isoformat()
    except Exception:
        raise HTTPException(400, f"Fecha inválida: {s!r}")


def check_amount(x: float) -> float:
    if not math.isfinite(x) or x == 0 or abs(x) >= 1e12:
        raise HTTPException(400, "Monto inválido")
    return round(float(x), 2)


def rows(cur):
    return [dict(r) for r in cur.fetchall()]


def load_rules(con, user_id):
    rules = [(norm(r["pattern"]), r["category_id"])
             for r in con.execute("SELECT pattern, category_id FROM rules WHERE user_id=?", (user_id,))]
    return sorted((r for r in rules if r[0]), key=lambda r: -len(r[0]))


def categorize(description: str, rules):
    d = norm(description)
    for pattern, cat in rules:
        if pattern in d:
            return cat
    return None


def apply_rules(con, user_id, rules) -> int:
    """Categoriza los movimientos sin categoría de las cuentas que el usuario puede ver."""
    n = 0
    for r in con.execute(
        f"SELECT t.id, t.description FROM transactions t WHERE t.category_id IS NULL AND {ACCESS}", (user_id,)
    ).fetchall():
        cat = categorize(r["description"], rules)
        if cat:
            con.execute("UPDATE transactions SET category_id=? WHERE id=?", (cat, r["id"]))
            n += 1
    return n


_EMAIL = re.compile(r"^[A-Za-z0-9._%+\-]+@[A-Za-z0-9](?:[A-Za-z0-9\-]*[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9\-]*[A-Za-z0-9])?)+$")


def clean_email(v: str) -> str:
    """Correo normalizado en minúsculas; '' si está vacío. Lanza ValueError si no es válido."""
    v = (v or "").strip().lower()
    if not v:
        return ""
    if len(v) > 120 or not _EMAIL.match(v):
        raise ValueError("Escribe un correo válido, por ejemplo nombre@correo.com")
    return v


def create_user(con, username, display_name, password, role, email: str = "") -> int:
    uname = A.clean_username(username)
    if not uname:
        raise HTTPException(400, "Usuario inválido: 3 a 30 caracteres con letras minúsculas, números, punto, guion o guion bajo")
    name = (display_name or "").strip()[:60] or uname
    try:
        cur = con.execute(
            "INSERT INTO users(username, display_name, pw_hash, role, email) VALUES (?,?,?,?,?)",
            (uname, name, A.hash_password(password), role, email or None),
        )
    except sqlite3.IntegrityError as e:
        if "email" in str(e).lower():
            raise HTTPException(409, "Ese correo ya está registrado")
        raise HTTPException(409, "Ese nombre de usuario ya está en uso")
    uid = cur.lastrowid
    if role == "owner":
        adopt_orphan_accounts(con, uid)  # restos de una instalación antigua sin terminar
    seed_user_defaults(con, uid)
    return uid


# ------------------------------------------------------------------ modelos

_CTRL = re.compile(r"[\x00-\x08\x0b-\x1f\x7f-\x9f\u200b-\u200f\u202a-\u202e\u2066-\u2069]")


def plain_name(v: str) -> str:
    """Nombres (cuenta, categoría, meta, persona): sin caracteres de control ni < >."""
    v = v.strip()
    if _CTRL.search(v) or "\n" in v or "\t" in v:
        raise ValueError("El texto contiene caracteres no permitidos")
    if "<" in v or ">" in v:
        raise ValueError("No uses los signos < o > en los nombres")
    return v


def plain_text(v: str) -> str:
    """Textos libres (descripción, nota): sin caracteres de control."""
    v = v.strip()
    if _CTRL.search(v.replace("\n", "").replace("\t", " ")):
        raise ValueError("El texto contiene caracteres no permitidos")
    return v

class SetupIn(BaseModel):
    username: str = Field(max_length=60)
    display_name: str = Field(default="", max_length=60)
    password: str = Field(min_length=8, max_length=200)
    email: str = Field(default="", max_length=120)

    _v_name = field_validator("display_name")(lambda cls, v: plain_name(v))
    _v_email = field_validator("email")(lambda cls, v: clean_email(v))


class LoginIn(BaseModel):
    username: str = Field(max_length=60)
    password: str = Field(max_length=200)


class RegisterIn(SetupIn):
    code: str = Field(default="", max_length=100)   # vacío si el registro está abierto


class OpenRegIn(BaseModel):
    open: bool


class ProfileIn(BaseModel):
    display_name: str = Field(min_length=1, max_length=60)
    username: str = Field(max_length=60)
    email: str = Field(default="", max_length=120)

    _v_name = field_validator("display_name")(lambda cls, v: plain_name(v))
    _v_email = field_validator("email")(lambda cls, v: clean_email(v))


class CustomColors(BaseModel):
    """Los colores de un tema propio; el resto de tonos los calcula la página."""
    accent: str = Field(pattern=HEX_COLOR)
    bg: str = Field(pattern=HEX_COLOR)
    income: str = Field(pattern=HEX_COLOR)
    expense: str = Field(pattern=HEX_COLOR)
    warn: Optional[str] = Field(default=None, pattern=HEX_COLOR)


class NamedTheme(CustomColors):
    name: str = Field(min_length=1, max_length=30)


class PrefsIn(BaseModel):
    palette: str = Field(default="bosque", pattern=PALETTE_RE)
    mode: Literal["auto", "light", "dark"] = "auto"
    anim: Literal[1, 2, 3] = 1
    custom: Optional[CustomColors] = None
    size: Literal["normal", "grande", "enorme"] = "normal"
    corners: Literal["recta", "suave", "redonda"] = "suave"
    mine: list[NamedTheme] = Field(default_factory=list, max_length=MAX_THEMES)
    font: Literal["sistema", "nunito", "quicksand", "baloo", "fredoka", "comfortaa", "lexend", "poppins"] = "sistema"
    btns: Literal["auto", "redondos", "suaves", "rectos"] = "auto"
    dense: Literal["normal", "compacta"] = "normal"
    menu: Literal["texto", "iconos"] = "texto"
    glow: int = Field(default=0, ge=0, le=EFFECTS["glow"])
    tint: int = Field(default=0, ge=0, le=EFFECTS["tint"])
    glass: int = Field(default=0, ge=0, le=EFFECTS["glass"])


class BackupCfgIn(BaseModel):
    enabled: bool
    freq: Literal["daily", "weekly", "monthly"] = "daily"
    keep: int = Field(default=7, ge=1, le=60)


class ChangePwIn(BaseModel):
    current: str = Field(max_length=200)
    new: str = Field(min_length=8, max_length=200)


class ResetPwIn(BaseModel):
    new: str = Field(min_length=8, max_length=200)


class UserPatchIn(BaseModel):
    disabled: bool


class InviteIn(BaseModel):
    kind: Literal["user", "account"]
    account_id: Optional[int] = None


class RedeemIn(BaseModel):
    code: str = Field(max_length=200)


class AccountIn(BaseModel):
    name: str = Field(min_length=1, max_length=60)
    kind: Literal["banco", "efectivo", "billetera", "tarjeta", "ahorro", "deuda", "otro"] = "banco"
    initial_balance: float = Field(default=0, ge=-1e12, le=1e12)
    archived: bool = False

    _v_name = field_validator("name")(lambda cls, v: plain_name(v))


class CategoryIn(BaseModel):
    name: str = Field(min_length=1, max_length=60)
    kind: Literal["ingreso", "gasto", "transferencia"]
    color: str = Field(default="#8a948e", pattern=r"^#[0-9a-fA-F]{6}$")
    icon: str = Field(default="", max_length=20)

    _v_name = field_validator("name")(lambda cls, v: plain_name(v))

    @field_validator("icon")
    @classmethod
    def _v_icon(cls, v):
        v = (v or "").strip()
        if v and v not in ICONS:
            raise ValueError("Icono desconocido")
        return v


class TransferIn(BaseModel):
    date: str
    amount: float = Field(gt=0, le=1e12)
    from_account_id: int
    to_account_id: int
    note: str = Field(default="", max_length=500)


class TxnIn(BaseModel):
    client_id: Optional[str] = Field(default=None, max_length=40, pattern=r"^[A-Za-z0-9_-]+$")
    date: str
    amount: float
    description: str = Field(default="", max_length=300)
    note: str = Field(default="", max_length=500)
    account_id: int
    category_id: Optional[int] = None

    _v_text = field_validator("description", "note")(lambda cls, v: plain_text(v))


class BudgetIn(BaseModel):
    amount: float = Field(ge=0, lt=1e12)


class RuleIn(BaseModel):
    pattern: str = Field(min_length=2, max_length=100)
    category_id: int
    apply_existing: bool = True

    _v_pat = field_validator("pattern")(lambda cls, v: plain_name(v))


class ImportRow(BaseModel):
    key: str = Field(min_length=8, max_length=64, pattern=r"^[0-9a-f]+$")
    date: str
    amount: float
    description: str = Field(default="", max_length=300)
    category_id: Optional[int] = None

    @field_validator("description")
    @classmethod
    def _clean(cls, v):  # los extractos pueden traer basura: se limpia en vez de rechazar
        return _CTRL.sub(" ", v).strip()


class ImportCommit(BaseModel):
    account_id: int
    filename: str = Field(default="", max_length=200)
    rows: List[ImportRow] = Field(max_length=20000)


class Categorize(BaseModel):
    ids: List[int] = Field(min_length=1, max_length=2000)
    category_id: Optional[int] = None


class ShortcutIn(BaseModel):
    label: str = Field(min_length=1, max_length=40)
    amount: float = Field(gt=0, le=1e12)
    category_id: Optional[int] = None
    account_id: int

    _v_label = field_validator("label")(lambda cls, v: plain_name(v))


class IdList(BaseModel):
    ids: List[int] = Field(min_length=1, max_length=500)


# ------------------------------------------------------------------ autenticación

@app.get("/healthz")
def healthz():
    return {"ok": True}


def _client_ip(request: Request) -> str:
    return request.client.host if request.client else "?"


def _set_session(con, response: Response, user) -> str:
    """Deja la cookie y devuelve el testigo, que la app de Android guarda aparte."""
    token = A.make_token(con, user)
    response.set_cookie(
        A.COOKIE, token, max_age=A.SESSION_TTL, httponly=True,
        samesite="lax", secure=COOKIE_SECURE, path="/",
    )
    return token


OPEN_REG_KEY = "registro_abierto"


def _open_registration(con) -> bool:
    """¿Cualquiera que alcance el servidor puede crearse un usuario? Lo decide el propietario."""
    r = con.execute("SELECT value FROM settings WHERE key=?", (OPEN_REG_KEY,)).fetchone()
    return bool(r) and r["value"] == "1"


@app.get("/api/auth/state")
def auth_state(request: Request):
    with db() as con:
        u = A.user_from_token(con, _session_token(request))
        return {"configured": A.has_users(con), "authenticated": bool(u),
                "open_registration": _open_registration(con), "user": public_user(u) if u else None}


@app.get("/api/settings/registro-abierto")
def get_open_registration(user: dict = Depends(current_user)):
    with db() as con:
        return {"open": _open_registration(con)}


@app.put("/api/settings/registro-abierto")
def set_open_registration(body: OpenRegIn, _owner: dict = Depends(owner_only)):
    with db() as con:
        con.execute("INSERT INTO settings(key, value) VALUES (?,?) "
                    "ON CONFLICT(key) DO UPDATE SET value=excluded.value",
                    (OPEN_REG_KEY, "1" if body.open else "0"))
    return {"open": body.open}


@app.post("/api/auth/setup")
def auth_setup(body: SetupIn, response: Response):
    """Crea el primer usuario (propietario). Solo funciona mientras no exista ninguno."""
    with db() as con:
        con.execute("BEGIN IMMEDIATE")
        if A.has_users(con):
            raise HTTPException(409, "La instalación ya está configurada")
        uid = create_user(con, body.username, body.display_name, body.password, "owner", body.email)
        token = _set_session(con, response, con.execute("SELECT * FROM users WHERE id=?", (uid,)).fetchone())
    return {"ok": True, "token": token}


@app.post("/api/auth/login")
def auth_login(body: LoginIn, request: Request, response: Response):
    ip = _client_ip(request)
    wait = limiter.check(ip)
    if wait:
        raise HTTPException(429, f"Demasiados intentos. Espera {wait // 60 + 1} min.")
    with db() as con:
        user = con.execute("SELECT * FROM users WHERE username=?", (body.username.strip().lower(),)).fetchone()
        ok = A.check_password(body.password, user["pw_hash"] if user else _DUMMY_HASH)
        if not user or not ok:
            limiter.fail(ip)
            raise HTTPException(401, "Usuario o contraseña incorrectos")
        if user["disabled"]:
            raise HTTPException(403, "Tu usuario está desactivado. Habla con quien administra la app.")
        limiter.ok(ip)
        token = _set_session(con, response, user)
    return {"ok": True, "token": token}


@app.post("/api/auth/logout")
def auth_logout(response: Response):
    response.delete_cookie(A.COOKIE, path="/")
    return {"ok": True}


@app.post("/api/auth/password")
def auth_password(body: ChangePwIn, response: Response, user: dict = Depends(current_user)):
    with db() as con:
        if not A.check_password(body.current, user["pw_hash"]):
            raise HTTPException(400, "La contraseña actual no coincide")
        con.execute("UPDATE users SET pw_hash=? WHERE id=?", (A.hash_password(body.new), user["id"]))
        token = _set_session(con, response, con.execute("SELECT * FROM users WHERE id=?", (user["id"],)).fetchone())
    return {"ok": True, "token": token}  # nueva sesión aquí; las demás sesiones de este usuario quedan invalidadas


@app.get("/api/me")
def me(user: dict = Depends(current_user)):
    return public_user(user)


@app.put("/api/me")
def update_me(body: ProfileIn, user: dict = Depends(current_user)):
    uname = A.clean_username(body.username)
    if not uname:
        raise HTTPException(400, "Usuario inválido: 3 a 30 caracteres con letras minúsculas, números, punto, guion o guion bajo")
    with db() as con:
        try:
            con.execute("UPDATE users SET username=?, display_name=?, email=? WHERE id=?",
                        (uname, body.display_name.strip(), body.email or None, user["id"]))
        except sqlite3.IntegrityError as e:
            if "email" in str(e).lower():
                raise HTTPException(409, "Ese correo ya está registrado")
            raise HTTPException(409, "Ese nombre de usuario ya está en uso")
    return {"ok": True}


@app.put("/api/me/prefs")
def update_prefs(body: PrefsIn, user: dict = Depends(current_user)):
    with db() as con:
        con.execute("UPDATE users SET prefs=? WHERE id=?", (json.dumps(body.model_dump()), user["id"]))
    return body.model_dump()


# ------------------------------------------------------------------ usuarios (solo propietario)

@app.get("/api/users")
def list_users(_owner: dict = Depends(owner_only)):
    with db() as con:
        return rows(con.execute(
            "SELECT id, username, display_name, role, disabled, created_at, COALESCE(email, '') AS email FROM users "
            "ORDER BY (role = 'owner') DESC, created_at, id"
        ))


@app.put("/api/users/{user_id}")
def patch_user(user_id: int, body: UserPatchIn, owner: dict = Depends(owner_only)):
    with db() as con:
        target = con.execute("SELECT id, role FROM users WHERE id=?", (user_id,)).fetchone()
        if not target:
            raise HTTPException(404, "Usuario no encontrado")
        if target["id"] == owner["id"] or target["role"] == "owner":
            raise HTTPException(400, "No puedes desactivar al propietario")
        con.execute("UPDATE users SET disabled=? WHERE id=?", (int(body.disabled), user_id))
    return {"ok": True}


@app.post("/api/users/{user_id}/reset-password")
def reset_user_password(user_id: int, body: ResetPwIn, owner: dict = Depends(owner_only)):
    """Para quien olvidó su contraseña: el propietario le fija una nueva (y se cierran sus sesiones)."""
    with db() as con:
        target = con.execute("SELECT id, role FROM users WHERE id=?", (user_id,)).fetchone()
        if not target:
            raise HTTPException(404, "Usuario no encontrado")
        if target["role"] == "owner":
            raise HTTPException(400, "Tu propia contraseña se cambia en «Mi usuario»")
        con.execute("UPDATE users SET pw_hash=? WHERE id=?", (A.hash_password(body.new), user_id))
    return {"ok": True}


# ------------------------------------------------------------------ invitaciones

def _find_invite(con, code: str):
    h = A.code_hash(code)
    if not h:
        return None
    return con.execute(
        "SELECT * FROM invites WHERE code_hash=? AND used_by IS NULL AND expires_at > datetime('now')", (h,)
    ).fetchone()


def _blocked(limiter_obj, key):
    wait = limiter_obj.check(key)
    if wait:
        raise HTTPException(429, f"Demasiados códigos incorrectos. Espera {wait // 60 + 1} min.")


@app.post("/api/invites")
def create_invite(body: InviteIn, user: dict = Depends(current_user)):
    with db() as con:
        if body.kind == "user":
            if user["role"] != "owner":
                raise HTTPException(403, "Solo el propietario puede invitar usuarios nuevos")
            account_id = None
        else:
            if body.account_id is None:
                raise HTTPException(400, "Falta la cuenta a compartir")
            require_account(con, user["id"], body.account_id, owner=True)
            account_id = body.account_id
        code = A.new_code()
        cur = con.execute(
            "INSERT INTO invites(code_hash, kind, account_id, created_by, expires_at) "
            f"VALUES (?,?,?,?, datetime('now','+{A.INVITE_DAYS} days'))",
            (A.code_hash(code), body.kind, account_id, user["id"]),
        )
        row = con.execute("SELECT expires_at FROM invites WHERE id=?", (cur.lastrowid,)).fetchone()
    return {"id": cur.lastrowid, "code": code, "kind": body.kind, "expires_at": row["expires_at"]}


@app.get("/api/invites")
def list_invites(user: dict = Depends(current_user)):
    """Invitaciones pendientes creadas por mí (el código solo se muestra al crearlas)."""
    with db() as con:
        return rows(con.execute(
            "SELECT i.id, i.kind, i.account_id, a.name AS account_name, i.created_at, i.expires_at "
            "FROM invites i LEFT JOIN accounts a ON a.id = i.account_id "
            "WHERE i.created_by=? AND i.used_by IS NULL AND i.expires_at > datetime('now') "
            "ORDER BY i.created_at DESC, i.id DESC", (user["id"],)
        ))


@app.delete("/api/invites/{invite_id}")
def revoke_invite(invite_id: int, user: dict = Depends(current_user)):
    with db() as con:
        cur = con.execute("DELETE FROM invites WHERE id=? AND created_by=?", (invite_id, user["id"]))
        if not cur.rowcount:
            raise HTTPException(404, "Invitación no encontrada")
    return {"ok": True}


@app.get("/api/invites/check")
def check_invite(code: str, request: Request):
    """Sin sesión: dice de qué es el código para mostrar la pantalla correcta (registro o unirse)."""
    ip = _client_ip(request)
    _blocked(invite_limiter, ip)
    with db() as con:
        inv = _find_invite(con, code)
        if not inv:
            invite_limiter.fail(ip)
            raise HTTPException(404, "Código inválido, vencido o ya usado")
        who = con.execute("SELECT display_name FROM users WHERE id=?", (inv["created_by"],)).fetchone()
        acc = con.execute("SELECT name FROM accounts WHERE id=?", (inv["account_id"],)).fetchone() if inv["account_id"] else None
    return {"kind": inv["kind"], "inviter": who["display_name"] if who else "", "account_name": acc["name"] if acc else None}


@app.post("/api/invites/redeem")
def redeem_invite(body: RedeemIn, user: dict = Depends(current_user)):
    """Usar un código de cuenta compartida: el usuario (ya registrado) recibe acceso a esa cuenta."""
    key = f"u{user['id']}"
    _blocked(invite_limiter, key)
    with db() as con:
        inv = _find_invite(con, body.code)
        if not inv:
            invite_limiter.fail(key)
            raise HTTPException(404, "Código inválido, vencido o ya usado")
        if inv["kind"] != "account":
            raise HTTPException(400, "Ese código es para crear un usuario nuevo, no para unirse a una cuenta")
        if my_role(con, user["id"], inv["account_id"]):
            raise HTTPException(409, "Ya tienes acceso a esa cuenta")
        con.execute("INSERT INTO account_members(account_id, user_id, role) VALUES (?,?, 'member')",
                    (inv["account_id"], user["id"]))
        used = con.execute("UPDATE invites SET used_by=?, used_at=datetime('now') WHERE id=? AND used_by IS NULL",
                           (user["id"], inv["id"]))
        if used.rowcount != 1:
            raise HTTPException(404, "Código inválido, vencido o ya usado")
        acc = con.execute("SELECT id, name FROM accounts WHERE id=?", (inv["account_id"],)).fetchone()
    return {"account_id": acc["id"], "account_name": acc["name"]}


@app.post("/api/auth/register")
def auth_register(body: RegisterIn, request: Request, response: Response):
    """Crear un usuario nuevo: con invitación del propietario, o libremente si él lo permitió."""
    ip = _client_ip(request)
    _blocked(invite_limiter, ip)
    with db() as con:
        abierto = _open_registration(con)
        inv = _find_invite(con, body.code) if body.code else None
        if not inv or inv["kind"] != "user":
            if not (abierto and not body.code):
                invite_limiter.fail(ip)
                raise HTTPException(400, "Invitación inválida, vencida o ya usada")
            inv = None
        uid = create_user(con, body.username, body.display_name, body.password, "member", body.email)
        if inv:
            used = con.execute("UPDATE invites SET used_by=?, used_at=datetime('now') WHERE id=? AND used_by IS NULL",
                               (uid, inv["id"]))
            if used.rowcount != 1:
                raise HTTPException(400, "Invitación inválida, vencida o ya usada")
        token = _set_session(con, response, con.execute("SELECT * FROM users WHERE id=?", (uid,)).fetchone())
    return {"ok": True, "token": token}


# ------------------------------------------------------------------ cuentas

ACCOUNT_SQL = """
SELECT a.id, a.name, a.kind, a.initial_balance, a.archived, m.role AS my_role,
       a.initial_balance + COALESCE(SUM(t.amount), 0) AS balance,
       COUNT(t.id) AS tx_count
FROM accounts a
JOIN account_members m ON m.account_id = a.id AND m.user_id = ?
LEFT JOIN transactions t ON t.account_id = a.id
{where} GROUP BY a.id ORDER BY a.archived, a.name
"""


def accounts_for(con, user_id: int, include_archived: bool = True):
    out = rows(con.execute(ACCOUNT_SQL.format(where="" if include_archived else "WHERE a.archived = 0"), (user_id,)))
    if out:
        ids = [a["id"] for a in out]
        members = {}
        for r in con.execute(
            "SELECT m.account_id, u.id AS user_id, u.display_name AS name, m.role FROM account_members m "
            f"JOIN users u ON u.id = m.user_id WHERE m.account_id IN ({','.join('?' * len(ids))}) "
            "ORDER BY (m.role = 'owner') DESC, m.joined_at, u.id", ids
        ):
            members.setdefault(r["account_id"], []).append(
                {"user_id": r["user_id"], "name": r["name"], "role": r["role"]})
        for a in out:
            a["balance"] = round(a["balance"], 2)
            a["members"] = members.get(a["id"], [])
            a["shared"] = len(a["members"]) > 1
    return out


def _name_taken(con, user_id: int, name: str, exclude_id: Optional[int] = None) -> bool:
    return con.execute(
        "SELECT 1 FROM accounts a JOIN account_members m ON m.account_id = a.id AND m.user_id = ? "
        "WHERE lower(a.name) = lower(?) AND a.id != ?", (user_id, name, exclude_id or -1)
    ).fetchone() is not None


@app.get("/api/accounts")
def list_accounts(user: dict = Depends(current_user)):
    with db() as con:
        return accounts_for(con, user["id"])


@app.post("/api/accounts")
def create_account(body: AccountIn, user: dict = Depends(current_user)):
    name = body.name.strip()
    with db() as con:
        if _name_taken(con, user["id"], name):
            raise HTTPException(409, "Ya tienes una cuenta con ese nombre")
        cur = con.execute(
            "INSERT INTO accounts(name, kind, initial_balance, owner_id) VALUES (?,?,?,?)",
            (name, body.kind, body.initial_balance, user["id"]),
        )
        con.execute("INSERT INTO account_members(account_id, user_id, role) VALUES (?,?, 'owner')",
                    (cur.lastrowid, user["id"]))
    return {"id": cur.lastrowid}


@app.put("/api/accounts/{account_id}")
def update_account(account_id: int, body: AccountIn, user: dict = Depends(current_user)):
    name = body.name.strip()
    with db() as con:
        require_account(con, user["id"], account_id, owner=True)
        if _name_taken(con, user["id"], name, account_id):
            raise HTTPException(409, "Ya tienes una cuenta con ese nombre")
        con.execute(
            "UPDATE accounts SET name=?, kind=?, initial_balance=?, archived=? WHERE id=?",
            (name, body.kind, body.initial_balance, int(body.archived), account_id),
        )
    return {"ok": True}


@app.delete("/api/accounts/{account_id}")
def delete_account(account_id: int, user: dict = Depends(current_user)):
    with db() as con:
        require_account(con, user["id"], account_id, owner=True)
        if con.execute("SELECT 1 FROM transactions WHERE account_id=? LIMIT 1", (account_id,)).fetchone():
            raise HTTPException(409, "La cuenta tiene movimientos: archívala en lugar de borrarla")
        con.execute("DELETE FROM accounts WHERE id=?", (account_id,))
    return {"ok": True}


@app.delete("/api/accounts/{account_id}/members/{member_id}")
def remove_member(account_id: int, member_id: int, user: dict = Depends(current_user)):
    """Salir de una cuenta compartida (uno mismo) o quitar a alguien (quien la creó)."""
    with db() as con:
        role = require_account(con, user["id"], account_id)
        target_role = my_role(con, member_id, account_id)
        if target_role is None:
            raise HTTPException(404, "Esa persona no tiene acceso a la cuenta")
        if target_role == "owner":
            raise HTTPException(400, "Quien creó la cuenta no puede salir de ella: archívala o bórrala")
        if member_id != user["id"] and role != "owner":
            raise HTTPException(403, "Solo quien creó la cuenta puede quitar a otras personas")
        con.execute("DELETE FROM account_members WHERE account_id=? AND user_id=?", (account_id, member_id))
    return {"ok": True}


# ------------------------------------------------------------------ categorías (compartidas por todos)

@app.get("/api/categories")
def list_categories(_user: dict = Depends(current_user)):
    with db() as con:
        return rows(con.execute(
            "SELECT id, name, kind, color, icon FROM categories "
            "ORDER BY CASE kind WHEN 'gasto' THEN 0 WHEN 'ingreso' THEN 1 ELSE 2 END, name"
        ))


@app.post("/api/categories")
def create_category(body: CategoryIn, _user: dict = Depends(current_user)):
    with db() as con:
        try:
            cur = con.execute(
                "INSERT INTO categories(name, kind, color, icon) VALUES (?,?,?,?)",
                (body.name.strip(), body.kind, body.color, body.icon),
            )
        except sqlite3.IntegrityError:
            raise HTTPException(409, "Ya existe esa categoría")
    return {"id": cur.lastrowid}


@app.put("/api/categories/{cat_id}")
def update_category(cat_id: int, body: CategoryIn, _owner: dict = Depends(owner_only)):
    with db() as con:
        try:
            cur = con.execute(
                "UPDATE categories SET name=?, kind=?, color=?, icon=? WHERE id=?",
                (body.name.strip(), body.kind, body.color, body.icon, cat_id),
            )
        except sqlite3.IntegrityError:
            raise HTTPException(409, "Ya existe esa categoría")
        if not cur.rowcount:
            raise HTTPException(404, "Categoría no encontrada")
    return {"ok": True}


@app.delete("/api/categories/{cat_id}")
def delete_category(cat_id: int, _owner: dict = Depends(owner_only)):
    with db() as con:
        con.execute("DELETE FROM categories WHERE id=?", (cat_id,))  # movimientos quedan sin categoría
    return {"ok": True}


# ------------------------------------------------------------------ movimientos

def _check_category(con, category_id):
    if category_id is not None and not con.execute("SELECT 1 FROM categories WHERE id=?", (category_id,)).fetchone():
        raise HTTPException(400, "Categoría inexistente")


def _tx_filters(user_id, month, date_from, date_to, account_id, category_id, kind, q, scope="private",
                import_id=None):
    where, params = [ACCESS, scope_sql(scope)], [user_id]
    if month:
        start, end = month_bounds(month)
        where.append("t.date >= ? AND t.date < ?")
        params += [start, end]
    if date_from:
        where.append("t.date >= ?")
        params.append(parse_iso_date(date_from))
    if date_to:
        where.append("t.date <= ?")
        params.append(parse_iso_date(date_to))
    if account_id:
        where.append("t.account_id = ?")
        params.append(account_id)
    if category_id == "none":
        where.append("t.category_id IS NULL")
    elif category_id:
        try:
            params.append(int(category_id))
        except ValueError:
            raise HTTPException(400, "Categoría inválida")
        where.append("t.category_id = ?")
    if kind == "ingreso":
        where.append("t.amount > 0")
    elif kind == "gasto":
        where.append("t.amount < 0")
    elif kind == "transferencia":
        where.append("c.kind = 'transferencia'")
    if import_id:
        where.append("t.import_id = ?")
        params.append(import_id)
    if q:
        like = "%" + q.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_") + "%"
        where.append("(t.description LIKE ? ESCAPE '\\' OR t.note LIKE ? ESCAPE '\\')")
        params += [like, like]
    return " AND ".join(where), params


@app.get("/api/transactions")
def list_transactions(
    month: Optional[str] = None, date_from: Optional[str] = None, date_to: Optional[str] = None,
    account_id: Optional[int] = None, category_id: Optional[str] = None,
    kind: Optional[str] = None, q: Optional[str] = None, scope: Scope = "private",
    import_id: Optional[int] = None,
    limit: int = Query(100, ge=1, le=500), offset: int = Query(0, ge=0),
    user: dict = Depends(current_user),
):
    where, params = _tx_filters(user["id"], month, date_from, date_to, account_id, category_id, kind, q, scope,
                                import_id)
    join = ("FROM transactions t LEFT JOIN categories c ON c.id = t.category_id "
            "JOIN accounts a ON a.id = t.account_id LEFT JOIN users u ON u.id = t.created_by")
    with db() as con:
        agg = con.execute(
            # lo que va o viene del ahorro no es gasto ni ingreso
            "SELECT COUNT(*) AS n, COALESCE(SUM(CASE WHEN t.amount>0 AND t.source!='saving' THEN t.amount END),0) AS inc, "
            f"COALESCE(-SUM(CASE WHEN t.amount<0 AND t.source!='saving' THEN t.amount END),0) AS exp {join} WHERE {where}", params
        ).fetchone()
        items = rows(con.execute(
            "SELECT t.id, t.date, t.amount, t.description, t.note, t.account_id, t.category_id, t.source, t.transfer_id, "
            "(SELECT e.goal_id FROM savings_entries e WHERE e.tx_id = t.id) AS goal_id, "
            "t.created_by, u.display_name AS created_by_name, "
            "(SELECT COUNT(*) FROM account_members x WHERE x.account_id = t.account_id) > 1 AS shared, "
            "c.name AS category_name, c.color AS category_color, c.kind AS category_kind, c.icon AS category_icon, a.name AS account_name "
            f"{join} WHERE {where} ORDER BY t.date DESC, t.id DESC LIMIT ? OFFSET ?",
            params + [limit, offset],
        ))
    for it in items:
        it["shared"] = bool(it["shared"])
    return {"items": items, "total": agg["n"], "income": round(agg["inc"], 2), "expense": round(agg["exp"], 2)}


@app.post("/api/transactions")
def create_transaction(body: TxnIn, user: dict = Depends(current_user)):
    d, amt = parse_iso_date(body.date), check_amount(body.amount)
    with db() as con:
        require_account(con, user["id"], body.account_id)
        _check_category(con, body.category_id)
        if body.client_id:  # reenvío de algo anotado sin conexión: ya está guardado
            old = con.execute("SELECT id FROM transactions WHERE client_id=?", (body.client_id,)).fetchone()
            if old:
                return {"id": old["id"], "duplicate": True}
        cat = body.category_id
        if cat is None and body.description:
            cat = categorize(body.description, load_rules(con, user["id"]))
        cur = con.execute(
            "INSERT INTO transactions(date, amount, description, note, account_id, category_id, source, created_by, "
            "client_id) VALUES (?,?,?,?,?,?, 'manual', ?, ?)",
            (d, amt, body.description, body.note, body.account_id, cat, user["id"], body.client_id),
        )
    return {"id": cur.lastrowid}


def _tx_account(con, user_id, tx_id):
    row = con.execute("SELECT account_id FROM transactions WHERE id=?", (tx_id,)).fetchone()
    if not row or my_role(con, user_id, row["account_id"]) is None:
        raise HTTPException(404, "Movimiento no encontrado")
    return row["account_id"]


@app.put("/api/transactions/{tx_id}")
def update_transaction(tx_id: int, body: TxnIn, user: dict = Depends(current_user)):
    d, amt = parse_iso_date(body.date), check_amount(body.amount)
    with db() as con:
        _tx_account(con, user["id"], tx_id)
        if con.execute("SELECT transfer_id FROM transactions WHERE id=?", (tx_id,)).fetchone()["transfer_id"]:
            raise HTTPException(400, "Esto es una transferencia: edítala desde su propio formulario")
        if _linked_goals(con, [tx_id]):
            raise HTTPException(400, "Este movimiento es de una meta de ahorro: bórralo y vuelve a anotarlo desde Ahorro")
        require_account(con, user["id"], body.account_id)  # también la cuenta de destino si se movió
        _check_category(con, body.category_id)
        con.execute(
            "UPDATE transactions SET date=?, amount=?, description=?, note=?, account_id=?, category_id=? WHERE id=?",
            (d, amt, body.description, body.note, body.account_id, body.category_id, tx_id),
        )
    return {"ok": True}


@app.delete("/api/transactions/{tx_id}")
def delete_transaction(tx_id: int, user: dict = Depends(current_user)):
    with db() as con:
        _tx_account(con, user["id"], tx_id)
        goals = _linked_goals(con, [tx_id])
        tid = con.execute("SELECT transfer_id FROM transactions WHERE id=?", (tx_id,)).fetchone()["transfer_id"]
        if tid:  # una transferencia son dos movimientos: nunca se deja medio suelto
            con.execute("DELETE FROM transactions WHERE transfer_id=?", (tid,))
        else:
            con.execute("DELETE FROM transactions WHERE id=?", (tx_id,))
        _goals_after_delete(con, goals)
    return {"ok": True}


# ------------------------------------------------------------------ transferencias entre cuentas propias

def _transfer_category(con) -> Optional[int]:
    r = (con.execute("SELECT id FROM categories WHERE kind='transferencia' AND name='Transferencias propias'").fetchone()
         or con.execute("SELECT id FROM categories WHERE kind='transferencia' ORDER BY id LIMIT 1").fetchone())
    if r:
        return r["id"]
    cur = con.execute("INSERT INTO categories(name, kind, color, icon) "
                      "VALUES ('Transferencias propias','transferencia','#a0a7b4','swap')")
    return cur.lastrowid


def _transfer_rows(con, user_id, tid):
    rs = con.execute("SELECT id, account_id, amount FROM transactions WHERE transfer_id=?", (tid,)).fetchall()
    if len(rs) != 2 or any(my_role(con, user_id, r["account_id"]) is None for r in rs):
        raise HTTPException(404, "Transferencia no encontrada")
    return rs


def _write_transfer(con, user_id, body, tid):
    """Crea o reescribe las dos mitades de una transferencia."""
    if body.from_account_id == body.to_account_id:
        raise HTTPException(400, "Elige dos cuentas distintas")
    amt = check_amount(abs(body.amount))
    d = parse_iso_date(body.date)
    require_account(con, user_id, body.from_account_id)
    require_account(con, user_id, body.to_account_id)
    names = {
        r["id"]: r["name"] for r in con.execute(
            "SELECT id, name FROM accounts WHERE id IN (?,?)", (body.from_account_id, body.to_account_id))
    }
    cat = _transfer_category(con)
    desc = f"Transferencia: {names.get(body.from_account_id, '')} → {names.get(body.to_account_id, '')}"[:300]
    con.execute("DELETE FROM transactions WHERE transfer_id=?", (tid,))
    con.executemany(
        "INSERT INTO transactions(date, amount, description, note, account_id, category_id, source, created_by, "
        "transfer_id) VALUES (?,?,?,?,?,?, 'transfer', ?, ?)",
        [(d, -amt, desc, body.note, body.from_account_id, cat, user_id, tid),
         (d, amt, desc, body.note, body.to_account_id, cat, user_id, tid)],
    )


@app.post("/api/transfers")
def create_transfer(body: TransferIn, user: dict = Depends(current_user)):
    tid = secrets.token_hex(8)
    with db() as con:
        _write_transfer(con, user["id"], body, tid)
    return {"transfer_id": tid}


@app.get("/api/transfers/{tid}")
def get_transfer(tid: str, user: dict = Depends(current_user)):
    with db() as con:
        rs = _transfer_rows(con, user["id"], tid)
        full = {r["id"]: dict(con.execute(
            "SELECT date, amount, note, account_id FROM transactions WHERE id=?", (r["id"],)).fetchone()) for r in rs}
    out = list(full.values())
    src = next(x for x in out if x["amount"] < 0)
    dst = next(x for x in out if x["amount"] > 0)
    return {"transfer_id": tid, "date": src["date"], "amount": abs(src["amount"]), "note": src["note"],
            "from_account_id": src["account_id"], "to_account_id": dst["account_id"]}


@app.put("/api/transfers/{tid}")
def update_transfer(tid: str, body: TransferIn, user: dict = Depends(current_user)):
    with db() as con:
        _transfer_rows(con, user["id"], tid)
        _write_transfer(con, user["id"], body, tid)
    return {"ok": True}


@app.delete("/api/transfers/{tid}")
def delete_transfer(tid: str, user: dict = Depends(current_user)):
    with db() as con:
        _transfer_rows(con, user["id"], tid)
        con.execute("DELETE FROM transactions WHERE transfer_id=?", (tid,))
    return {"ok": True}


@app.post("/api/transactions/delete")
def delete_transactions(body: IdList, user: dict = Depends(current_user)):
    """Borra varios de una vez. Si alguno es una transferencia, se va con su pareja."""
    ids = list(dict.fromkeys(body.ids))
    with db() as con:
        mine, tids = [], set()
        for r in con.execute(
            f"SELECT id, account_id, transfer_id FROM transactions WHERE id IN ({','.join('?' * len(ids))})", ids
        ):
            if my_role(con, user["id"], r["account_id"]) is None:
                continue
            mine.append(r["id"])
            if r["transfer_id"]:
                tids.add(r["transfer_id"])
        if not mine:
            raise HTTPException(404, "No encontré esos movimientos")
        goals = _linked_goals(con, mine)
        n = con.execute(f"DELETE FROM transactions WHERE id IN ({','.join('?' * len(mine))})", mine).rowcount
        for t in tids:
            n += con.execute("DELETE FROM transactions WHERE transfer_id=?", (t,)).rowcount
        _goals_after_delete(con, goals)
    return {"deleted": n}


@app.post("/api/transactions/categorize")
def categorize_transactions(body: Categorize, user: dict = Depends(current_user)):
    """Pone la misma categoría a varios movimientos (los que el usuario pueda ver)."""
    ids = list(dict.fromkeys(body.ids))
    with db() as con:
        _check_category(con, body.category_id)
        mine = [r["id"] for r in con.execute(
            f"SELECT id, account_id FROM transactions WHERE id IN ({','.join('?' * len(ids))})", ids)
            if my_role(con, user["id"], r["account_id"]) is not None]
        if not mine:
            raise HTTPException(404, "No encontré esos movimientos")
        n = con.execute(
            f"UPDATE transactions SET category_id=? WHERE id IN ({','.join('?' * len(mine))}) "
            "AND id NOT IN (SELECT tx_id FROM savings_entries WHERE tx_id IS NOT NULL)",  # un abono no pasa a ser gasto
            [body.category_id] + mine).rowcount
    return {"updated": n}


# ------------------------------------------------------------------ atajos de gasto frecuente

@app.get("/api/shortcuts")
def list_shortcuts(user: dict = Depends(current_user)):
    with db() as con:
        return rows(con.execute(
            "SELECT s.id, s.label, s.amount, s.category_id, s.account_id, c.name AS category_name, "
            "c.color AS category_color, c.icon AS category_icon, a.name AS account_name, a.kind AS account_kind "
            "FROM shortcuts s LEFT JOIN categories c ON c.id = s.category_id "
            "JOIN accounts a ON a.id = s.account_id "
            "WHERE s.user_id = ? AND a.archived = 0 ORDER BY s.position, s.id", (user["id"],)
        ))


@app.post("/api/shortcuts")
def create_shortcut(body: ShortcutIn, user: dict = Depends(current_user)):
    with db() as con:
        require_account(con, user["id"], body.account_id)
        _check_category(con, body.category_id)
        n = con.execute("SELECT COUNT(*) FROM shortcuts WHERE user_id=?", (user["id"],)).fetchone()[0]
        if n >= 12:
            raise HTTPException(400, "Puedes tener hasta 12 atajos")
        cur = con.execute(
            "INSERT INTO shortcuts(user_id, label, amount, category_id, account_id, position) VALUES (?,?,?,?,?,?)",
            (user["id"], body.label.strip(), check_amount(abs(body.amount)), body.category_id, body.account_id, n),
        )
    return {"id": cur.lastrowid}


@app.put("/api/shortcuts/{sc_id}")
def update_shortcut(sc_id: int, body: ShortcutIn, user: dict = Depends(current_user)):
    with db() as con:
        require_account(con, user["id"], body.account_id)
        _check_category(con, body.category_id)
        cur = con.execute(
            "UPDATE shortcuts SET label=?, amount=?, category_id=?, account_id=? WHERE id=? AND user_id=?",
            (body.label.strip(), check_amount(abs(body.amount)), body.category_id, body.account_id,
             sc_id, user["id"]),
        )
        if not cur.rowcount:
            raise HTTPException(404, "Atajo no encontrado")
    return {"ok": True}


@app.delete("/api/shortcuts/{sc_id}")
def delete_shortcut(sc_id: int, user: dict = Depends(current_user)):
    with db() as con:
        con.execute("DELETE FROM shortcuts WHERE id=? AND user_id=?", (sc_id, user["id"]))
    return {"ok": True}


# ------------------------------------------------------------------ resumen

@app.get("/api/summary")
def summary(month: str, scope: Scope = "private", user: dict = Depends(current_user)):
    start, end = month_bounds(month)
    uid = user["id"]
    base = ("FROM transactions t LEFT JOIN categories c ON c.id = t.category_id "
            f"WHERE {ACCESS} AND {scope_sql(scope)} AND t.date >= ? AND t.date < ? AND COALESCE(c.kind,'') != 'transferencia'")
    with db() as con:
        def totals(s, e):
            r = con.execute(
                "SELECT COALESCE(SUM(CASE WHEN t.amount>0 THEN t.amount END),0) AS inc, "
                f"COALESCE(-SUM(CASE WHEN t.amount<0 THEN t.amount END),0) AS exp {base}", (uid, s, e)
            ).fetchone()
            return round(r["inc"], 2), round(r["exp"], 2)

        income, expense = totals(start, end)
        prev_inc, prev_exp = totals(*month_bounds(shift_month(month, -1)))

        def by_cat(sign):
            cond = "t.amount < 0" if sign < 0 else "t.amount > 0"
            return [
                {"id": r["id"], "name": r["name"], "color": r["color"], "total": round(r["total"], 2)}
                for r in con.execute(
                    "SELECT c.id AS id, COALESCE(c.name,'Sin categoría') AS name, "
                    f"COALESCE(c.color,'#9aa39d') AS color, ABS(SUM(t.amount)) AS total {base} AND {cond} "
                    "GROUP BY c.id ORDER BY total DESC", (uid, start, end)
                )
            ]

        days = calendar.monthrange(int(month[:4]), int(month[5:]))[1]
        daily = {d: {"d": d, "expense": 0.0, "income": 0.0} for d in range(1, days + 1)}
        for r in con.execute(
            "SELECT CAST(substr(t.date, 9, 2) AS INTEGER) AS d, "
            "COALESCE(-SUM(CASE WHEN t.amount<0 THEN t.amount END),0) AS exp, "
            f"COALESCE(SUM(CASE WHEN t.amount>0 THEN t.amount END),0) AS inc {base} GROUP BY d", (uid, start, end)
        ):
            daily[r["d"]] = {"d": r["d"], "expense": round(r["exp"], 2), "income": round(r["inc"], 2)}

        first = shift_month(month, -5)
        trend_map = {
            r["m"]: r for r in con.execute(
                "SELECT substr(t.date,1,7) AS m, "
                "COALESCE(SUM(CASE WHEN t.amount>0 THEN t.amount END),0) AS inc, "
                f"COALESCE(-SUM(CASE WHEN t.amount<0 THEN t.amount END),0) AS exp {base} GROUP BY m",
                (uid, month_bounds(first)[0], end),
            )
        }
        trend = []
        for i in range(-5, 1):
            m = shift_month(month, i)
            r = trend_map.get(m)
            trend.append({"month": m, "income": round(r["inc"], 2) if r else 0, "expense": round(r["exp"], 2) if r else 0})

        top = rows(con.execute(
            "SELECT t.id, t.date, t.description, ABS(t.amount) AS amount, "
            "COALESCE(c.name,'Sin categoría') AS category, COALESCE(c.color,'#9aa39d') AS color "
            f"{base} AND t.amount < 0 ORDER BY t.amount ASC LIMIT 6", (uid, start, end)
        ))

        exp_cats, inc_cats = by_cat(-1), by_cat(1)
        spent = {r["id"]: r["total"] for r in exp_cats if r["id"] is not None}
        budgets = []
        for r in (con.execute(
            "SELECT b.category_id, b.amount, c.name, c.color FROM budgets b "
            "JOIN categories c ON c.id = b.category_id WHERE b.user_id = ? ORDER BY c.name", (uid,)
        ) if scope == "private" else []):  # los presupuestos son personales: no aplican a cuentas compartidas
            s = spent.get(r["category_id"], 0.0)
            budgets.append({"category_id": r["category_id"], "name": r["name"], "color": r["color"],
                            "budget": r["amount"], "spent": s, "pct": round(100 * s / r["amount"], 1) if r["amount"] else 0})
        budgets.sort(key=lambda b: -b["pct"])

        uncategorized = con.execute(
            f"SELECT COUNT(*) FROM transactions t WHERE {ACCESS} AND {scope_sql(scope)} AND t.category_id IS NULL "
            "AND t.date >= ? AND t.date < ?", (uid, start, end)
        ).fetchone()[0]
        accounts = [a for a in accounts_for(con, uid, include_archived=False) if a["shared"] == (scope == "shared")]
        # Solo lo que salió de una cuenta: lo anotado «sin mover cuentas» podría seguir contado en el saldo.
        apart = con.execute("SELECT COALESCE(SUM(e.amount),0) FROM savings_entries e JOIN savings_goals g ON g.id = e.goal_id "
                            "WHERE g.user_id=? AND e.tx_id IS NOT NULL", (uid,)).fetchone()[0] if scope == "private" else 0

    return {
        "scope": scope, "month": month, "income": income, "expense": expense, "net": round(income - expense, 2),
        "savings_rate": round(100 * (income - expense) / income, 1) if income > 0 else None,
        "prev": {"income": prev_inc, "expense": prev_exp},
        "expense_by_category": exp_cats, "income_by_category": inc_cats,
        "daily": list(daily.values()), "trend": trend, "top_expenses": top,
        "budgets": budgets, "uncategorized": uncategorized, "accounts": accounts,
        "saved_apart": round(max(apart, 0), 2),
    }


# ------------------------------------------------------------------ ahorro (metas personales)

class GoalIn(BaseModel):
    name: str = Field(min_length=1, max_length=60)
    target: float = Field(gt=0, lt=1e12)
    deadline: Optional[str] = None
    place: Literal["", "efectivo", "bolsillo", "otro"] = ""
    place_account_id: Optional[int] = None
    place_name: str = Field(default="", max_length=60)

    _v_name = field_validator("name", "place_name")(lambda cls, v: plain_name(v))


class EntryAccountIn(BaseModel):
    account_id: int


class EntryIn(BaseModel):
    amount: float
    account_id: Optional[int] = None  # de dónde sale el abono o a dónde entra el retiro; None = no mover cuentas
    date: Optional[str] = None
    note: str = Field(default="", max_length=200)

    _v_note = field_validator("note")(lambda cls, v: plain_text(v))


def _goal(con, user_id: int, goal_id: int):
    g = con.execute("SELECT * FROM savings_goals WHERE id=? AND user_id=?", (goal_id, user_id)).fetchone()
    if not g:
        raise HTTPException(404, "Meta no encontrada")
    return g


def _linked_goals(con, tx_ids) -> list:
    """Metas a las que pertenecen esos movimientos (abonos o retiros hechos con una cuenta)."""
    return [r[0] for r in con.execute(
        f"SELECT DISTINCT goal_id FROM savings_entries WHERE tx_id IN ({','.join('?' * len(tx_ids))})", list(tx_ids))]


def _goals_after_delete(con, goal_ids):
    """Al borrar un movimiento de ahorro se borra su abono: la meta no puede quedar en negativo."""
    for gid in goal_ids:
        if _saved(con, gid) < -0.005:
            raise HTTPException(400, "Borrar ese abono dejaría la meta de ahorro en negativo: borra primero el retiro")
        _sync_reached(con, con.execute("SELECT * FROM savings_goals WHERE id=?", (gid,)).fetchone())


def _saving_account(con, user_id: int, account_id: int):
    """Cuenta con la que se puede ahorrar: propia, sin compartir y que no sea una deuda."""
    require_account(con, user_id, account_id)
    a = con.execute("SELECT id, name, kind, (SELECT COUNT(*) FROM account_members m WHERE m.account_id = a.id) AS n "
                    "FROM accounts a WHERE id=?", (account_id,)).fetchone()
    if a["n"] > 1:
        raise HTTPException(400, "Las metas son personales: elige una cuenta que no sea compartida")
    if a["kind"] in ("deuda", "tarjeta"):
        raise HTTPException(400, "Elige una cuenta donde tengas plata, no una deuda ni una tarjeta de crédito")
    return a


def _saving_tx(con, user_id: int, g, account_id: int, d: str, amt: float, note: str) -> int:
    """El movimiento en la cuenta: un abono (amt > 0) la baja y un retiro la sube. No es gasto ni ingreso."""
    _saving_account(con, user_id, account_id)
    desc = ("Ahorro: " if amt > 0 else "Retiro de ahorro: ") + g["name"]
    return con.execute(
        "INSERT INTO transactions(date, amount, description, note, account_id, category_id, source, created_by) "
        "VALUES (?,?,?,?,?,?, 'saving', ?)", (d, -amt, desc, note, account_id, _transfer_category(con), user_id)).lastrowid


def _place(con, user_id: int, body) -> tuple:
    if body.place == "bolsillo":
        if body.place_account_id is None:
            raise HTTPException(400, "Elige de qué cuenta es el bolsillo")
        a = _saving_account(con, user_id, body.place_account_id)
        return "bolsillo", a["id"], a["name"]
    if body.place == "otro":
        if not body.place_name:
            raise HTTPException(400, "Escribe dónde guardas este ahorro")
        return "otro", None, body.place_name
    return body.place, None, ""


def _saved(con, goal_id: int) -> float:
    return round(con.execute("SELECT COALESCE(SUM(amount),0) FROM savings_entries WHERE goal_id=?", (goal_id,)).fetchone()[0], 2)


def _sync_reached(con, g) -> bool:
    """Marca (o desmarca) la fecha en que se alcanzó la meta. Devuelve si está alcanzada."""
    done = _saved(con, g["id"]) >= g["target"]
    if done and not g["reached_at"]:
        con.execute("UPDATE savings_goals SET reached_at=datetime('now') WHERE id=?", (g["id"],))
    elif not done and g["reached_at"]:
        con.execute("UPDATE savings_goals SET reached_at=NULL WHERE id=?", (g["id"],))
    return done


def _goal_out(con, g) -> dict:
    saved = _saved(con, g["id"])
    last = con.execute("SELECT MAX(date) FROM savings_entries WHERE goal_id=?", (g["id"],)).fetchone()[0]
    loose = con.execute("SELECT COALESCE(SUM(amount),0) FROM savings_entries WHERE goal_id=? AND tx_id IS NULL", (g["id"],)).fetchone()[0]
    pa = con.execute("SELECT name FROM accounts WHERE id=?", (g["place_account_id"],)).fetchone()
    return {
        "id": g["id"], "name": g["name"], "target": g["target"], "deadline": g["deadline"],
        "place": g["place"], "place_account_id": g["place_account_id"], "place_name": pa["name"] if pa else g["place_name"],
        "loose": round(loose, 2),  # ahorrado sin descontarlo de ninguna cuenta
        "saved": saved, "remaining": round(max(g["target"] - saved, 0), 2),
        "pct": round(min(100 * saved / g["target"], 100), 1) if saved > 0 else 0,
        "reached": saved >= g["target"], "reached_at": g["reached_at"], "last_entry": last,
    }


def _deadline(v: Optional[str]) -> Optional[str]:
    return parse_iso_date(v) if v else None


@app.get("/api/savings")
def list_goals(user: dict = Depends(current_user)):
    with db() as con:
        gs = con.execute("SELECT * FROM savings_goals WHERE user_id=? ORDER BY (reached_at IS NOT NULL), id DESC",
                         (user["id"],)).fetchall()
        return [_goal_out(con, g) for g in gs]


@app.post("/api/savings")
def create_goal(body: GoalIn, user: dict = Depends(current_user)):
    with db() as con:
        n = con.execute("SELECT COUNT(*) FROM savings_goals WHERE user_id=?", (user["id"],)).fetchone()[0]
        if n >= 50:
            raise HTTPException(400, "Llegaste al máximo de 50 metas")
        cur = con.execute("INSERT INTO savings_goals(user_id, name, target, deadline, place, place_account_id, place_name) "
                          "VALUES (?,?,?,?,?,?,?)", (user["id"], body.name, round(body.target, 2), _deadline(body.deadline),
                                                     *_place(con, user["id"], body)))
    return {"id": cur.lastrowid}


@app.put("/api/savings/{goal_id}")
def update_goal(goal_id: int, body: GoalIn, user: dict = Depends(current_user)):
    with db() as con:
        g = _goal(con, user["id"], goal_id)
        con.execute("UPDATE savings_goals SET name=?, target=?, deadline=? WHERE id=?",
                    (body.name, round(body.target, 2), _deadline(body.deadline), goal_id))
        same = body.place == g["place"] == "bolsillo" and body.place_account_id == g["place_account_id"]
        if "place" in body.model_fields_set and not same:  # si no cambió, vale aunque esa cuenta ahora esté compartida
            con.execute("UPDATE savings_goals SET place=?, place_account_id=?, place_name=? WHERE id=?",
                        (*_place(con, user["id"], body), goal_id))
        _sync_reached(con, con.execute("SELECT * FROM savings_goals WHERE id=?", (goal_id,)).fetchone())
    return {"ok": True}


@app.delete("/api/savings/{goal_id}")
def delete_goal(goal_id: int, to_account_id: Optional[int] = None, user: dict = Depends(current_user)):
    """Borra la meta. Con to_account_id, lo que quede ahorrado vuelve a esa cuenta."""
    with db() as con:
        g = _goal(con, user["id"], goal_id)
        left = _saved(con, goal_id)
        if to_account_id is not None and left > 0.005:
            _saving_tx(con, user["id"], g, to_account_id, date.today().isoformat(), -left, "La meta se eliminó")
        con.execute("DELETE FROM savings_goals WHERE id=?", (goal_id,))
    return {"ok": True}


@app.get("/api/savings/{goal_id}/entries")
def list_entries(goal_id: int, user: dict = Depends(current_user)):
    with db() as con:
        _goal(con, user["id"], goal_id)
        return rows(con.execute(
            "SELECT e.id, e.date, e.amount, e.note, e.tx_id, t.account_id, a.name AS account_name FROM savings_entries e "
            "LEFT JOIN transactions t ON t.id = e.tx_id LEFT JOIN accounts a ON a.id = t.account_id "
            "WHERE e.goal_id=? ORDER BY e.date DESC, e.id DESC LIMIT 500",
            (goal_id,)))


@app.post("/api/savings/{goal_id}/entries")
def add_entry(goal_id: int, body: EntryIn, user: dict = Depends(current_user)):
    amt = check_amount(body.amount)
    d = parse_iso_date(body.date) if body.date else date.today().isoformat()
    with db() as con:
        g = _goal(con, user["id"], goal_id)
        was = _saved(con, goal_id)
        if was + amt < -0.005:
            raise HTTPException(400, "No puedes retirar más de lo que has ahorrado en esta meta")
        tx = None if body.account_id is None else _saving_tx(con, user["id"], g, body.account_id, d, amt, body.note)
        con.execute("INSERT INTO savings_entries(goal_id, date, amount, note, tx_id) VALUES (?,?,?,?,?)", (goal_id, d, amt, body.note, tx))
        done = _sync_reached(con, g)
        out = _goal_out(con, con.execute("SELECT * FROM savings_goals WHERE id=?", (goal_id,)).fetchone())
    out["just_reached"] = done and was < g["target"]
    return out


@app.put("/api/savings/{goal_id}/entries/{entry_id}/account")
def link_entry(goal_id: int, entry_id: int, body: EntryAccountIn, user: dict = Depends(current_user)):
    """Le pone cuenta a un abono o retiro que se anotó sin ella, y mueve el saldo de esa cuenta."""
    with db() as con:
        g = _goal(con, user["id"], goal_id)
        e = con.execute("SELECT * FROM savings_entries WHERE id=? AND goal_id=?", (entry_id, goal_id)).fetchone()
        if not e:
            raise HTTPException(404, "Abono no encontrado")
        if e["tx_id"]:
            raise HTTPException(400, "Ese registro ya tiene cuenta")
        tx = _saving_tx(con, user["id"], g, body.account_id, e["date"], e["amount"], e["note"])
        con.execute("UPDATE savings_entries SET tx_id=? WHERE id=?", (tx, entry_id))
    return {"ok": True}


@app.delete("/api/savings/{goal_id}/entries/{entry_id}")
def delete_entry(goal_id: int, entry_id: int, user: dict = Depends(current_user)):
    with db() as con:
        g = _goal(con, user["id"], goal_id)
        e = con.execute("SELECT amount, tx_id FROM savings_entries WHERE id=? AND goal_id=?", (entry_id, goal_id)).fetchone()
        if not e:
            raise HTTPException(404, "Abono no encontrado")
        if _saved(con, goal_id) - e["amount"] < -0.005:
            raise HTTPException(400, "Quitar este abono dejaría la meta en negativo")
        con.execute("DELETE FROM savings_entries WHERE id=?", (entry_id,))
        if e["tx_id"]:  # la plata vuelve a la cuenta de donde salió
            con.execute("DELETE FROM transactions WHERE id=?", (e["tx_id"],))
        _sync_reached(con, g)
    return {"ok": True}


# ------------------------------------------------------------------ presupuestos y reglas (personales)

@app.get("/api/budgets")
def list_budgets(month: str, user: dict = Depends(current_user)):
    start, end = month_bounds(month)
    uid = user["id"]
    with db() as con:
        out = rows(con.execute(
            "SELECT c.id AS category_id, c.name, c.color, b.amount AS budget, "
            "COALESCE((SELECT -SUM(t.amount) FROM transactions t WHERE t.category_id = c.id "
            f"AND t.date >= ? AND t.date < ? AND t.amount < 0 AND {ACCESS} AND {scope_sql('private')}), 0) AS spent "
            "FROM categories c LEFT JOIN budgets b ON b.category_id = c.id AND b.user_id = ? "
            "WHERE c.kind = 'gasto' ORDER BY (b.amount IS NULL), c.name", (start, end, uid, uid)
        ))
    for b in out:
        b["spent"] = round(b["spent"], 2)
    return out


@app.put("/api/budgets/{category_id}")
def set_budget(category_id: int, body: BudgetIn, user: dict = Depends(current_user)):
    with db() as con:
        if not con.execute("SELECT 1 FROM categories WHERE id=?", (category_id,)).fetchone():
            raise HTTPException(404, "Categoría no encontrada")
        if body.amount == 0:
            con.execute("DELETE FROM budgets WHERE user_id=? AND category_id=?", (user["id"], category_id))
        else:
            con.execute(
                "INSERT INTO budgets(user_id, category_id, amount) VALUES (?,?,?) "
                "ON CONFLICT(user_id, category_id) DO UPDATE SET amount=excluded.amount",
                (user["id"], category_id, round(body.amount, 2)),
            )
    return {"ok": True}


@app.get("/api/rules")
def list_rules(user: dict = Depends(current_user)):
    with db() as con:
        return rows(con.execute(
            "SELECT r.id, r.pattern, r.category_id, c.name AS category_name, c.color AS category_color "
            "FROM rules r JOIN categories c ON c.id = r.category_id WHERE r.user_id = ? "
            "ORDER BY c.name, r.pattern", (user["id"],)
        ))


@app.post("/api/rules")
def create_rule(body: RuleIn, user: dict = Depends(current_user)):
    pattern = body.pattern.strip()
    with db() as con:
        _check_category(con, body.category_id)
        con.execute(
            "INSERT INTO rules(user_id, pattern, category_id) VALUES (?,?,?) "
            "ON CONFLICT(user_id, pattern) DO UPDATE SET category_id=excluded.category_id",
            (user["id"], pattern, body.category_id),
        )
        updated = 0
        if body.apply_existing:
            updated = apply_rules(con, user["id"], [(norm(pattern), body.category_id)])
    return {"updated": updated}


@app.delete("/api/rules/{rule_id}")
def delete_rule(rule_id: int, user: dict = Depends(current_user)):
    with db() as con:
        con.execute("DELETE FROM rules WHERE id=? AND user_id=?", (rule_id, user["id"]))
    return {"ok": True}


@app.post("/api/rules/apply")
def apply_all_rules(user: dict = Depends(current_user)):
    with db() as con:
        return {"updated": apply_rules(con, user["id"], load_rules(con, user["id"]))}


# ------------------------------------------------------------------ importación de extractos

def _make_keys(account_id: int, parsed_rows):
    """Huella estable por movimiento. Dos compras idénticas el mismo día reciben índices distintos,
    así reimportar el mismo archivo (o uno que se traslape) no duplica nada."""
    seen = {}
    for r in parsed_rows:
        base = f"{account_id}|{r['date']}|{r['amount']:.2f}|{norm(r['description'])}"
        n = seen.get(base, 0)
        seen[base] = n + 1
        r["key"] = hashlib.sha1(f"{base}|{n}".encode()).hexdigest()


@app.post("/api/import/preview")
def import_preview(
    file: UploadFile = File(...), account_id: int = Form(...),
    col_date: Optional[int] = Form(None), col_desc: Optional[int] = Form(None),
    col_amount: Optional[int] = Form(None), col_debit: Optional[int] = Form(None),
    col_credit: Optional[int] = Form(None), header_row: Optional[int] = Form(None),
    invert: bool = Form(False), date_order: str = Form("dmy"), password: Optional[str] = Form(None),
    user: dict = Depends(current_user),
):
    data = file.file.read(MAX_UPLOAD + 1)
    if len(data) > MAX_UPLOAD:
        raise HTTPException(413, "El archivo supera 8 MB")
    if date_order not in ("dmy", "mdy"):
        raise HTTPException(400, "Orden de fecha inválido")
    overrides = dict(col_date=col_date, col_desc=col_desc, col_amount=col_amount, col_debit=col_debit,
                     col_credit=col_credit, header_row=header_row, invert=invert, date_order=date_order,
                     password=(password or "")[:200] or None)
    try:
        parsed = parse_statement(file.filename or "", data, overrides)
    except StatementError as e:
        raise HTTPException(400, str(e))

    out = parsed["rows"]
    with db() as con:
        require_account(con, user["id"], account_id)
        _make_keys(account_id, out)
        existing = set()
        keys = [r["key"] for r in out]
        for i in range(0, len(keys), 500):
            chunk = keys[i:i + 500]
            existing.update(
                r[0] for r in con.execute(
                    f"SELECT import_hash FROM transactions WHERE import_hash IN ({','.join('?' * len(chunk))})", chunk
                )
            )
        lo, hi = min(r["date"] for r in out), max(r["date"] for r in out)
        manual = {  # lo que ya anotaste a mano o registraste como transferencia, para no duplicarlo
            (r["date"], round(r["amount"], 2)) for r in con.execute(
                "SELECT date, amount FROM transactions WHERE account_id=? AND source IN ('manual','transfer','saving') "
                "AND date BETWEEN ? AND ?", (account_id, lo, hi)
            )
        }
        rules = load_rules(con, user["id"])
        for r in out:
            r["duplicate"] = r["key"] in existing
            r["maybe_manual"] = (not r["duplicate"]) and (r["date"], round(r["amount"], 2)) in manual
            r["category_id"] = categorize(r["description"], rules)

    parsed["stats"] = {
        "total": len(out),
        "new": sum(not r["duplicate"] for r in out),
        "duplicates": sum(r["duplicate"] for r in out),
        "maybe_manual": sum(r["maybe_manual"] for r in out),
        "uncategorized": sum((not r["duplicate"]) and r["category_id"] is None for r in out),
        "from": lo, "to": hi,
        "income": round(sum(r["amount"] for r in out if r["amount"] > 0), 2),
        "expense": round(-sum(r["amount"] for r in out if r["amount"] < 0), 2),
    }
    return parsed


@app.post("/api/import/commit")
def import_commit(body: ImportCommit, user: dict = Depends(current_user)):
    inserted = 0
    with db() as con:
        require_account(con, user["id"], body.account_id)
        valid_cats = {r[0] for r in con.execute("SELECT id FROM categories")}
        dates = [parse_iso_date(r.date) for r in body.rows]
        imp = con.execute(
            "INSERT INTO imports(account_id, user_id, filename, date_from, date_to, n_rows) VALUES (?,?,?,?,?,0)",
            (body.account_id, user["id"], plain_name(body.filename)[:200] if body.filename else "",
             min(dates), max(dates)),
        ).lastrowid
        for r, d in zip(body.rows, dates):
            cat = r.category_id if r.category_id in valid_cats else None
            cur = con.execute(
                "INSERT OR IGNORE INTO transactions(date, amount, description, account_id, category_id, source, "
                "import_hash, created_by, import_id) VALUES (?,?,?,?,?, 'import', ?, ?, ?)",
                (d, check_amount(r.amount), r.description.strip(), body.account_id, cat, r.key, user["id"], imp),
            )
            inserted += cur.rowcount
        if inserted:
            con.execute("UPDATE imports SET n_rows=? WHERE id=?", (inserted, imp))
        else:
            con.execute("DELETE FROM imports WHERE id=?", (imp,))
    return {"inserted": inserted, "skipped": len(body.rows) - inserted, "import_id": imp if inserted else None}


# ------------------------------------------------------------------ extractos importados

@app.get("/api/imports")
def list_imports(user: dict = Depends(current_user)):
    with db() as con:
        return rows(con.execute(
            "SELECT i.id, i.account_id, a.name AS account_name, a.kind AS account_kind, i.filename, i.created_at, "
            "i.date_from, i.date_to, i.n_rows, u.display_name AS by_name, "
            "(SELECT COUNT(*) FROM transactions t WHERE t.import_id = i.id) AS n_now, "
            "(SELECT COALESCE(SUM(CASE WHEN t.amount>0 THEN t.amount END),0) FROM transactions t "
            " WHERE t.import_id = i.id) AS income, "
            "(SELECT COALESCE(-SUM(CASE WHEN t.amount<0 THEN t.amount END),0) FROM transactions t "
            " WHERE t.import_id = i.id) AS expense "
            "FROM imports i JOIN accounts a ON a.id = i.account_id LEFT JOIN users u ON u.id = i.user_id "
            "WHERE i.account_id IN (SELECT account_id FROM account_members WHERE user_id = ?) "
            "ORDER BY i.date_from DESC, i.id DESC", (user["id"],)
        ))


@app.delete("/api/imports/{imp_id}")
def delete_import(imp_id: int, user: dict = Depends(current_user)):
    """Deshace una importación: borra los movimientos que siguen enlazados a ese extracto."""
    with db() as con:
        r = con.execute("SELECT account_id FROM imports WHERE id=?", (imp_id,)).fetchone()
        if not r or my_role(con, user["id"], r["account_id"]) is None:
            raise HTTPException(404, "Extracto no encontrado")
        n = con.execute("DELETE FROM transactions WHERE import_id=?", (imp_id,)).rowcount
        con.execute("DELETE FROM imports WHERE id=?", (imp_id,))
    return {"deleted": n}


# ------------------------------------------------------------------ exportar

@app.get("/api/export.csv")
def export_csv(fmt: Literal["csv", "excel"] = "excel", month: Optional[str] = None, scope: Scope = "private",
               user: dict = Depends(current_user)):
    where, params = _tx_filters(user["id"], month, None, None, None, None, None, None, scope)
    with db() as con:
        data = con.execute(
            "SELECT t.date, t.description, t.amount, COALESCE(c.name,'') AS category, a.name AS account, "
            "COALESCE(u.display_name,'') AS by_user, t.note "
            "FROM transactions t LEFT JOIN categories c ON c.id = t.category_id "
            "JOIN accounts a ON a.id = t.account_id LEFT JOIN users u ON u.id = t.created_by "
            f"WHERE {where} ORDER BY t.date, t.id", params
        ).fetchall()
    buf = io.StringIO()
    buf.write("\ufeff")
    w = csv.writer(buf, delimiter=";" if fmt == "excel" else ",")
    w.writerow(["Fecha", "Descripción", "Monto", "Categoría", "Cuenta", "Registrado por", "Nota"])
    for r in data:
        amount = f"{r['amount']:.2f}".replace(".", ",") if fmt == "excel" else f"{r['amount']:.2f}"
        w.writerow([r["date"], r["description"], amount, r["category"], r["account"], r["by_user"], r["note"]])
    name = f"finanzas-{'compartidas-' if scope == 'shared' else ''}{month or 'todo'}.csv"
    return StreamingResponse(
        iter([buf.getvalue()]), media_type="text/csv; charset=utf-8",
        headers={"Content-Disposition": f'attachment; filename="{name}"'},
    )


# ------------------------------------------------------------------ copias de seguridad (solo propietario)

def _backup_state(con) -> dict:
    cfg = B.get_config(con)
    due = B.next_due(cfg)
    return {**cfg, "next": due.isoformat(timespec="seconds") if due else None, "backups": B.list_backups()}


@app.get("/api/backup")
def backup_get(_owner: dict = Depends(owner_only)):
    with db() as con:
        return _backup_state(con)


@app.put("/api/backup")
def backup_put(body: BackupCfgIn, _owner: dict = Depends(owner_only)):
    with db() as con:
        B.save_config(con, body.enabled, body.freq, body.keep)
        return _backup_state(con)


@app.post("/api/backup/run")
def backup_run(_owner: dict = Depends(owner_only)):
    try:
        B.run_backup("manual")
    except OSError as e:
        raise HTTPException(500, f"No se pudo guardar la copia: {e.strerror or e}")
    with db() as con:
        return _backup_state(con)


@app.get("/api/backup/{name}")
def backup_download(name: str, _owner: dict = Depends(owner_only)):
    p = B.backup_path(name)
    if not p:
        raise HTTPException(404, "Esa copia no existe")
    return FileResponse(p, media_type="application/octet-stream", filename=name)


@app.delete("/api/backup/{name}")
def backup_delete(name: str, _owner: dict = Depends(owner_only)):
    p = B.backup_path(name)
    if not p:
        raise HTTPException(404, "Esa copia no existe")
    os.remove(p)
    with db() as con:
        return _backup_state(con)


# ------------------------------------------------------------------ interfaz

@app.get("/", include_in_schema=False)
def index():
    return FileResponse(os.path.join(STATIC_DIR, "index.html"))


@app.get("/sw.js", include_in_schema=False)
def service_worker():
    """Se sirve desde la raíz para que pueda guardar toda la app, no solo /static."""
    return FileResponse(os.path.join(STATIC_DIR, "sw.js"), media_type="application/javascript",
                        headers={"Cache-Control": "no-cache", "Service-Worker-Allowed": "/"})


@app.get("/manifest.webmanifest", include_in_schema=False)
def manifest():
    return FileResponse(os.path.join(STATIC_DIR, "manifest.webmanifest"), media_type="application/manifest+json")


app.mount("/static", StaticFiles(directory=STATIC_DIR), name="static")
