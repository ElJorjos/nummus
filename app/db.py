"""SQLite: esquema, migraciones, conexión y datos iniciales."""
import os
import secrets
import sqlite3
from contextlib import contextmanager

DB_PATH = os.path.abspath(
    os.environ.get("FINANZAS_DB")
    or os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "data", "finanzas.db")
)

SCHEMA_VERSION = 9

# Esquema v3. v2 = multiusuario (las bases v1 se migran con migrate_v1_to_v2()); v3 añade metas de ahorro.
# v4 añade users.email y users.prefs (migración aditiva en init_db) y ajustes de copia de seguridad (tabla settings).
# v5 añade categories.icon y transactions.transfer_id (también aditivas).
# v6 añade la tabla imports y transactions.import_id, para ver y deshacer cada extracto importado.
# v7 añade la tabla shortcuts (atajos de gasto frecuente).
# v8 añade transactions.client_id: id que pone el celular, para que reenviar lo anotado sin conexión no duplique.
# v9 añade dónde se guarda cada meta (savings_goals.place*) y savings_entries.tx_id: el movimiento de la cuenta
#    de donde salió el abono o a donde entró el retiro. Si se borra ese movimiento, se va también el abono.
# Todas las sentencias son CREATE ... IF NOT EXISTS, así que aplicarlas sobre una base v2 es la migración a v3.
SCHEMA = """
CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY,
  username TEXT NOT NULL UNIQUE COLLATE NOCASE,
  display_name TEXT NOT NULL,
  pw_hash TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'member' CHECK (role IN ('owner','member')),
  disabled INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  email TEXT,
  prefs TEXT NOT NULL DEFAULT '{}'
);

CREATE TABLE IF NOT EXISTS accounts (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'banco',
  initial_balance REAL NOT NULL DEFAULT 0,
  archived INTEGER NOT NULL DEFAULT 0,
  owner_id INTEGER REFERENCES users(id)
);

-- Quién ve cada cuenta. role 'owner' = quien la creó; 'member' = invitado (puede anotar y editar movimientos).
CREATE TABLE IF NOT EXISTS account_members (
  account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role TEXT NOT NULL DEFAULT 'member' CHECK (role IN ('owner','member')),
  joined_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (account_id, user_id)
);
CREATE INDEX IF NOT EXISTS idx_members_user ON account_members(user_id);

CREATE TABLE IF NOT EXISTS categories (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('ingreso','gasto','transferencia')),
  color TEXT NOT NULL DEFAULT '#8a948e',
  icon TEXT NOT NULL DEFAULT '',
  UNIQUE (name, kind)
);

CREATE TABLE IF NOT EXISTS transactions (
  id INTEGER PRIMARY KEY,
  date TEXT NOT NULL,
  amount REAL NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  note TEXT NOT NULL DEFAULT '',
  account_id INTEGER NOT NULL REFERENCES accounts(id),
  category_id INTEGER REFERENCES categories(id) ON DELETE SET NULL,
  source TEXT NOT NULL DEFAULT 'manual',
  import_hash TEXT UNIQUE,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  transfer_id TEXT,
  client_id TEXT
);
CREATE TABLE IF NOT EXISTS shortcuts (
  id INTEGER PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  label TEXT NOT NULL,
  amount REAL NOT NULL,
  category_id INTEGER REFERENCES categories(id) ON DELETE SET NULL,
  account_id INTEGER REFERENCES accounts(id) ON DELETE CASCADE,
  position INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_shortcuts_user ON shortcuts(user_id);

CREATE TABLE IF NOT EXISTS imports (
  id INTEGER PRIMARY KEY,
  account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  filename TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  date_from TEXT NOT NULL DEFAULT '',
  date_to TEXT NOT NULL DEFAULT '',
  n_rows INTEGER NOT NULL DEFAULT 0
);

CREATE INDEX IF NOT EXISTS idx_tx_date ON transactions(date);
CREATE INDEX IF NOT EXISTS idx_tx_cat ON transactions(category_id);
CREATE INDEX IF NOT EXISTS idx_tx_acc ON transactions(account_id);

-- Presupuestos y reglas son personales (cada usuario los suyos).
CREATE TABLE IF NOT EXISTS budgets (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  category_id INTEGER NOT NULL REFERENCES categories(id) ON DELETE CASCADE,
  amount REAL NOT NULL,
  PRIMARY KEY (user_id, category_id)
);

CREATE TABLE IF NOT EXISTS rules (
  id INTEGER PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  pattern TEXT NOT NULL,
  category_id INTEGER NOT NULL REFERENCES categories(id) ON DELETE CASCADE,
  UNIQUE (user_id, pattern)
);

-- Invitaciones de un solo uso. Solo se guarda el hash del código.
--   kind 'user'    -> permite crear un usuario nuevo (la crea el propietario)
--   kind 'account' -> da acceso a una cuenta a un usuario ya registrado
CREATE TABLE IF NOT EXISTS invites (
  id INTEGER PRIMARY KEY,
  code_hash TEXT NOT NULL UNIQUE,
  kind TEXT NOT NULL CHECK (kind IN ('user','account')),
  account_id INTEGER REFERENCES accounts(id) ON DELETE CASCADE,
  created_by INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  expires_at TEXT NOT NULL,
  used_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  used_at TEXT
);

-- Ahorro: metas personales (no se comparten) y sus abonos. amount < 0 = retiro.
CREATE TABLE IF NOT EXISTS savings_goals (
  id INTEGER PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  target REAL NOT NULL CHECK (target > 0),
  deadline TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  reached_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_goals_user ON savings_goals(user_id);

CREATE TABLE IF NOT EXISTS savings_entries (
  id INTEGER PRIMARY KEY,
  goal_id INTEGER NOT NULL REFERENCES savings_goals(id) ON DELETE CASCADE,
  date TEXT NOT NULL,
  amount REAL NOT NULL CHECK (amount != 0),
  note TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_entries_goal ON savings_entries(goal_id);
"""

# Iconos válidos (los dibuja app/static/icons.js; '' = se adivina por el nombre)
ICONS = (
    "cart bus car food coffee home bolt drop wifi heart film shirt cap paw briefcase gift plane shield "
    "trend swap tag card cash phone bank coins wallet repeat tools doc star music"
).split()

DEFAULT_CATEGORIES = [
    # (nombre, tipo, color, icono)
    ("Vivienda", "gasto", "#4f6d9a", "home"),
    ("Servicios públicos", "gasto", "#d9a441", "bolt"),
    ("Mercado", "gasto", "#5a9a6b", "cart"),
    ("Restaurantes y domicilios", "gasto", "#d1693f", "food"),
    ("Transporte", "gasto", "#3f9aa8", "bus"),
    ("Salud", "gasto", "#c2506b", "heart"),
    ("Educación", "gasto", "#7a62b3", "cap"),
    ("Entretenimiento", "gasto", "#b8618f", "film"),
    ("Suscripciones", "gasto", "#8b7bc4", "repeat"),
    ("Ropa y compras", "gasto", "#c98a5a", "shirt"),
    ("Hogar", "gasto", "#8a7f5a", "tools"),
    ("Deudas y tarjetas", "gasto", "#a8453a", "card"),
    ("Impuestos y comisiones", "gasto", "#7d8791", "doc"),
    ("Mascotas", "gasto", "#6aa56a", "paw"),
    ("Regalos y donaciones", "gasto", "#d17a8e", "gift"),
    ("Otros gastos", "gasto", "#9aa39d", "tag"),
    ("Salario", "ingreso", "#2e8b63", "briefcase"),
    ("Ingresos extra", "ingreso", "#4aa37c", "coins"),
    ("Rendimientos", "ingreso", "#6bb08f", "trend"),
    ("Otros ingresos", "ingreso", "#8cc3a6", "wallet"),
    ("Transferencias propias", "transferencia", "#a0a7b4", "swap"),
]

# Reglas de ejemplo que recibe cada usuario nuevo (las puede editar o borrar en Ajustes)
DEFAULT_RULES = [
    ("netflix", "Suscripciones"), ("spotify", "Suscripciones"), ("youtube premium", "Suscripciones"),
    ("uber", "Transporte"), ("didi", "Transporte"), ("cabify", "Transporte"), ("terpel", "Transporte"),
    ("exito", "Mercado"), ("jumbo", "Mercado"), ("carulla", "Mercado"), ("d1", "Mercado"),
    ("ara ", "Mercado"), ("olimpica", "Mercado"),
    ("rappi", "Restaurantes y domicilios"), ("mcdonald", "Restaurantes y domicilios"),
    ("epm", "Servicios públicos"), ("enel", "Servicios públicos"), ("vanti", "Servicios públicos"),
    ("acueducto", "Servicios públicos"), ("claro", "Servicios públicos"), ("movistar", "Servicios públicos"),
    ("tigo", "Servicios públicos"),
    ("gmf", "Impuestos y comisiones"), ("4x1000", "Impuestos y comisiones"),
    ("cuota de manejo", "Impuestos y comisiones"), ("comision", "Impuestos y comisiones"),
    ("nomina", "Salario"), ("pago nomina", "Salario"),
    ("pago tarjeta", "Transferencias propias"),
]


def connect(path=None):
    path = os.path.abspath(path) if path else DB_PATH
    os.makedirs(os.path.dirname(path), exist_ok=True)
    conn = sqlite3.connect(path, timeout=15, check_same_thread=False)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys = ON")
    return conn


@contextmanager
def db():
    """Una conexión por operación; confirma al salir sin error."""
    conn = connect()
    try:
        yield conn
        conn.commit()
    except Exception:
        conn.rollback()
        raise
    finally:
        conn.close()


# ------------------------------------------------------------------ datos iniciales por usuario

def seed_user_defaults(con, user_id):
    """Reglas de ejemplo y una cuenta inicial para un usuario recién creado."""
    ids = {r["name"]: r["id"] for r in con.execute("SELECT id, name FROM categories")}
    for pattern, cat in DEFAULT_RULES:
        if cat in ids:
            con.execute(
                "INSERT OR IGNORE INTO rules(user_id, pattern, category_id) VALUES (?,?,?)",
                (user_id, pattern.strip(), ids[cat]),
            )
    if not con.execute("SELECT 1 FROM account_members WHERE user_id=? LIMIT 1", (user_id,)).fetchone():
        cur = con.execute(
            "INSERT INTO accounts(name, kind, owner_id) VALUES ('Cuenta principal', 'banco', ?)", (user_id,)
        )
        con.execute(
            "INSERT INTO account_members(account_id, user_id, role) VALUES (?,?, 'owner')",
            (cur.lastrowid, user_id),
        )


def adopt_orphan_accounts(con, user_id):
    """Cuentas sin ningún miembro (restos de una instalación antigua sin terminar) pasan al primer usuario."""
    orphans = [r[0] for r in con.execute(
        "SELECT a.id FROM accounts a WHERE NOT EXISTS (SELECT 1 FROM account_members m WHERE m.account_id = a.id)"
    )]
    for aid in orphans:
        con.execute("UPDATE accounts SET owner_id=? WHERE id=?", (user_id, aid))
        con.execute("INSERT INTO account_members(account_id, user_id, role) VALUES (?,?, 'owner')", (aid, user_id))
        con.execute("UPDATE transactions SET created_by=? WHERE account_id=? AND created_by IS NULL", (user_id, aid))


# ------------------------------------------------------------------ migración v1 -> v2

def migrate_v1_to_v2(conn):
    """Convierte una base de datos de un solo usuario en multiusuario, sin perder datos.

    - El usuario único pasa a ser el propietario: usuario «admin», con la misma contraseña de antes.
    - Todas sus cuentas, movimientos, presupuestos y reglas pasan a ser suyos.
    Todo ocurre en una transacción: si algo falla, la base queda como estaba.
    """
    conn.isolation_level = None  # control manual de la transacción
    conn.execute("PRAGMA foreign_keys = OFF")  # necesario para reconstruir tablas con claves foráneas
    conn.execute("BEGIN")
    try:
        pw = conn.execute("SELECT value FROM settings WHERE key='pw_hash'").fetchone()
        for stmt in (
            """CREATE TABLE users (
                 id INTEGER PRIMARY KEY,
                 username TEXT NOT NULL UNIQUE COLLATE NOCASE,
                 display_name TEXT NOT NULL,
                 pw_hash TEXT NOT NULL,
                 role TEXT NOT NULL DEFAULT 'member' CHECK (role IN ('owner','member')),
                 disabled INTEGER NOT NULL DEFAULT 0,
                 created_at TEXT NOT NULL DEFAULT (datetime('now')))""",
            """CREATE TABLE account_members (
                 account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
                 user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
                 role TEXT NOT NULL DEFAULT 'member' CHECK (role IN ('owner','member')),
                 joined_at TEXT NOT NULL DEFAULT (datetime('now')),
                 PRIMARY KEY (account_id, user_id))""",
            "CREATE INDEX idx_members_user ON account_members(user_id)",
            """CREATE TABLE invites (
                 id INTEGER PRIMARY KEY,
                 code_hash TEXT NOT NULL UNIQUE,
                 kind TEXT NOT NULL CHECK (kind IN ('user','account')),
                 account_id INTEGER REFERENCES accounts(id) ON DELETE CASCADE,
                 created_by INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
                 created_at TEXT NOT NULL DEFAULT (datetime('now')),
                 expires_at TEXT NOT NULL,
                 used_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
                 used_at TEXT)""",
        ):
            conn.execute(stmt)

        uid = None
        if pw:
            cur = conn.execute(
                "INSERT INTO users(username, display_name, pw_hash, role) VALUES ('admin', 'Propietario', ?, 'owner')",
                (pw["value"],),
            )
            uid = cur.lastrowid
            conn.execute("DELETE FROM settings WHERE key='pw_hash'")

        # accounts: se quita UNIQUE(name) (ahora cada usuario puede tener su «Efectivo») y se agrega owner_id
        conn.execute(
            """CREATE TABLE accounts_new (
                 id INTEGER PRIMARY KEY,
                 name TEXT NOT NULL,
                 kind TEXT NOT NULL DEFAULT 'banco',
                 initial_balance REAL NOT NULL DEFAULT 0,
                 archived INTEGER NOT NULL DEFAULT 0,
                 owner_id INTEGER REFERENCES users(id))"""
        )
        conn.execute(
            "INSERT INTO accounts_new(id, name, kind, initial_balance, archived, owner_id) "
            "SELECT id, name, kind, initial_balance, archived, ? FROM accounts", (uid,)
        )
        conn.execute("DROP TABLE accounts")
        conn.execute("ALTER TABLE accounts_new RENAME TO accounts")
        if uid:
            conn.execute(
                "INSERT INTO account_members(account_id, user_id, role) SELECT id, ?, 'owner' FROM accounts", (uid,)
            )

        conn.execute("ALTER TABLE transactions ADD COLUMN created_by INTEGER REFERENCES users(id) ON DELETE SET NULL")
        if uid:
            conn.execute("UPDATE transactions SET created_by = ?", (uid,))

        # presupuestos y reglas pasan a ser personales
        conn.execute(
            """CREATE TABLE budgets_new (
                 user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
                 category_id INTEGER NOT NULL REFERENCES categories(id) ON DELETE CASCADE,
                 amount REAL NOT NULL,
                 PRIMARY KEY (user_id, category_id))"""
        )
        conn.execute(
            """CREATE TABLE rules_new (
                 id INTEGER PRIMARY KEY,
                 user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
                 pattern TEXT NOT NULL,
                 category_id INTEGER NOT NULL REFERENCES categories(id) ON DELETE CASCADE,
                 UNIQUE (user_id, pattern))"""
        )
        if uid:
            conn.execute("INSERT INTO budgets_new(user_id, category_id, amount) SELECT ?, category_id, amount FROM budgets", (uid,))
            conn.execute("INSERT INTO rules_new(id, user_id, pattern, category_id) SELECT id, ?, pattern, category_id FROM rules", (uid,))
        # sin usuario (instalación sin terminar de configurar) las reglas globales no sirven: se siembran al crear el primero
        conn.execute("DROP TABLE budgets")
        conn.execute("DROP TABLE rules")
        conn.execute("ALTER TABLE budgets_new RENAME TO budgets")
        conn.execute("ALTER TABLE rules_new RENAME TO rules")

        problems = conn.execute("PRAGMA foreign_key_check").fetchall()
        if problems:
            raise RuntimeError(f"La migración dejó referencias rotas: {[tuple(p) for p in problems][:3]}")
        conn.execute(f"PRAGMA user_version = {SCHEMA_VERSION}")
        conn.execute("COMMIT")
    except Exception:
        conn.execute("ROLLBACK")
        raise
    finally:
        conn.execute("PRAGMA foreign_keys = ON")
        conn.isolation_level = ""


def _adopt_old_imports(conn):
    """Agrupa lo ya importado en «extractos»: las filas de una misma subida comparten cuenta y minuto."""
    groups = conn.execute(
        "SELECT account_id, substr(created_at,1,16) AS t, MIN(date) AS d1, MAX(date) AS d2, COUNT(*) AS n, "
        "MIN(created_by) AS uid FROM transactions WHERE source='import' AND import_id IS NULL "
        "GROUP BY account_id, t ORDER BY t"
    ).fetchall()
    for g in groups:
        cur = conn.execute(
            "INSERT INTO imports(account_id, user_id, filename, created_at, date_from, date_to, n_rows) "
            "VALUES (?,?,'',?,?,?,?)", (g["account_id"], g["uid"], g["t"] + ":00", g["d1"], g["d2"], g["n"]),
        )
        conn.execute(
            "UPDATE transactions SET import_id=? WHERE source='import' AND import_id IS NULL "
            "AND account_id=? AND substr(created_at,1,16)=?", (cur.lastrowid, g["account_id"], g["t"]),
        )


def init_db(path=None):
    conn = connect(path)
    try:
        conn.execute("PRAGMA journal_mode = WAL")
        has_accounts = conn.execute(
            "SELECT 1 FROM sqlite_master WHERE type='table' AND name='accounts'"
        ).fetchone()
        version = conn.execute("PRAGMA user_version").fetchone()[0]
        if has_accounts and version < 2:
            migrate_v1_to_v2(conn)
        conn.executescript(SCHEMA)  # idempotente: crea lo que falte (p. ej. las tablas de ahorro de v3)
        cols = {r[1] for r in conn.execute("PRAGMA table_info(users)")}
        if "email" not in cols:
            conn.execute("ALTER TABLE users ADD COLUMN email TEXT")
        if "prefs" not in cols:
            conn.execute("ALTER TABLE users ADD COLUMN prefs TEXT NOT NULL DEFAULT '{}'")
        if "icon" not in {r[1] for r in conn.execute("PRAGMA table_info(categories)")}:
            conn.execute("ALTER TABLE categories ADD COLUMN icon TEXT NOT NULL DEFAULT ''")
            conn.executemany(  # las categorías de siempre recuperan su icono; las propias lo adivinan por el nombre
                "UPDATE categories SET icon=? WHERE name=? AND kind=? AND icon=''",
                [(ic, name, kind) for name, kind, _c, ic in DEFAULT_CATEGORIES],
            )
        if "transfer_id" not in {r[1] for r in conn.execute("PRAGMA table_info(transactions)")}:
            conn.execute("ALTER TABLE transactions ADD COLUMN transfer_id TEXT")
        conn.execute("CREATE INDEX IF NOT EXISTS idx_tx_transfer ON transactions(transfer_id)")
        if "import_id" not in {r[1] for r in conn.execute("PRAGMA table_info(transactions)")}:
            conn.execute("ALTER TABLE transactions ADD COLUMN import_id INTEGER REFERENCES imports(id) ON DELETE SET NULL")
            _adopt_old_imports(conn)  # los extractos subidos antes de v6 también aparecen en la lista
        conn.execute("CREATE INDEX IF NOT EXISTS idx_tx_import ON transactions(import_id)")
        if "client_id" not in {r[1] for r in conn.execute("PRAGMA table_info(transactions)")}:
            conn.execute("ALTER TABLE transactions ADD COLUMN client_id TEXT")
        conn.execute("CREATE UNIQUE INDEX IF NOT EXISTS idx_tx_client ON transactions(client_id) "
                     "WHERE client_id IS NOT NULL")
        cols = {r[1] for r in conn.execute("PRAGMA table_info(savings_goals)")}
        if "place" not in cols:  # '' = sin decir, 'efectivo', 'bolsillo' (de una cuenta) u 'otro' (place_name)
            conn.execute("ALTER TABLE savings_goals ADD COLUMN place TEXT NOT NULL DEFAULT ''")
        if "place_account_id" not in cols:
            conn.execute("ALTER TABLE savings_goals ADD COLUMN place_account_id INTEGER REFERENCES accounts(id) ON DELETE SET NULL")
        if "place_name" not in cols:
            conn.execute("ALTER TABLE savings_goals ADD COLUMN place_name TEXT NOT NULL DEFAULT ''")
        if "tx_id" not in {r[1] for r in conn.execute("PRAGMA table_info(savings_entries)")}:
            conn.execute("ALTER TABLE savings_entries ADD COLUMN tx_id INTEGER REFERENCES transactions(id) ON DELETE CASCADE")
        conn.execute("CREATE UNIQUE INDEX IF NOT EXISTS idx_entries_tx ON savings_entries(tx_id) WHERE tx_id IS NOT NULL")
        conn.execute("CREATE UNIQUE INDEX IF NOT EXISTS idx_users_email ON users(lower(email)) "
                     "WHERE email IS NOT NULL AND email <> ''")
        conn.execute(f"PRAGMA user_version = {SCHEMA_VERSION}")
        if conn.execute("SELECT COUNT(*) FROM categories").fetchone()[0] == 0:
            conn.executemany(
                "INSERT INTO categories(name, kind, color, icon) VALUES (?,?,?,?)", DEFAULT_CATEGORIES
            )
        if not conn.execute("SELECT 1 FROM settings WHERE key='secret'").fetchone():
            conn.execute(
                "INSERT INTO settings(key, value) VALUES ('secret', ?)", (secrets.token_hex(32),)
            )
        conn.commit()
    finally:
        conn.close()
