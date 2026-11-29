"""Copias de seguridad periódicas de la base de datos (API de copia en caliente de SQLite)."""
import asyncio
import os
import re
import sqlite3
from datetime import datetime, timedelta, timezone

from . import auth as A
from . import db as D

FREQS = {"daily": timedelta(days=1), "weekly": timedelta(days=7), "monthly": timedelta(days=30)}
NAME_RE = re.compile(r"^finanzas-\d{8}-\d{6}(-[a-z]+)?\.db$")
TICK = int(os.environ.get("FINANZAS_BACKUP_TICK", "600"))  # cada cuántos segundos se revisa si toca copiar


def backup_dir() -> str:
    d = os.environ.get("FINANZAS_BACKUP_DIR") or os.path.join(os.path.dirname(D.DB_PATH), "backups")
    return os.path.abspath(d)


def _now() -> datetime:
    return datetime.now(timezone.utc)


def get_config(con) -> dict:
    keep = A.get_setting(con, "backup_keep")
    return {
        "enabled": A.get_setting(con, "backup_enabled") == "1",
        "freq": A.get_setting(con, "backup_freq") if A.get_setting(con, "backup_freq") in FREQS else "daily",
        "keep": int(keep) if keep and keep.isdigit() else 7,
        "last": A.get_setting(con, "backup_last"),
        "last_error": A.get_setting(con, "backup_error") or None,
    }


def save_config(con, enabled: bool, freq: str, keep: int):
    A.set_setting(con, "backup_enabled", "1" if enabled else "0")
    A.set_setting(con, "backup_freq", freq)
    A.set_setting(con, "backup_keep", str(keep))


def next_due(cfg: dict):
    if not cfg["enabled"]:
        return None
    if not cfg["last"]:
        return _now()
    try:
        last = datetime.fromisoformat(cfg["last"])
    except ValueError:
        return _now()
    return last + FREQS[cfg["freq"]]


def list_backups() -> list:
    d = backup_dir()
    out = []
    if os.path.isdir(d):
        for n in os.listdir(d):
            if NAME_RE.match(n):
                st = os.stat(os.path.join(d, n))
                out.append({"name": n, "size": st.st_size,
                            "created": datetime.fromtimestamp(st.st_mtime, timezone.utc).isoformat(timespec="seconds")})
    return sorted(out, key=lambda x: x["name"], reverse=True)


def backup_path(name: str):
    """Ruta de una copia por nombre, o None si el nombre no es de una copia nuestra (evita rutas arbitrarias)."""
    if not NAME_RE.match(name or ""):
        return None
    p = os.path.join(backup_dir(), name)
    return p if os.path.isfile(p) else None


def run_backup(kind: str = "auto") -> str:
    """Crea una copia consistente y aplica la retención. Devuelve el nombre del archivo."""
    d = backup_dir()
    os.makedirs(d, mode=0o700, exist_ok=True)
    stamp = _now().strftime("%Y%m%d-%H%M%S")
    name = f"finanzas-{stamp}{'-manual' if kind == 'manual' else ''}.db"
    final, tmp = os.path.join(d, name), os.path.join(d, name + ".tmp")
    src = D.connect()
    try:
        dst = sqlite3.connect(tmp)
        try:
            src.backup(dst)
        finally:
            dst.close()
    finally:
        src.close()
    os.chmod(tmp, 0o600)
    os.replace(tmp, final)
    with D.db() as con:
        A.set_setting(con, "backup_last", _now().isoformat(timespec="seconds"))
        A.set_setting(con, "backup_error", "")
        keep = get_config(con)["keep"]
    # retención: se conservan las `keep` más recientes (manuales incluidas)
    for old in list_backups()[keep:]:
        try:
            os.remove(os.path.join(d, old["name"]))
        except OSError:
            pass
    return name


def run_if_due() -> bool:
    with D.db() as con:
        cfg = get_config(con)
    due = next_due(cfg)
    if due is None or due > _now():
        return False
    try:
        run_backup("auto")
    except Exception as e:  # no tumbar el servidor: queda el aviso en Ajustes
        with D.db() as con:
            A.set_setting(con, "backup_error", f"{type(e).__name__}: {e}"[:200])
            # reintento en la próxima ventana, no en cada revisión
            A.set_setting(con, "backup_last", _now().isoformat(timespec="seconds"))
        return False
    return True


async def scheduler():
    await asyncio.sleep(5)
    while True:
        try:
            await asyncio.to_thread(run_if_due)
        except Exception:
            pass
        await asyncio.sleep(TICK)
