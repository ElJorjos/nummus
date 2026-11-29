"""Autenticación multiusuario: contraseñas con PBKDF2, cookie de sesión firmada e invitaciones."""
import hashlib
import hmac
import re
import secrets
import time

ITERATIONS = 200_000
SESSION_TTL = 30 * 24 * 3600
INVITE_DAYS = 7
COOKIE = "fsession"

USERNAME_RE = re.compile(r"^[a-z0-9][a-z0-9._-]{2,29}$")
# Sin I, O, 0 ni 1 para que el código no se confunda al dictarlo o copiarlo a mano
CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"
CODE_LEN = 10


def hash_password(password: str) -> str:
    salt = secrets.token_bytes(16)
    digest = hashlib.pbkdf2_hmac("sha256", password.encode(), salt, ITERATIONS)
    return f"pbkdf2${ITERATIONS}${salt.hex()}${digest.hex()}"


def check_password(password: str, stored: str) -> bool:
    try:
        _, iters, salt, expected = stored.split("$")
        digest = hashlib.pbkdf2_hmac("sha256", password.encode(), bytes.fromhex(salt), int(iters))
        return hmac.compare_digest(digest.hex(), expected)
    except Exception:
        return False


def get_setting(conn, key):
    row = conn.execute("SELECT value FROM settings WHERE key=?", (key,)).fetchone()
    return row["value"] if row else None


def set_setting(conn, key, value):
    conn.execute(
        "INSERT INTO settings(key, value) VALUES (?, ?) "
        "ON CONFLICT(key) DO UPDATE SET value=excluded.value",
        (key, value),
    )


# ------------------------------------------------------------------ usuarios y sesión

def has_users(conn) -> bool:
    return conn.execute("SELECT 1 FROM users LIMIT 1").fetchone() is not None


def clean_username(raw: str):
    """Minúsculas y sin espacios. Devuelve None si no es válido."""
    u = (raw or "").strip().lower()
    return u if USERNAME_RE.match(u) else None


def _sign(conn, uid: int, exp: int, pw_hash: str) -> str:
    secret = bytes.fromhex(get_setting(conn, "secret"))
    # Se ata al hash de la contraseña: al cambiarla, las sesiones anteriores dejan de valer.
    msg = f"{uid}|{exp}|{pw_hash[-24:]}".encode()
    return hmac.new(secret, msg, hashlib.sha256).hexdigest()


def make_token(conn, user) -> str:
    exp = int(time.time()) + SESSION_TTL
    return f"{user['id']}.{exp}.{_sign(conn, user['id'], exp, user['pw_hash'])}"


def user_from_token(conn, token):
    """Devuelve la fila del usuario si la sesión es válida y la cuenta sigue activa; si no, None."""
    try:
        uid_s, exp_s, sig = (token or "").split(".", 2)
        uid, exp = int(uid_s), int(exp_s)
    except ValueError:
        return None
    if exp < time.time():
        return None
    user = conn.execute("SELECT * FROM users WHERE id=?", (uid,)).fetchone()
    if not user or user["disabled"]:
        return None
    if not hmac.compare_digest(sig, _sign(conn, uid, exp, user["pw_hash"])):
        return None
    return user


# ------------------------------------------------------------------ invitaciones

def new_code() -> str:
    raw = "".join(secrets.choice(CODE_ALPHABET) for _ in range(CODE_LEN))
    return f"{raw[:5]}-{raw[5:]}"


def normalize_code(text: str) -> str:
    """Acepta el código con o sin guion, en minúsculas, o un link completo (…?code=XXXXX-XXXXX)."""
    text = (text or "").strip()
    m = re.search(r"code=([A-Za-z0-9-]+)", text)
    if m:
        text = m.group(1)
    return re.sub(r"[^A-Z0-9]", "", text.upper())


def code_hash(text: str):
    """Hash del código, o None si no tiene la forma correcta."""
    norm = normalize_code(text)
    if len(norm) != CODE_LEN:
        return None
    return hashlib.sha256(norm.encode()).hexdigest()


class LoginLimiter:
    """Bloquea una clave (IP o usuario) tras varios intentos fallidos seguidos."""

    def __init__(self, max_fails=5, lock_seconds=15 * 60):
        self.max_fails = max_fails
        self.lock_seconds = lock_seconds
        self._state = {}

    def check(self, key: str):
        """Segundos que faltan para que se desbloquee (0 si no está bloqueada)."""
        fails, locked_until = self._state.get(key, (0, 0))
        if locked_until > time.time():
            return int(locked_until - time.time())
        return 0

    def fail(self, key: str):
        fails, locked_until = self._state.get(key, (0, 0))
        if locked_until and locked_until <= time.time():
            fails = 0
        fails += 1
        locked_until = time.time() + self.lock_seconds if fails >= self.max_fails else 0
        self._state[key] = (fails, locked_until)

    def ok(self, key: str):
        self._state.pop(key, None)
