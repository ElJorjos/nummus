"""Pruebas de punta a punta:  python tests/test_app.py   (o: python -m pytest -q)"""
import io
import os
import sqlite3
import sys
import tempfile
from datetime import datetime

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
os.environ["FINANZAS_DB"] = os.path.join(tempfile.mkdtemp(), "inicial.db")

from fastapi.testclient import TestClient  # noqa: E402
from openpyxl import Workbook  # noqa: E402

import app.db as D  # noqa: E402
import app.main as M  # noqa: E402
from app.importer import parse_amount, parse_date  # noqa: E402

app = M.app


def fresh():
    """Base de datos y límites de intentos nuevos para cada prueba."""
    D.DB_PATH = os.path.join(tempfile.mkdtemp(), "t.db")
    M.limiter._state.clear()
    M.invite_limiter._state.clear()
    return D.DB_PATH


# ───────────────────────────── lectura de montos y fechas

def test_parse_amount():
    cases = {
        "1.234.567,89": 1234567.89, "-45.000,00": -45000.0, "$ 1.234": 1234.0, "1,234.56": 1234.56,
        "(2.500,00)": -2500.0, "12,50": 12.5, "5000.00": 5000.0, "100.000": 100000.0, "0,500": 0.5,
        "1.234,56-": -1234.56, "250.000,00 DB": -250000.0, "250.000,00 CR": 250000.0,
        "COP 1.500.000": 1500000.0, "$-3.200": -3200.0, "2.5": 2.5, "1.234.567": 1234567.0,
    }
    for raw, want in cases.items():
        assert parse_amount(raw) == want, (raw, parse_amount(raw), want)
    assert parse_amount("") is None and parse_amount("abc") is None and parse_amount(None) is None
    assert parse_amount(1500) == 1500.0


def test_parse_date():
    assert parse_date("09/10/2026") == "2026-10-09"
    assert parse_date("9-10-26") == "2026-10-09"
    assert parse_date("2026-10-09 14:33:00") == "2026-10-09"
    assert parse_date("20261009") == "2026-10-09"
    assert parse_date("09102026") == "2026-10-09"
    assert parse_date("9 oct 2026") == "2026-10-09"
    assert parse_date("5 de octubre de 2026") == "2026-10-05"
    assert parse_date("10/25/2026") == "2026-10-25"  # tolera m/d si d/m es imposible
    assert parse_date("10/11/2026", "mdy") == "2026-10-11"
    assert parse_date("10/11/2026") == "2026-11-10"
    assert parse_date("Total") is None and parse_date("31/02/2026") is None


# ───────────────────────────── datos de ejemplo

CSV_BANCO = (
    "Extracto de cuenta de ahorros\n"
    "Titular;JUAN PEREZ\n"
    "\n"
    "Fecha;Descripción;Valor;Saldo\n"
    "01/10/2026;PAGO NOMINA EMPRESA SAS;4.500.000,00;5.000.000,00\n"
    "02/10/2026;COMPRA EXITO CHAPINERO;-185.400,00;4.814.600,00\n"
    "02/10/2026;COMPRA EXITO CHAPINERO;-185.400,00;4.629.200,00\n"
    "03/10/2026;UBER *TRIP;-18.200,00;4.611.000,00\n"
    "05/10/2026;NETFLIX.COM;-39.900,00;4.571.100,00\n"
    "06/10/2026;RETIRO CAJERO;-300.000,00;4.271.100,00\n"
    "Total movimientos;;;\n"
)
CSV_DEBCRE = (
    "Fecha,Concepto,Débito,Crédito,Saldo\n"
    "2026-10-01,Abono intereses,,\"1,250.50\",100\n"
    "2026-10-02,Compra panadería,\"12,000.00\",,88\n"
).encode("utf-8")

PW = "clave-segura-1"


def setup_owner(c, username="ana", name="Ana", pw=PW):
    r = c.post("/api/auth/setup", json={"username": username, "display_name": name, "password": pw})
    assert r.status_code == 200, r.text


def new_user_invite(owner):
    r = owner.post("/api/invites", json={"kind": "user"})
    assert r.status_code == 200, r.text
    return r.json()["code"]


def register(c, code, username, name, pw="clave-de-bruno-1"):
    return c.post("/api/auth/register", json={"code": code, "username": username, "display_name": name, "password": pw})


def make_member(owner, c, username="bruno", name="Bruno"):
    r = register(c, new_user_invite(owner), username, name)
    assert r.status_code == 200, r.text


def accounts(c):
    return {a["name"]: a for a in c.get("/api/accounts").json()}


def tx(c, account_id, amount, desc, date="2026-10-05", cat=None):
    r = c.post("/api/transactions", json={"date": date, "amount": amount, "description": desc,
                                           "account_id": account_id, "category_id": cat})
    assert r.status_code == 200, r.text
    return r.json()["id"]


PREFS = {"palette": "bosque", "mode": "auto", "anim": 1, "custom": None, "size": "normal", "corners": "suave",
         "mine": [], "font": "sistema", "btns": "auto", "dense": "normal", "menu": "texto", "glow": 0, "tint": 0, "glass": 0}


# ───────────────────────────── un solo usuario: flujo completo

def test_flow():
    fresh()
    with TestClient(app) as c:
        assert c.get("/api/accounts").status_code == 401
        assert c.get("/api/auth/state").json() == {"configured": False, "authenticated": False, "user": None, "open_registration": False}
        assert c.post("/api/auth/setup", json={"username": "ana", "password": "corta"}).status_code == 422
        assert c.post("/api/auth/setup", json={"username": "A b", "password": PW}).status_code == 400
        setup_owner(c)
        st = c.get("/api/auth/state").json()
        assert st["authenticated"] and st["user"]["username"] == "ana" and st["user"]["role"] == "owner"
        assert c.post("/api/auth/setup", json={"username": "otro", "password": "otra-clave-123"}).status_code == 409

        accs = c.get("/api/accounts").json()
        assert [a["name"] for a in accs] == ["Cuenta principal"] and accs[0]["my_role"] == "owner"
        acc = accs[0]["id"]
        cats = {x["name"]: x["id"] for x in c.get("/api/categories").json()}
        assert "Mercado" in cats and "Salario" in cats
        assert len(c.get("/api/rules").json()) > 20  # reglas de ejemplo sembradas

        # --- importación (formato colombiano con preámbulo)
        files = {"file": ("extracto.csv", CSV_BANCO.encode("cp1252"), "text/csv")}
        p = c.post("/api/import/preview", files=files, data={"account_id": acc}).json()
        assert p["headers"][:3] == ["Fecha", "Descripción", "Valor"] and p["mode"] == "signed"
        assert p["stats"]["total"] == 6 and p["stats"]["new"] == 6 and p["stats"]["duplicates"] == 0
        assert p["skipped"] == 1  # «Total movimientos»
        by_desc = [(r["description"], r["amount"], r["category_id"]) for r in p["rows"]]
        assert by_desc[0] == ("PAGO NOMINA EMPRESA SAS", 4500000.0, cats["Salario"])
        assert by_desc[1][1] == -185400.0 and by_desc[1][2] == cats["Mercado"]
        assert by_desc[3][2] == cats["Transporte"] and by_desc[4][2] == cats["Suscripciones"]
        assert by_desc[5][2] is None  # retiro de cajero: sin regla
        assert p["rows"][1]["key"] != p["rows"][2]["key"]  # compras idénticas el mismo día

        rows = [{k: r[k] for k in ("key", "date", "amount", "description", "category_id")} for r in p["rows"]]
        assert c.post("/api/import/commit", json={"account_id": acc, "rows": rows}).json() .items() >= {"inserted": 6, "skipped": 0}.items()
        assert c.post("/api/import/commit", json={"account_id": acc, "rows": rows}).json() .items() >= {"inserted": 0, "skipped": 6}.items()
        again = c.post("/api/import/preview", files={"file": ("e.csv", CSV_BANCO.encode("cp1252"), "text/csv")},
                       data={"account_id": acc}).json()
        assert again["stats"]["duplicates"] == 6 and again["stats"]["new"] == 0

        # --- débito/crédito, separador coma, UTF-8
        p2 = c.post("/api/import/preview", files={"file": ("x.csv", CSV_DEBCRE, "text/csv")},
                    data={"account_id": acc}).json()
        assert p2["mode"] == "split" and [r["amount"] for r in p2["rows"]] == [1250.5, -12000.0]

        # --- xlsx con fechas reales y números
        wb = Workbook()
        ws = wb.active
        ws.append(["Movimientos"])
        ws.append(["Fecha", "Detalle", "Retiros", "Depósitos"])
        ws.append([datetime(2026, 9, 28), "COMPRA D1", 54300, None])
        ws.append([datetime(2026, 9, 30), "ABONO NOMINA", None, 3000000])
        buf = io.BytesIO()
        wb.save(buf)
        p3 = c.post("/api/import/preview", files={"file": ("x.xlsx", buf.getvalue(), "application/octet-stream")},
                    data={"account_id": acc}).json()
        assert [(r["date"], r["amount"]) for r in p3["rows"]] == [("2026-09-28", -54300.0), ("2026-09-30", 3000000.0)]

        # --- invertir signo (tarjeta de crédito) y errores legibles
        card = "Fecha;Descripción;Valor\n01/10/2026;TIENDA A;50.000,00\n02/10/2026;TIENDA B;20.000,00\n".encode()
        p4 = c.post("/api/import/preview", files={"file": ("t.csv", card, "text/csv")},
                    data={"account_id": acc, "invert": "true"}).json()
        assert [r["amount"] for r in p4["rows"]] == [-50000.0, -20000.0]
        bad = c.post("/api/import/preview", files={"file": ("x.pdf", b"%PDF-1.4 ...", "application/pdf")},
                     data={"account_id": acc})
        assert bad.status_code == 400 and "PDF" in bad.json()["detail"]

        # --- movimientos manuales + resumen
        assert c.post("/api/transactions", json={"date": "2026-10-04", "amount": -25000, "description": "Almuerzo",
                                                 "account_id": acc, "category_id": cats["Restaurantes y domicilios"]}).status_code == 200
        assert c.post("/api/transactions", json={"date": "2026-13-04", "amount": -1, "account_id": acc}).status_code == 400
        assert c.post("/api/transactions", json={"date": "2026-10-04", "amount": 0, "account_id": acc}).status_code == 400
        tx(c, acc, -1000000, "Pago tarjeta", "2026-10-07")  # transferencia propia: no es gasto
        s = c.get("/api/summary", params={"month": "2026-10"}).json()
        assert s["income"] == 4500000.0
        expected_exp = 185400 * 2 + 18200 + 39900 + 300000 + 25000
        assert s["expense"] == expected_exp, (s["expense"], expected_exp)
        assert s["net"] == 4500000 - expected_exp
        names = {x["name"]: x["total"] for x in s["expense_by_category"]}
        assert names["Mercado"] == 370800.0 and names["Sin categoría"] == 300000.0
        assert "Transferencias propias" not in names
        assert s["uncategorized"] == 1 and len(s["trend"]) == 6 and len(s["daily"]) == 31
        bal = {a["name"]: a["balance"] for a in s["accounts"]}["Cuenta principal"]
        assert bal == 4500000 - expected_exp - 1000000  # el saldo SÍ incluye la transferencia

        # --- reglas: crear una aplica a movimientos sin categoría
        assert c.post("/api/rules", json={"pattern": "cajero", "category_id": cats["Otros gastos"]}).json()["updated"] == 1
        assert c.get("/api/summary", params={"month": "2026-10"}).json()["uncategorized"] == 0

        # --- presupuestos
        assert c.put(f"/api/budgets/{cats['Mercado']}", json={"amount": 300000}).status_code == 200
        b = {x["name"]: x for x in c.get("/api/budgets", params={"month": "2026-10"}).json()}
        assert b["Mercado"]["budget"] == 300000 and b["Mercado"]["spent"] == 370800.0
        assert c.get("/api/summary", params={"month": "2026-10"}).json()["budgets"][0]["pct"] > 100

        # --- filtros y exportación
        assert c.get("/api/transactions", params={"month": "2026-10", "q": "exito"}).json()["total"] == 2
        assert c.get("/api/transactions", params={"month": "2026-10", "category_id": "none"}).json()["total"] == 0
        tr = c.get("/api/transactions", params={"month": "2026-10", "kind": "transferencia"}).json()
        assert tr["total"] == 1 and tr["items"][0]["description"] == "Pago tarjeta"
        assert c.get("/api/transactions", params={"q": "100%"}).json()["total"] == 0
        out = c.get("/api/export.csv", params={"month": "2026-10"})
        assert out.status_code == 200 and out.text.startswith("﻿Fecha;Descripción") and "Registrado por" in out.text

        # --- cuentas
        assert c.delete(f"/api/accounts/{acc}").status_code == 409
        assert c.post("/api/accounts", json={"name": "Efectivo", "kind": "efectivo", "initial_balance": 50000}).status_code == 200
        assert c.post("/api/accounts", json={"name": "efectivo"}).status_code == 409  # sin distinguir mayúsculas

        # --- contraseña y sesión
        assert c.post("/api/auth/password", json={"current": "mala", "new": "nueva-clave-99"}).status_code == 400
        assert c.post("/api/auth/password", json={"current": PW, "new": "nueva-clave-99"}).status_code == 200
        assert c.get("/api/accounts").status_code == 200  # sesión renovada
        c.post("/api/auth/logout")
        c.cookies.clear()
        assert c.post("/api/auth/login", json={"username": "ana", "password": PW}).status_code == 401
        assert c.post("/api/auth/login", json={"username": "nadie", "password": "nueva-clave-99"}).status_code == 401
        assert c.post("/api/auth/login", json={"username": "ANA", "password": "nueva-clave-99"}).status_code == 200


def test_login_lockout():
    fresh()
    with TestClient(app) as c:
        setup_owner(c)
        c.cookies.clear()
        for _ in range(5):
            c.post("/api/auth/login", json={"username": "ana", "password": "x"})
        assert c.post("/api/auth/login", json={"username": "ana", "password": PW}).status_code == 429


# ───────────────────────────── varios usuarios

def test_registration_and_roles():
    fresh()
    with TestClient(app) as a, TestClient(app) as b:
        setup_owner(a)
        code = new_user_invite(a)
        assert len(code) == 11 and code[5] == "-"

        # el código se puede revisar sin sesión (escrito en minúsculas y sin guion también)
        chk = b.get("/api/invites/check", params={"code": code.lower().replace("-", "")}).json()
        assert chk == {"kind": "user", "inviter": "Ana", "account_name": None}
        assert b.get("/api/invites/check", params={"code": "AAAAA-BBBBB"}).status_code == 404

        # validación de usuario / contraseña
        assert register(b, code, "x", "X").status_code == 400
        assert register(b, code, "Bruno Perez", "X").status_code == 400
        assert register(b, code, "bruno", "Bruno", "corta").status_code == 422
        assert register(b, code, "ANA", "Otra Ana").status_code == 409  # ya existe (sin distinguir mayúsculas)
        assert register(b, "ZZZZZ-ZZZZZ", "bruno", "Bruno").status_code == 400
        assert b.get("/api/accounts").status_code == 401

        r = register(b, code, "bruno", "Bruno")
        assert r.status_code == 200
        st = b.get("/api/auth/state").json()
        assert st["authenticated"] and st["user"]["role"] == "member" and st["user"]["display_name"] == "Bruno"
        assert register(TestClient(app), code, "carla", "Carla").status_code == 400  # un solo uso

        # Bruno parte con lo suyo: cuenta propia y reglas de ejemplo; no ve nada de Ana
        assert list(accounts(b)) == ["Cuenta principal"] and len(b.get("/api/rules").json()) > 20
        # permisos de miembro
        assert b.post("/api/invites", json={"kind": "user"}).status_code == 403
        assert b.get("/api/users").status_code == 403
        cat = next(x for x in b.get("/api/categories").json() if x["name"] == "Mercado")
        assert b.put(f"/api/categories/{cat['id']}", json={"name": "X", "kind": "gasto", "color": "#112233"}).status_code == 403
        assert b.delete(f"/api/categories/{cat['id']}").status_code == 403
        assert b.post("/api/categories", json={"name": "Mi categoría", "kind": "gasto", "color": "#112233"}).status_code == 200
        # …y todos la ven (las categorías son compartidas)
        assert any(x["name"] == "Mi categoría" for x in a.get("/api/categories").json())
        assert b.get("/api/auth/state").json()["user"]["role"] == "member"


def test_isolation_between_users():
    fresh()
    with TestClient(app) as a, TestClient(app) as b:
        setup_owner(a)
        make_member(a, b)
        cats = {x["name"]: x["id"] for x in a.get("/api/categories").json()}
        acc_a, acc_b = accounts(a)["Cuenta principal"]["id"], accounts(b)["Cuenta principal"]["id"]
        assert acc_a != acc_b  # cada uno su «Cuenta principal», mismo nombre sin conflicto

        t_a = tx(a, acc_a, -50000, "Secreto de Ana", cat=cats["Mercado"])
        tx(a, acc_a, 3000000, "Nómina Ana", cat=cats["Salario"])
        a.put(f"/api/budgets/{cats['Mercado']}", json={"amount": 100000})
        a.post("/api/rules", json={"pattern": "tienda-ana", "category_id": cats["Hogar"]})

        # B no ve nada de A
        assert b.get("/api/transactions").json()["total"] == 0
        assert b.get("/api/transactions", params={"q": "Secreto"}).json()["total"] == 0
        s = b.get("/api/summary", params={"month": "2026-10"}).json()
        assert s["income"] == 0 and s["expense"] == 0 and s["budgets"] == [] and s["uncategorized"] == 0
        assert [x["name"] for x in s["accounts"]] == ["Cuenta principal"] and s["accounts"][0]["balance"] == 0
        bb = {x["name"]: x for x in b.get("/api/budgets", params={"month": "2026-10"}).json()}
        assert bb["Mercado"]["budget"] is None and bb["Mercado"]["spent"] == 0
        assert all(r["pattern"] != "tienda-ana" for r in b.get("/api/rules").json())
        assert "Secreto" not in b.get("/api/export.csv").text

        # B no puede tocar lo de A, ni adivinando ids (siempre 404: no revela si existe)
        body = {"date": "2026-10-05", "amount": -1, "description": "x", "account_id": acc_a}
        assert b.post("/api/transactions", json=body).status_code == 404
        assert b.put(f"/api/transactions/{t_a}", json={**body, "account_id": acc_b}).status_code == 404
        assert b.delete(f"/api/transactions/{t_a}").status_code == 404
        assert b.put(f"/api/accounts/{acc_a}", json={"name": "Mía ya"}).status_code == 404
        assert b.delete(f"/api/accounts/{acc_a}").status_code == 404
        assert b.post("/api/invites", json={"kind": "account", "account_id": acc_a}).status_code == 404
        f = {"file": ("e.csv", CSV_BANCO.encode("cp1252"), "text/csv")}
        assert b.post("/api/import/preview", files=f, data={"account_id": acc_a}).status_code == 404
        assert b.post("/api/import/commit", json={"account_id": acc_a, "rows": []}).status_code == 404
        # y A sigue intacto
        assert a.get("/api/transactions").json()["total"] == 2
        assert accounts(a)["Cuenta principal"]["name"] == "Cuenta principal"

        # mover un movimiento de B hacia una cuenta ajena tampoco funciona
        t_b = tx(b, acc_b, -1000, "mío")
        assert b.put(f"/api/transactions/{t_b}", json={**body, "account_id": acc_a}).status_code == 404

        # cada uno puede tener una cuenta con el mismo nombre, pero no dos iguales
        assert a.post("/api/accounts", json={"name": "Efectivo", "kind": "efectivo"}).status_code == 200
        assert b.post("/api/accounts", json={"name": "Efectivo", "kind": "efectivo"}).status_code == 200
        assert b.post("/api/accounts", json={"name": "EFECTIVO"}).status_code == 409


def test_shared_account():
    fresh()
    with TestClient(app) as a, TestClient(app) as b, TestClient(app) as c:
        setup_owner(a)
        make_member(a, b, "bruno", "Bruno")
        make_member(a, c, "carla", "Carla")
        cats = {x["name"]: x["id"] for x in a.get("/api/categories").json()}
        assert a.post("/api/accounts", json={"name": "Hogar", "kind": "banco", "initial_balance": 100000}).status_code == 200
        hogar = accounts(a)["Hogar"]["id"]

        # solo quien creó la cuenta invita; el código se muestra una vez y dura 7 días
        inv = a.post("/api/invites", json={"kind": "account", "account_id": hogar})
        assert inv.status_code == 200
        code = inv.json()["code"]
        assert a.post("/api/invites", json={"kind": "account"}).status_code == 400
        pend = a.get("/api/invites").json()
        assert len(pend) == 1 and pend[0]["account_name"] == "Hogar" and "code" not in pend[0]
        chk = b.get("/api/invites/check", params={"code": code}).json()
        assert chk == {"kind": "account", "inviter": "Ana", "account_name": "Hogar"}

        # un código de usuario nuevo no sirve para unirse a una cuenta (y no se gasta)
        ucode = new_user_invite(a)
        assert b.post("/api/invites/redeem", json={"code": ucode}).status_code == 400
        assert register(TestClient(app), ucode, "diego", "Diego").status_code == 200

        # Bruno entra con el código (también sirve pegar el link completo)
        r = b.post("/api/invites/redeem", json={"code": f"http://100.1.2.3:8000/#/unirse?code={code}"})
        assert r.status_code == 200 and r.json()["account_name"] == "Hogar"
        assert b.post("/api/invites/redeem", json={"code": code}).status_code == 404  # un solo uso
        assert c.post("/api/invites/redeem", json={"code": code}).status_code == 404
        assert a.get("/api/invites").json() == []

        # lo ven los dos, con sus roles y miembros
        hb, ha = accounts(b)["Hogar"], accounts(a)["Hogar"]
        assert hb["my_role"] == "member" and ha["my_role"] == "owner"
        assert [m["name"] for m in ha["members"]] == ["Ana", "Bruno"] and hb["balance"] == 100000
        assert "Hogar" not in accounts(c)

        # los dos anotan; cada movimiento dice quién lo hizo
        t1 = tx(a, hogar, -80000, "Mercado semanal", cat=cats["Mercado"])
        t2 = tx(b, hogar, -30000, "Servicios luz", cat=cats["Servicios públicos"])
        items = {i["description"]: i for i in b.get("/api/transactions", params={"scope": "shared"}).json()["items"]}
        assert items["Mercado semanal"]["created_by_name"] == "Ana" and items["Mercado semanal"]["shared"] is True
        assert items["Servicios luz"]["created_by_name"] == "Bruno"
        assert accounts(a)["Hogar"]["balance"] == accounts(b)["Hogar"]["balance"] == 100000 - 110000
        for cli in (a, b):
            s = cli.get("/api/summary", params={"month": "2026-10", "scope": "shared"}).json()
            assert s["expense"] == 110000 and [x["name"] for x in s["accounts"]] == ["Hogar"], s
            assert s["budgets"] == []  # los presupuestos son personales
            priv = cli.get("/api/summary", params={"month": "2026-10"}).json()
            assert priv["expense"] == 0 and priv["uncategorized"] == 0 and "Hogar" not in [x["name"] for x in priv["accounts"]]
            assert cli.get("/api/transactions", params={"month": "2026-10"}).json()["total"] == 0  # privado por defecto
        assert c.get("/api/summary", params={"month": "2026-10", "scope": "shared"}).json()["expense"] == 0
        assert c.get("/api/transactions", params={"scope": "shared"}).json()["total"] == 0

        # un miembro puede editar y borrar movimientos de la cuenta, pero no administrarla
        up = {"date": "2026-10-05", "amount": -85000, "description": "Mercado semanal", "account_id": hogar,
              "category_id": cats["Mercado"]}
        assert b.put(f"/api/transactions/{t1}", json=up).status_code == 200
        assert a.get("/api/transactions", params={"q": "semanal", "scope": "shared"}).json()["items"][0]["amount"] == -85000
        assert b.put(f"/api/accounts/{hogar}", json={"name": "Hackeada"}).status_code == 403
        assert b.delete(f"/api/accounts/{hogar}").status_code == 403
        assert b.post("/api/invites", json={"kind": "account", "account_id": hogar}).status_code == 403
        ana_id = ha["members"][0]["user_id"]
        assert b.delete(f"/api/accounts/{hogar}/members/{ana_id}").status_code == 400  # no se puede sacar al creador
        assert c.delete(f"/api/accounts/{hogar}/members/{ana_id}").status_code == 404

        # presupuestos personales, sobre lo que cada uno ve
        a.put(f"/api/budgets/{cats['Mercado']}", json={"amount": 200000})
        b.put(f"/api/budgets/{cats['Mercado']}", json={"amount": 50000})
        ba = {x["name"]: x for x in a.get("/api/budgets", params={"month": "2026-10"}).json()}["Mercado"]
        bb = {x["name"]: x for x in b.get("/api/budgets", params={"month": "2026-10"}).json()}["Mercado"]
        assert ba["budget"] == 200000 and bb["budget"] == 50000 and ba["spent"] == bb["spent"] == 0  # lo compartido no cuenta

        # importar en la cuenta compartida: lo que sube uno, el otro lo ve como ya importado
        f = lambda: {"file": ("e.csv", CSV_BANCO.encode("cp1252"), "text/csv")}  # noqa: E731
        p = b.post("/api/import/preview", files=f(), data={"account_id": hogar}).json()
        rows = [{k: r[k] for k in ("key", "date", "amount", "description", "category_id")} for r in p["rows"]]
        assert b.post("/api/import/commit", json={"account_id": hogar, "rows": rows}).json()["inserted"] == 6
        assert a.post("/api/import/preview", files=f(), data={"account_id": hogar}).json()["stats"]["duplicates"] == 6
        assert a.get("/api/export.csv", params={"month": "2026-10", "fmt": "csv", "scope": "shared"}).text.count("Bruno") >= 7
        assert "Bruno" not in a.get("/api/export.csv", params={"month": "2026-10", "fmt": "csv"}).text

        # Ana quita a Bruno: pierde el acceso, pero lo que anotó se queda en la cuenta
        bruno_id = b.get("/api/me").json()["id"]
        assert a.delete(f"/api/accounts/{hogar}/members/{bruno_id}").status_code == 200
        assert "Hogar" not in accounts(b) and b.get("/api/transactions", params={"q": "luz"}).json()["total"] == 0
        assert b.put(f"/api/transactions/{t2}", json=up).status_code == 404
        kept = a.get("/api/transactions", params={"q": "luz"}).json()["items"]
        assert len(kept) == 1 and kept[0]["created_by_name"] == "Bruno"

        # Bruno vuelve a entrar y luego sale por su cuenta
        code2 = a.post("/api/invites", json={"kind": "account", "account_id": hogar}).json()["code"]
        assert b.post("/api/invites/redeem", json={"code": code2}).status_code == 200
        assert b.post("/api/invites/redeem", json={"code": a.post("/api/invites", json={"kind": "account", "account_id": hogar}).json()["code"]}).status_code == 409
        assert b.delete(f"/api/accounts/{hogar}/members/{bruno_id}").status_code == 200
        assert "Hogar" not in accounts(b)


def test_scope_separation():
    fresh()
    with TestClient(app) as a, TestClient(app) as b:
        setup_owner(a)
        make_member(a, b, "bruno", "Bruno")
        cats = {x["name"]: x["id"] for x in a.get("/api/categories").json()}
        priv = accounts(a)["Cuenta principal"]["id"]
        a.post("/api/accounts", json={"name": "Conjunta", "kind": "banco"})
        conj = accounts(a)["Conjunta"]["id"]
        tx(a, priv, -20000, "Cine", cat=cats["Entretenimiento"])
        tx(a, conj, -500000, "Arriendo", cat=cats["Vivienda"])
        # mientras nadie se une, la cuenta sigue siendo privada
        assert accounts(a)["Conjunta"]["shared"] is False
        assert a.get("/api/summary", params={"month": "2026-10"}).json()["expense"] == 520000
        code = a.post("/api/invites", json={"kind": "account", "account_id": conj}).json()["code"]
        assert b.post("/api/invites/redeem", json={"code": code}).status_code == 200
        assert accounts(a)["Conjunta"]["shared"] is True
        p = a.get("/api/summary", params={"month": "2026-10"}).json()
        s = a.get("/api/summary", params={"month": "2026-10", "scope": "shared"}).json()
        assert p["expense"] == 20000 and [x["name"] for x in p["expense_by_category"]] == ["Entretenimiento"]
        assert s["expense"] == 500000 and [x["name"] for x in s["accounts"]] == ["Conjunta"]
        assert [x["description"] for x in a.get("/api/transactions").json()["items"]] == ["Cine"]
        assert [x["description"] for x in a.get("/api/transactions", params={"scope": "shared"}).json()["items"]] == ["Arriendo"]
        # ni filtrando por la cuenta se mezclan los ámbitos
        assert a.get("/api/transactions", params={"account_id": conj}).json()["total"] == 0
        assert a.get("/api/summary", params={"month": "2026-10", "scope": "otro"}).status_code == 422
        assert "Conjunta" not in [x["name"] for x in a.get("/api/summary", params={"month": "2026-10"}).json()["accounts"]]


def test_savings():
    fresh()
    with TestClient(app) as a, TestClient(app) as b:
        setup_owner(a)
        make_member(a, b, "bruno", "Bruno")
        r = a.post("/api/savings", json={"name": "Viaje", "target": 1000000, "deadline": "2027-06-01"})
        assert r.status_code == 200
        gid = r.json()["id"]
        assert a.post("/api/savings", json={"name": "x", "target": 0}).status_code == 422
        assert a.post("/api/savings", json={"name": "<b>x</b>", "target": 10}).status_code == 422
        assert a.post("/api/savings", json={"name": "x", "target": 10, "deadline": "no"}).status_code == 400
        g = a.get("/api/savings").json()[0]
        assert g["saved"] == 0 and g["pct"] == 0 and not g["reached"]
        e = a.post(f"/api/savings/{gid}/entries", json={"amount": 250000, "date": "2026-10-01"}).json()
        assert e["saved"] == 250000 and e["pct"] == 25 and not e["just_reached"]
        assert a.post(f"/api/savings/{gid}/entries", json={"amount": -300000}).status_code == 400  # no se retira de más
        assert a.post(f"/api/savings/{gid}/entries", json={"amount": 0}).status_code == 400
        e = a.post(f"/api/savings/{gid}/entries", json={"amount": -50000}).json()
        assert e["saved"] == 200000
        e = a.post(f"/api/savings/{gid}/entries", json={"amount": 800000}).json()
        assert e["reached"] and e["just_reached"] and e["pct"] == 100 and e["reached_at"]
        e2 = a.post(f"/api/savings/{gid}/entries", json={"amount": 10000}).json()
        assert e2["reached"] and not e2["just_reached"] and e2["pct"] == 100
        ents = a.get(f"/api/savings/{gid}/entries").json()
        assert len(ents) == 4
        big = max(ents, key=lambda x: x["amount"])
        assert a.delete(f"/api/savings/{gid}/entries/{big['id']}").status_code == 200  # deja de estar alcanzada
        assert not a.get("/api/savings").json()[0]["reached"]
        # privadas: otro usuario no las ve ni las toca
        assert b.get("/api/savings").json() == []
        assert b.post(f"/api/savings/{gid}/entries", json={"amount": 5}).status_code == 404
        assert b.get(f"/api/savings/{gid}/entries").status_code == 404
        assert b.put(f"/api/savings/{gid}", json={"name": "x", "target": 5}).status_code == 404
        assert b.delete(f"/api/savings/{gid}").status_code == 404
        assert a.put(f"/api/savings/{gid}", json={"name": "Viaje", "target": 150000}).status_code == 200
        assert a.get("/api/savings").json()[0]["reached"]
        assert a.delete(f"/api/savings/{gid}").status_code == 200 and a.get("/api/savings").json() == []


def test_savings_with_accounts():
    fresh()
    with TestClient(app) as a, TestClient(app) as b:
        setup_owner(a)
        make_member(a, b, "bruno", "Bruno")
        new = lambda n, k, s=0: a.post("/api/accounts", json={"name": n, "kind": k, "initial_balance": s}).json()["id"]
        nequi, cash2, debt = new("Nequi", "billetera", 500000), new("Caja", "efectivo", 100000), new("Le debo", "deuda")
        bal = lambda i: next(x["balance"] for x in a.get("/api/accounts").json() if x["id"] == i)
        ajena = b.post("/api/accounts", json={"name": "De Bruno", "kind": "banco"}).json()["id"]
        G = {"name": "Viaje", "target": 300000}
        assert a.post("/api/savings", json={**G, "place": "bolsillo"}).status_code == 400
        assert a.post("/api/savings", json={**G, "place": "bolsillo", "place_account_id": ajena}).status_code == 404
        assert a.post("/api/savings", json={**G, "place": "bolsillo", "place_account_id": debt}).status_code == 400
        assert a.post("/api/savings", json={**G, "place": "otro"}).status_code == 400
        gid = a.post("/api/savings", json={**G, "place": "bolsillo", "place_account_id": nequi}).json()["id"]
        goal = lambda: a.get("/api/savings").json()[0]
        assert goal()["place"] == "bolsillo" and goal()["place_name"] == "Nequi"
        assert a.put(f"/api/savings/{gid}", json=G).status_code == 200 and goal()["place"] == "bolsillo"  # sin mandarlo, no se pierde
        E = f"/api/savings/{gid}/entries"
        # el abono baja la cuenta y no es gasto
        assert a.post(E, json={"amount": 200000, "date": "2026-10-05", "account_id": nequi}).json()["saved"] == 200000
        assert bal(nequi) == 300000
        s = a.get("/api/summary?month=2026-10").json()
        assert s["expense"] == 0 and s["income"] == 0 and s["saved_apart"] == 200000
        # el retiro entra a otra cuenta
        assert a.post(E, json={"amount": -50000, "date": "2026-10-06", "account_id": cash2}).json()["saved"] == 150000
        assert bal(cash2) == 150000 and a.get("/api/summary?month=2026-10").json()["income"] == 0
        # cuentas que no valen: nada queda a medias
        for bad, code in ((ajena, 404), (debt, 400), (9999, 404)):
            assert a.post(E, json={"amount": 1000, "account_id": bad}).status_code == code
        assert goal()["saved"] == 150000
        lst = a.get("/api/transactions?month=2026-10").json()
        assert lst["expense"] == 0 and lst["income"] == 0 and lst["total"] == 2
        txs = {t["description"]: t for t in a.get("/api/transactions?month=2026-10").json()["items"]}
        dep, ret = txs["Ahorro: Viaje"], txs["Retiro de ahorro: Viaje"]
        assert dep["goal_id"] == gid
        # no se edita suelto ni se vuelve gasto
        assert a.put(f"/api/transactions/{dep['id']}", json={"date": "2026-10-05", "amount": -1, "account_id": nequi}).status_code == 400
        gasto = next(c["id"] for c in a.get("/api/categories").json() if c["kind"] == "gasto")
        a.post("/api/transactions/categorize", json={"ids": [dep["id"]], "category_id": gasto})
        assert a.get("/api/summary?month=2026-10").json()["expense"] == 0
        # borrar el abono dejaría la meta en negativo: no se puede, y no cambia nada
        assert a.delete(f"/api/transactions/{dep['id']}").status_code == 400
        assert a.post("/api/transactions/delete", json={"ids": [dep["id"]]}).status_code == 400
        assert bal(nequi) == 300000 and goal()["saved"] == 150000
        # borrar el retiro desde Movimientos lo quita de la meta
        assert a.delete(f"/api/transactions/{ret['id']}").status_code == 200
        assert bal(cash2) == 100000 and goal()["saved"] == 200000
        # borrar el abono desde Ahorro devuelve la plata
        assert a.delete(f"{E}/{a.get(E).json()[0]['id']}").status_code == 200
        assert bal(nequi) == 500000 and goal()["saved"] == 0
        # sin cuenta, como antes; después se le puede poner
        a.post(E, json={"amount": 80000, "date": "2026-10-07"})
        assert goal()["loose"] == 80000 and bal(nequi) == 500000
        eid = a.get(E).json()[0]["id"]
        assert b.put(f"{E}/{eid}/account", json={"account_id": ajena}).status_code == 404
        assert a.put(f"{E}/{eid}/account", json={"account_id": nequi}).status_code == 200
        assert a.put(f"{E}/{eid}/account", json={"account_id": nequi}).status_code == 400
        assert goal()["loose"] == 0 and bal(nequi) == 420000 and a.get(E).json()[0]["account_name"] == "Nequi"
        # al eliminar la meta, lo ahorrado vuelve a la cuenta elegida
        assert a.delete(f"/api/savings/{gid}?to_account_id={ajena}").status_code == 404
        assert a.delete(f"/api/savings/{gid}?to_account_id={cash2}").status_code == 200
        assert bal(cash2) == 180000 and bal(nequi) == 420000 and a.get("/api/savings").json() == []


def test_csrf_and_sanitizing():
    fresh()
    with TestClient(app) as a:
        setup_owner(a)
        evil = {"Origin": "http://evil.local"}
        r = a.post("/api/accounts", json={"name": "X", "kind": "banco"}, headers=evil)
        assert r.status_code == 403 and "Origen" in r.json()["detail"]
        assert a.post("/api/accounts", json={"name": "X", "kind": "banco"}, headers={"Referer": "http://evil.local/x"}).status_code == 403
        assert a.post("/api/accounts", json={"name": "X", "kind": "banco"}, headers={"Sec-Fetch-Site": "cross-site"}).status_code == 403
        assert a.delete("/api/savings/1", headers=evil).status_code == 403
        assert a.post("/api/auth/logout", headers=evil).status_code == 403
        assert a.get("/api/accounts", headers=evil).status_code == 200  # lectura: no cambia nada
        ok = {"Origin": "http://testserver"}
        assert a.post("/api/accounts", json={"name": "Misma", "kind": "banco"}, headers=ok).status_code == 200
        assert a.post("/api/accounts", json={"name": "Tailscale", "kind": "banco"},
                      headers={"Host": "100.64.1.2:8000", "Origin": "http://100.64.1.2:8000"}).status_code == 200
        assert "frame-ancestors 'none'" in a.get("/").headers["content-security-policy"]
        assert a.post("/api/accounts", json={"name": "X", "kind": "banco"}, headers=evil).headers["x-frame-options"] == "DENY"
        # nombres y textos
        for bad in ['"><img src=x onerror=alert(1)>', "a<b", "x\x00y", "línea\nnueva", "zero\u200bwidth"]:
            bad = bad.encode().decode("unicode_escape") if "\\" in bad else bad
            assert a.post("/api/accounts", json={"name": bad, "kind": "banco"}).status_code == 422, bad
        assert a.post("/api/categories", json={"name": "<i>", "kind": "gasto"}).status_code == 422
        assert a.post("/api/categories", json={"name": "Ok", "kind": "gasto", "color": "red;background:url(x)"}).status_code == 422
        acc = accounts(a)["Cuenta principal"]["id"]
        base = {"date": "2026-10-05", "amount": -5, "account_id": acc}
        assert a.post("/api/transactions", json={**base, "description": "a\x07b"}).status_code == 422
        assert a.post("/api/transactions", json={**base, "note": "ok\x00"}).status_code == 422
        assert a.post("/api/transactions", json={**base, "description": "Café <3 & más", "note": "línea1\nlínea2"}).status_code == 200


def test_invite_lifecycle():
    fresh()
    path = D.DB_PATH
    with TestClient(app) as a, TestClient(app) as b:
        setup_owner(a)
        inv = a.post("/api/invites", json={"kind": "user"}).json()
        assert a.get("/api/invites").json()[0]["id"] == inv["id"]
        # revocada: deja de valer
        assert a.delete(f"/api/invites/{inv['id']}").status_code == 200
        assert b.get("/api/invites/check", params={"code": inv["code"]}).status_code == 404
        assert a.delete(f"/api/invites/{inv['id']}").status_code == 404
        # vencida: deja de valer
        inv2 = a.post("/api/invites", json={"kind": "user"}).json()
        con = sqlite3.connect(path)
        con.execute("UPDATE invites SET expires_at = datetime('now','-1 minute') WHERE id=?", (inv2["id"],))
        con.commit()
        assert b.get("/api/invites/check", params={"code": inv2["code"]}).status_code == 404
        assert register(b, inv2["code"], "bruno", "Bruno").status_code == 400
        assert a.get("/api/invites").json() == []
        # solo se guarda el hash del código
        inv3 = a.post("/api/invites", json={"kind": "user"}).json()
        raw = " ".join(str(v) for row in con.execute("SELECT * FROM invites") for v in row)
        assert inv3["code"] not in raw and inv3["code"].replace("-", "") not in raw
        con.close()
        # otro usuario no puede revocar mis invitaciones
        make_member(a, b)
        assert b.delete(f"/api/invites/{inv3['id']}").status_code == 404


def test_invite_bruteforce_is_limited():
    fresh()
    with TestClient(app) as a, TestClient(app) as b:
        setup_owner(a)
        for _ in range(8):
            assert b.get("/api/invites/check", params={"code": "AAAAA-AAAAA"}).status_code == 404
        assert b.get("/api/invites/check", params={"code": new_user_invite(a)}).status_code == 429
        assert register(b, "AAAAA-AAAAA", "x1x", "X").status_code == 429


def test_user_management():
    fresh()
    with TestClient(app) as a, TestClient(app) as b:
        setup_owner(a)
        make_member(a, b)
        users = a.get("/api/users").json()
        assert [u["username"] for u in users] == ["ana", "bruno"] and users[0]["role"] == "owner"
        bruno = users[1]["id"]
        assert "pw_hash" not in users[1]

        # desactivar: su sesión deja de valer y no puede entrar; reactivar lo devuelve
        assert a.put(f"/api/users/{bruno}", json={"disabled": True}).status_code == 200
        assert b.get("/api/accounts").status_code == 401
        r = TestClient(app).post("/api/auth/login", json={"username": "bruno", "password": "clave-de-bruno-1"})
        assert r.status_code == 403 and "desactivado" in r.json()["detail"]
        assert a.put(f"/api/users/{bruno}", json={"disabled": False}).status_code == 200
        assert b.get("/api/accounts").status_code == 200

        # el propietario no se puede desactivar ni cambiar su contraseña por la vía de «restablecer»
        assert a.put(f"/api/users/{users[0]['id']}", json={"disabled": True}).status_code == 400
        assert a.post(f"/api/users/{users[0]['id']}/reset-password", json={"new": "otra-clave-123"}).status_code == 400
        assert a.put("/api/users/999", json={"disabled": True}).status_code == 404

        # olvidó la contraseña: el propietario le pone otra; la vieja y su sesión dejan de servir
        assert b.post(f"/api/users/{bruno}/reset-password", json={"new": "otra-clave-123"}).status_code == 403
        assert a.post(f"/api/users/{bruno}/reset-password", json={"new": "corta"}).status_code == 422
        assert a.post(f"/api/users/{bruno}/reset-password", json={"new": "otra-clave-123"}).status_code == 200
        assert b.get("/api/accounts").status_code == 401
        c = TestClient(app)
        assert c.post("/api/auth/login", json={"username": "bruno", "password": "clave-de-bruno-1"}).status_code == 401
        assert c.post("/api/auth/login", json={"username": "bruno", "password": "otra-clave-123"}).status_code == 200

        # cambiar su propio nombre de usuario
        assert c.put("/api/me", json={"display_name": "Bruno P.", "username": "ana"}).status_code == 409
        assert c.put("/api/me", json={"display_name": "Bruno P.", "username": "b!"}).status_code == 400
        assert c.put("/api/me", json={"display_name": "Bruno P.", "username": "bruno.p"}).status_code == 200
        assert c.get("/api/me").json() == {"id": bruno, "username": "bruno.p", "display_name": "Bruno P.", "role": "member", "email": "", "prefs": PREFS}
        d = TestClient(app)
        assert d.post("/api/auth/login", json={"username": "bruno.p", "password": "otra-clave-123"}).status_code == 200


# ───────────────────────────── migración desde la versión de un solo usuario

LEGACY_SCHEMA = """
CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE accounts (id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE, kind TEXT NOT NULL DEFAULT 'banco',
  initial_balance REAL NOT NULL DEFAULT 0, archived INTEGER NOT NULL DEFAULT 0);
CREATE TABLE categories (id INTEGER PRIMARY KEY, name TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('ingreso','gasto','transferencia')),
  color TEXT NOT NULL DEFAULT '#8a948e', UNIQUE (name, kind));
CREATE TABLE transactions (id INTEGER PRIMARY KEY, date TEXT NOT NULL, amount REAL NOT NULL,
  description TEXT NOT NULL DEFAULT '', note TEXT NOT NULL DEFAULT '',
  account_id INTEGER NOT NULL REFERENCES accounts(id),
  category_id INTEGER REFERENCES categories(id) ON DELETE SET NULL,
  source TEXT NOT NULL DEFAULT 'manual', import_hash TEXT UNIQUE,
  created_at TEXT NOT NULL DEFAULT (datetime('now')));
CREATE INDEX idx_tx_date ON transactions(date);
CREATE INDEX idx_tx_cat ON transactions(category_id);
CREATE INDEX idx_tx_acc ON transactions(account_id);
CREATE TABLE budgets (category_id INTEGER PRIMARY KEY REFERENCES categories(id) ON DELETE CASCADE, amount REAL NOT NULL);
CREATE TABLE rules (id INTEGER PRIMARY KEY, pattern TEXT NOT NULL UNIQUE,
  category_id INTEGER NOT NULL REFERENCES categories(id) ON DELETE CASCADE);
"""


def make_legacy_db(path, configured=True):
    con = sqlite3.connect(path)
    con.executescript(LEGACY_SCHEMA)
    con.execute("INSERT INTO settings VALUES ('secret', ?)", ("ab" * 32,))
    for i, (n, k) in enumerate([("Mercado", "gasto"), ("Salario", "ingreso"), ("Transporte", "gasto")], 1):
        con.execute("INSERT INTO categories(id, name, kind) VALUES (?,?,?)", (i, n, k))
    con.execute("INSERT INTO rules(pattern, category_id) VALUES ('exito', 1), ('nomina', 2)")
    if configured:
        con.execute("INSERT INTO settings VALUES ('pw_hash', ?)", (M.A.hash_password("vieja-clave-123"),))
        con.execute("INSERT INTO accounts(id, name, kind, initial_balance) VALUES (1,'Cuenta principal','banco',1000), (2,'Nequi','billetera',0)")
        con.execute("INSERT INTO budgets VALUES (1, 400000)")
        con.executemany(
            "INSERT INTO transactions(date, amount, description, account_id, category_id, source, import_hash) VALUES (?,?,?,?,?,?,?)",
            [("2026-10-01", 4500000, "NOMINA", 1, 2, "import", "h1"), ("2026-10-02", -185400, "EXITO", 1, 1, "import", "h2"),
             ("2026-10-03", -20000, "Taxi", 2, None, "manual", None)],
        )
    con.commit()
    con.close()


def test_migration_from_single_user():
    path = fresh()
    make_legacy_db(path)
    with TestClient(app) as c:  # arrancar la app migra la base de datos
        con = sqlite3.connect(path)
        assert con.execute("PRAGMA user_version").fetchone()[0] >= 4
        assert con.execute("PRAGMA foreign_key_check").fetchall() == []
        assert con.execute("SELECT value FROM settings WHERE key='pw_hash'").fetchone() is None
        con.close()

        # el usuario de siempre entra como «admin» con su misma contraseña
        assert c.get("/api/auth/state").json()["configured"] is True
        assert c.post("/api/auth/login", json={"username": "admin", "password": "otra"}).status_code == 401
        assert c.post("/api/auth/login", json={"username": "admin", "password": "vieja-clave-123"}).status_code == 200
        me = c.get("/api/me").json()
        assert me["role"] == "owner" and me["username"] == "admin"

        # todo lo suyo sigue ahí
        a = accounts(c)
        assert set(a) == {"Cuenta principal", "Nequi"}
        assert a["Cuenta principal"]["balance"] == 1000 + 4500000 - 185400 and a["Nequi"]["balance"] == -20000
        assert all(x["my_role"] == "owner" for x in a.values())
        assert c.get("/api/transactions").json()["total"] == 3
        s = c.get("/api/summary", params={"month": "2026-10"}).json()
        assert s["income"] == 4500000 and s["expense"] == 205400 and s["uncategorized"] == 1
        assert s["budgets"][0]["name"] == "Mercado" and s["budgets"][0]["budget"] == 400000
        assert {r["pattern"] for r in c.get("/api/rules").json()} == {"exito", "nomina"}
        # el perfil se puede renombrar
        assert c.put("/api/me", json={"display_name": "Jorge", "username": "jorge"}).status_code == 200

        # sigue funcionando todo lo nuevo: invitar, compartir, y un nombre de cuenta repetido ya no choca
        b = TestClient(app)
        make_member(c, b)
        assert b.post("/api/accounts", json={"name": "Nequi", "kind": "billetera"}).status_code == 200
        code = c.post("/api/invites", json={"kind": "account", "account_id": a["Nequi"]["id"]}).json()["code"]
        assert b.post("/api/invites/redeem", json={"code": code}).status_code == 200
        assert b.get("/api/transactions", params={"scope": "shared"}).json()["total"] == 1  # solo el movimiento de la cuenta compartida

    # arrancar de nuevo no vuelve a migrar ni toca los datos
    D.init_db()
    with TestClient(app) as c:
        assert c.post("/api/auth/login", json={"username": "jorge", "password": "vieja-clave-123"}).status_code == 200
        assert c.get("/api/transactions").json()["total"] + c.get("/api/transactions", params={"scope": "shared"}).json()["total"] == 3


def test_migration_of_unconfigured_install():
    path = fresh()
    make_legacy_db(path, configured=False)
    with TestClient(app) as c:
        assert c.get("/api/auth/state").json()["configured"] is False
        setup_owner(c)
        assert list(accounts(c)) == ["Cuenta principal"]
        rules = {r["pattern"] for r in c.get("/api/rules").json()}
        assert {"exito", "nomina", "uber"} <= rules  # reglas de ejemplo (de las categorías que existen)


def test_env_bootstrap_user():
    fresh()
    os.environ["FINANZAS_PASSWORD"], os.environ["FINANZAS_USER"] = "desde-entorno-1", "jefe"
    try:
        with TestClient(app) as c:
            assert c.post("/api/auth/login", json={"username": "jefe", "password": "desde-entorno-1"}).status_code == 200
            assert c.get("/api/me").json()["role"] == "owner"
    finally:
        os.environ.pop("FINANZAS_PASSWORD"), os.environ.pop("FINANZAS_USER")


def test_email_and_prefs():
    fresh()
    with TestClient(app) as c:
        r = c.post("/api/auth/setup", json={"username": "ana", "display_name": "Ana", "password": PW, "email": "  Ana@Correo.com "})
        assert r.status_code == 200, r.text
        me = c.get("/api/me").json()
        assert me["email"] == "ana@correo.com"
        assert me["prefs"] == PREFS
        # correo inválido
        r = c.put("/api/me", json={"display_name": "Ana", "username": "ana", "email": "no-es-correo"})
        assert r.status_code == 422 and "correo" in r.text.lower()
        # cambiar y quitar el correo
        assert c.put("/api/me", json={"display_name": "Ana", "username": "ana", "email": "otra@correo.com"}).status_code == 200
        assert c.get("/api/me").json()["email"] == "otra@correo.com"
        # el correo es único entre usuarios (sin distinguir mayúsculas)
        code = new_user_invite(c)
        with TestClient(app) as b:
            r = b.post("/api/auth/register", json={"code": code, "username": "bruno", "display_name": "Bruno",
                                                   "password": "clave-de-bruno-1", "email": "OTRA@correo.com"})
            assert r.status_code == 409 and "correo" in r.text.lower()
            code = new_user_invite(c)
            r = b.post("/api/auth/register", json={"code": code, "username": "bruno", "display_name": "Bruno", "password": "clave-de-bruno-1"})
            assert r.status_code == 200, r.text
            assert b.get("/api/me").json()["email"] == ""
            # varios usuarios sin correo conviven
            assert b.put("/api/me", json={"display_name": "Bruno", "username": "bruno", "email": ""}).status_code == 200
            assert b.put("/api/me", json={"display_name": "Bruno", "username": "bruno", "email": "otra@correo.com"}).status_code == 409
            # preferencias: personales y validadas
            r = b.put("/api/me/prefs", json={"palette": "oceano", "mode": "dark", "anim": 3})
            assert r.status_code == 200 and r.json() == {**PREFS, "palette": "oceano", "mode": "dark", "anim": 3}
            assert b.put("/api/me/prefs", json={"palette": "<script>", "mode": "auto", "anim": 1}).status_code == 422
            assert b.put("/api/me/prefs", json={"palette": "rosa", "mode": "auto", "anim": 9}).status_code == 422
            assert b.get("/api/me").json()["prefs"]["palette"] == "oceano"
            # gama propia: cuatro colores en hexadecimal, y nada más
            mia = {"accent": "#7a4a2b", "bg": "#f5ede3", "income": "#3f7d4e", "expense": "#b23a2e"}
            r = b.put("/api/me/prefs", json={"palette": "propia", "mode": "auto", "anim": 1, "custom": mia, "size": "grande", "corners": "redonda"})
            assert r.status_code == 200, r.text
            assert b.get("/api/me").json()["prefs"] == {**PREFS, "palette": "propia", "custom": mia, "size": "grande", "corners": "redonda"}
            assert b.put("/api/me/prefs", json={"palette": "propia", "custom": {**mia, "bg": "red;}"}}).status_code == 422
            assert b.put("/api/me/prefs", json={"palette": "propia", "size": "gigante"}).status_code == 422
            todo = {"palette": "t-cafe", "mode": "dark", "custom": {**mia, "warn": "#aa7700"}, "mine": [{"name": " Café ", **mia, "warn": "#aa7700"}],
                    "font": "lexend", "btns": "rectos", "dense": "compacta", "menu": "iconos", "glow": 40, "tint": 10, "glass": 30}
            assert b.put("/api/me/prefs", json=todo).status_code == 200
            assert b.get("/api/me").json()["prefs"] == {**PREFS, **todo, "mine": [{**todo["mine"][0], "name": "Café"}]}
            for malo in ({"palette": "t-<b>"}, {"font": "x"}, {"glow": 101}, {"tint": -1}, {"mine": [{"name": "", **mia}]},
                         {"mine": [{"name": "a", **mia, "bg": "url(x)"}]}, {"mine": [{"name": "a", **mia}] * 13}):
                assert b.put("/api/me/prefs", json=malo).status_code == 422, malo
            assert b.put("/api/me/prefs", json={"palette": "propia"}).status_code == 200  # sin colores: vuelve a la de siempre
            assert b.get("/api/me").json()["prefs"]["palette"] == "bosque"
        assert c.get("/api/me").json()["prefs"]["palette"] == "bosque"
        # el propietario ve el correo de cada persona
        emails = {u["username"]: u["email"] for u in c.get("/api/users").json()}
        assert emails == {"ana": "otra@correo.com", "bruno": "otra@correo.com"} or emails["ana"] == "otra@correo.com"


def test_periodic_backup():
    import app.backup as B
    fresh()
    bdir = tempfile.mkdtemp()
    os.environ["FINANZAS_BACKUP_DIR"] = bdir
    try:
        with TestClient(app) as c:
            setup_owner(c)
            cfg = c.get("/api/backup").json()
            assert cfg["enabled"] is False and cfg["backups"] == [] and cfg["keep"] == 7
            assert B.run_if_due() is False  # desactivadas: no copia
            c.post("/api/accounts", json={"name": "Nequi", "kind": "billetera"})
            # copia manual: archivo SQLite válido con los datos
            st = c.post("/api/backup/run").json()
            assert len(st["backups"]) == 1 and st["last"]
            name = st["backups"][0]["name"]
            data = c.get("/api/backup/" + name)
            assert data.status_code == 200 and data.content[:15] == b"SQLite format 3"
            con = sqlite3.connect(os.path.join(bdir, name))
            assert con.execute("SELECT COUNT(*) FROM accounts WHERE name='Nequi'").fetchone()[0] == 1
            con.close()
            assert oct(os.stat(os.path.join(bdir, name)).st_mode & 0o777) == "0o600"
            # nombres peligrosos no salen del directorio
            for bad in ("..%2Fetc%2Fpasswd", "x.db", "finanzas-20260101-000000.db"):
                assert c.get("/api/backup/" + bad).status_code == 404
            # configuración validada
            assert c.put("/api/backup", json={"enabled": True, "freq": "cada-rato", "keep": 3}).status_code == 422
            assert c.put("/api/backup", json={"enabled": True, "freq": "weekly", "keep": 0}).status_code == 422
            st = c.put("/api/backup", json={"enabled": True, "freq": "weekly", "keep": 2}).json()
            assert st["enabled"] and st["freq"] == "weekly" and st["keep"] == 2 and st["next"]
            # recién copiado: no toca todavía
            assert B.run_if_due() is False
            # simular que la última fue hace 8 días: toca
            with D.db() as con:
                old = (B._now() - B.timedelta(days=8)).isoformat(timespec="seconds")
                B.A.set_setting(con, "backup_last", old)
            os.utime(os.path.join(bdir, name), (0, 0))
            assert B.run_if_due() is True
            names = [b["name"] for b in c.get("/api/backup").json()["backups"]]
            assert len(names) == 2
            # retención: con keep=2 se borran las más viejas
            for _ in range(3):
                B.run_backup("manual")
                import time; time.sleep(1.05)
            assert len(c.get("/api/backup").json()["backups"]) == 2
            # eliminar una copia
            first = c.get("/api/backup").json()["backups"][0]["name"]
            assert len(c.delete("/api/backup/" + first).json()["backups"]) == 1
            # solo el propietario
            code = new_user_invite(c)
            with TestClient(app) as b:
                assert register(b, code, "bruno", "Bruno").status_code == 200
                assert b.get("/api/backup").status_code == 403
                assert b.put("/api/backup", json={"enabled": True, "freq": "daily", "keep": 5}).status_code == 403
                assert b.post("/api/backup/run").status_code == 403
                assert b.get("/api/backup/" + first).status_code == 403
        # sin sesión
        with TestClient(app) as anon:
            assert anon.get("/api/backup").status_code == 401
    finally:
        os.environ.pop("FINANZAS_BACKUP_DIR")


if __name__ == "__main__":
    tests = [v for k, v in sorted(globals().items()) if k.startswith("test_")]
    order = [test_parse_amount, test_parse_date, test_flow, test_login_lockout, test_registration_and_roles,
             test_isolation_between_users, test_shared_account, test_scope_separation, test_savings, test_savings_with_accounts,
             test_csrf_and_sanitizing, test_invite_lifecycle,
             test_invite_bruteforce_is_limited, test_user_management, test_migration_from_single_user,
             test_migration_of_unconfigured_install, test_env_bootstrap_user, test_email_and_prefs,
             test_periodic_backup]
    assert set(order) == set(tests), "falta registrar una prueba"
    for t in order:
        t()
        print("ok  ", t.__name__)
    print("OK")
