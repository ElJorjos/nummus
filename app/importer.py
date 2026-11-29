"""Lectura de extractos bancarios (CSV / XLSX) con formatos típicos de bancos colombianos.

Detecta solo: codificación, separador, fila de encabezados, columnas (fecha, descripción,
valor o débito/crédito), formato de fechas (dd/mm/aaaa) y de montos (1.234.567,89).
Todo se puede corregir desde la interfaz con `overrides`.
"""
import csv
import io
import math
import re
import unicodedata
from collections import Counter
from datetime import date, datetime, timedelta

MAX_ROWS = 20000


class StatementError(ValueError):
    """Error legible para mostrar al usuario."""


def norm(s) -> str:
    """Minúsculas, sin tildes y con espacios colapsados (para reglas y encabezados)."""
    s = unicodedata.normalize("NFKD", str(s if s is not None else ""))
    s = "".join(ch for ch in s if not unicodedata.combining(ch))
    return re.sub(r"\s+", " ", s).strip().lower()


# ---------------------------------------------------------------- fechas

MONTHS = {
    "ene": 1, "enero": 1, "jan": 1, "january": 1,
    "feb": 2, "febrero": 2, "february": 2,
    "mar": 3, "marzo": 3, "march": 3,
    "abr": 4, "abril": 4, "apr": 4, "april": 4,
    "may": 5, "mayo": 5,
    "jun": 6, "junio": 6, "june": 6,
    "jul": 7, "julio": 7, "july": 7,
    "ago": 8, "agosto": 8, "aug": 8, "august": 8,
    "sep": 9, "sept": 9, "septiembre": 9, "setiembre": 9, "september": 9,
    "oct": 10, "octubre": 10, "october": 10,
    "nov": 11, "noviembre": 11, "november": 11,
    "dic": 12, "diciembre": 12, "dec": 12, "december": 12,
}


def _mk(y, m, d):
    if y < 100:
        y += 2000
    if not (1990 <= y <= 2100):
        return None
    try:
        return date(y, m, d).isoformat()
    except ValueError:
        return None


def parse_date(v, order="dmy"):
    """Devuelve 'AAAA-MM-DD' o None."""
    if v is None:
        return None
    if isinstance(v, datetime):
        return v.date().isoformat()
    if isinstance(v, date):
        return v.isoformat()
    if isinstance(v, (int, float)) and not isinstance(v, bool):
        if 30000 < v < 80000:  # serial de Excel
            return (date(1899, 12, 30) + timedelta(days=int(v))).isoformat()
        return None
    s = str(v).replace(" ", " ").strip()
    if not s:
        return None

    m = re.match(r"^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?:[ T,].*)?$", s)
    if m:
        return _mk(int(m[1]), int(m[2]), int(m[3]))

    if re.match(r"^\d{8}$", s):
        if 1990 <= int(s[:4]) <= 2100:
            return _mk(int(s[:4]), int(s[4:6]), int(s[6:]))
        return _mk(int(s[4:]), int(s[2:4]), int(s[:2]))

    m = re.match(r"^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2,4})(?:[ T,].*)?$", s)
    if m:
        a, b, y = int(m[1]), int(m[2]), int(m[3])
        first, second = (b, a) if order == "mdy" else (a, b)  # (mes, día) o (día, mes)
        if order == "mdy":
            res = _mk(y, a, b)
            return res or _mk(y, b, a)
        res = _mk(y, second, first)
        return res or _mk(y, first, second)  # tolera m/d si d/m es imposible

    m = re.match(r"^(\d{1,2})\s*(?:de\s+)?([a-záéíóúñ]+)\.?,?\s*(?:de\s+)?(\d{2,4})", s.lower())
    if m and norm(m[2]) in MONTHS:
        return _mk(int(m[3]), MONTHS[norm(m[2])], int(m[1]))
    return None


# ---------------------------------------------------------------- montos

_CURRENCY = re.compile(r"(col\$|cop|usd|eur|us\$|\$|€)", re.I)


def parse_amount(v):
    """Interpreta montos en formato colombiano o anglosajón. None si no es un número."""
    if v is None or isinstance(v, bool):
        return None
    if isinstance(v, (int, float)):
        if isinstance(v, float) and (math.isnan(v) or math.isinf(v)):
            return None
        return float(v)
    s = str(v).replace(" ", " ").strip().lower()
    if not s or s in ("-", "--"):
        return None
    s = _CURRENCY.sub("", s).strip()
    neg = False
    if s.startswith("(") and s.endswith(")"):
        neg, s = True, s[1:-1]
    m = re.search(r"(?<=\d)\s*(cr|db|dr|c|d)\.?$", s)
    if m:
        neg = neg or m[1] in ("db", "dr", "d")
        s = s[: m.start()]
    if any(ch in s for ch in "-−–"):
        neg = True
    d = re.sub(r"[^\d.,]", "", s)
    if not re.search(r"\d", d):
        return None

    if "," in d and "." in d:
        dec = "," if d.rfind(",") > d.rfind(".") else "."
        thou = "." if dec == "," else ","
        d = d.replace(thou, "").replace(dec, ".")
    elif "," in d or "." in d:
        sep = "," if "," in d else "."
        parts = d.split(sep)
        if len(parts) > 2:
            d = "".join(parts)  # 1.234.567 -> miles
        else:
            ip, fp = parts
            if len(fp) == 3 and 1 <= len(ip) <= 3 and ip != "0":
                d = ip + fp  # 1.234 -> 1234 (miles, como en pesos colombianos)
            else:
                d = (ip or "0") + "." + fp
    try:
        val = float(d)
    except ValueError:
        return None
    return -val if neg else val


# ---------------------------------------------------------------- lectura del archivo

def _decode(data: bytes) -> str:
    for enc in ("utf-8-sig", "cp1252"):
        try:
            return data.decode(enc)
        except UnicodeDecodeError:
            continue
    return data.decode("latin-1", errors="replace")


def _sniff_delimiter(lines):
    best, best_score = ";", (-1.0, 0)
    sample = [ln for ln in lines if ln.strip()][:30]
    for delim in (";", ",", "\t", "|"):
        counts = [len(r) for r in csv.reader(sample, delimiter=delim)]
        if not counts:
            continue
        mode, freq = Counter(counts).most_common(1)[0]
        if mode < 2:
            continue
        score = (freq / len(counts), mode)
        if score > best_score:
            best, best_score = delim, score
    return best


def read_table(filename: str, data: bytes):
    name = (filename or "").lower()
    if data[:4] == b"%PDF" or name.endswith(".pdf"):
        raise StatementError(
            "Los PDF no se pueden leer. Descarga el extracto en CSV o Excel (.xlsx) desde tu banco."
        )
    if data[:8] == b"\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1" or name.endswith(".xls"):
        raise StatementError(
            "Formato .xls antiguo no soportado. Ábrelo en Excel y guárdalo como .xlsx o CSV."
        )
    if data[:2] == b"PK" or name.endswith((".xlsx", ".xlsm")):
        from openpyxl import load_workbook

        try:
            wb = load_workbook(io.BytesIO(data), read_only=True, data_only=True)
        except Exception:
            raise StatementError("No pude abrir el Excel. ¿Está dañado o protegido con contraseña?")
        best = []
        for ws in wb.worksheets:
            rows = []
            for r in ws.iter_rows(values_only=True):
                rows.append(list(r))
                if len(rows) > MAX_ROWS:
                    break
            if len([r for r in rows if any(c not in (None, "") for c in r)]) > len(
                [r for r in best if any(c not in (None, "") for c in r)]
            ):
                best = rows
        return best
    text = _decode(data)
    lines = text.splitlines()
    delim = _sniff_delimiter(lines)
    return [row for row in csv.reader(lines, delimiter=delim)][: MAX_ROWS + 1]


# ---------------------------------------------------------------- columnas

KEYWORDS = {
    "date": ["fecha", "date", "fec"],
    "balance": ["saldo", "balance"],
    "debit": ["debito", "debitos", "debit", "retiro", "retiros", "egreso", "egresos",
              "cargo", "cargos", "salida"],
    "credit": ["credito", "creditos", "credit", "deposito", "depositos", "abono", "abonos",
               "ingreso", "ingresos", "entrada"],
    "amount": ["valor", "monto", "importe", "amount", "cantidad"],
    "desc": ["descripcion", "detalle", "concepto", "description", "transaccion", "referencia",
             "glosa", "observacion", "establecimiento", "comercio", "movimiento"],
}
_ORDER = ["date", "balance", "debit", "credit", "amount", "desc"]


def _tokens(h):
    return set(re.findall(r"[a-z0-9]+", norm(h)))


def _match_kind(cell):
    h = norm(cell)
    if not h:
        return None
    toks = _tokens(h)
    for kind in _ORDER:
        if any(kw in toks or h.startswith(kw) for kw in KEYWORDS[kind]):
            return kind
    return None


def _find_header_row(rows):
    for i, row in enumerate(rows[:50]):
        hits = sum(1 for c in row if c not in (None, "") and _match_kind(c))
        if hits >= 2:
            return i
    return None


def _detect_mapping(header):
    kinds = [_match_kind(c) for c in header]
    mapping = {k: None for k in ("date", "desc", "amount", "debit", "credit", "balance")}
    for kind in ("date", "balance", "debit", "credit", "amount"):
        for i, k in enumerate(kinds):
            if k == kind:
                mapping[kind] = i
                break
    # la descripción: la palabra clave más específica gana, sin importar el orden de columnas
    taken = {v for v in mapping.values() if v is not None}
    for kw in KEYWORDS["desc"]:
        found = None
        for i, c in enumerate(header):
            if i in taken:
                continue
            h = norm(c)
            if kw in _tokens(h) or h.startswith(kw):
                found = i
                break
        if found is not None:
            mapping["desc"] = found
            break
    return mapping


def _guess_without_header(rows, order):
    width = max((len(r) for r in rows[:30]), default=0)
    sample = rows[:30]
    date_scores, num_scores, text_len = [], [], []
    for i in range(width):
        cells = [r[i] for r in sample if i < len(r) and r[i] not in (None, "")]
        n = max(len(cells), 1)
        date_scores.append(sum(parse_date(c, order) is not None for c in cells) / n)
        num_scores.append(sum(parse_amount(c) is not None for c in cells) / n)
        text_len.append(sum(len(str(c)) for c in cells) / n)
    m = {k: None for k in ("date", "desc", "amount", "debit", "credit", "balance")}
    if date_scores:
        m["date"] = max(range(width), key=lambda i: date_scores[i])
    numeric = [i for i in range(width) if num_scores[i] > 0.7 and i != m["date"]
               and date_scores[i] < 0.5]
    if numeric:
        m["amount"] = numeric[0]
        if len(numeric) > 1:
            m["balance"] = numeric[-1]
    texty = [i for i in range(width) if i not in (m["date"], m["amount"], m["balance"])]
    if texty:
        m["desc"] = max(texty, key=lambda i: text_len[i])
    return m


def _cell(row, idx):
    if idx is None or idx < 0 or idx >= len(row):
        return None
    v = row[idx]
    return v.strip() if isinstance(v, str) else v


def parse_statement(filename: str, data: bytes, overrides: dict | None = None) -> dict:
    """Lee el archivo y devuelve movimientos normalizados + el mapeo de columnas usado."""
    overrides = overrides or {}
    if filename.lower().endswith(".pdf") or data[:5] == b"%PDF-":
        from .pdfstatement import parse_pdf  # import tardío: pdfstatement usa funciones de este módulo
        return parse_pdf(data, overrides, overrides.get("password"))
    order = overrides.get("date_order") or "dmy"
    rows = read_table(filename, data)
    rows = [r for r in rows if any(c not in (None, "") for c in r)]
    if not rows:
        raise StatementError("El archivo está vacío.")

    header_row = overrides.get("header_row")
    if header_row is None:
        header_row = _find_header_row(rows)
    elif header_row < 0:
        header_row = None

    if header_row is not None and header_row < len(rows):
        header = [str(c).strip() if c is not None else "" for c in rows[header_row]]
        mapping = _detect_mapping(header)
        body = rows[header_row + 1:]
    else:
        width = max(len(r) for r in rows[:30])
        header = [f"Columna {i + 1}" for i in range(width)]
        mapping = _guess_without_header(rows, order)
        body = rows
        header_row = None

    for key, ov in (("date", "col_date"), ("desc", "col_desc"), ("amount", "col_amount"),
                    ("debit", "col_debit"), ("credit", "col_credit")):
        if overrides.get(ov) is not None:
            mapping[key] = None if overrides[ov] < 0 else overrides[ov]
    # si el usuario fija una sola columna de valor, descarta débito/crédito detectados
    if overrides.get("col_amount") is not None and overrides["col_amount"] >= 0 \
            and overrides.get("col_debit") is None and overrides.get("col_credit") is None:
        mapping["debit"] = mapping["credit"] = None

    split = mapping["debit"] is not None and mapping["credit"] is not None
    if mapping["date"] is None:
        raise StatementError("No encontré la columna de fecha. Indícala en «Ajustar columnas».")
    if not split and mapping["amount"] is None:
        raise StatementError("No encontré la columna del valor. Indícala en «Ajustar columnas».")

    invert = bool(overrides.get("invert"))
    out, skipped = [], []
    for r in body:
        d = parse_date(_cell(r, mapping["date"]), order)
        if not d:
            skipped.append("sin fecha válida")
            continue
        if split:
            deb = parse_amount(_cell(r, mapping["debit"])) or 0.0
            cre = parse_amount(_cell(r, mapping["credit"])) or 0.0
            amount = abs(cre) - abs(deb)
        else:
            amount = parse_amount(_cell(r, mapping["amount"]))
            if amount is None:
                skipped.append("sin monto")
                continue
        if invert:
            amount = -amount
        if abs(amount) < 0.005:
            skipped.append("monto cero")
            continue
        raw_desc = _cell(r, mapping["desc"])
        desc = re.sub(r"\s+", " ", str(raw_desc)).strip() if raw_desc not in (None, "") else ""
        out.append({"date": d, "amount": round(amount, 2),
                    "description": desc[:300] or "(sin descripción)"})
        if len(out) >= MAX_ROWS:
            break

    warnings = []
    if not out:
        raise StatementError(
            "No pude leer ningún movimiento. Revisa las columnas en «Ajustar columnas» "
            "o el formato de fecha."
        )
    if not split and all(o["amount"] > 0 for o in out) and len(out) >= 5:
        warnings.append(
            "Todos los montos salieron positivos. Si en tu extracto los gastos aparecen como "
            "positivos (común en tarjetas de crédito), activa «Invertir signo»."
        )
    if skipped and len(skipped) > max(3, len(body) * 0.3):
        warnings.append(
            f"Se omitieron {len(skipped)} filas de {len(body)}; revisa que las columnas y el "
            "formato de fecha estén bien."
        )
    return {
        "headers": header,
        "header_row": header_row,
        "mapping": mapping,
        "mode": "split" if split else "signed",
        "rows": out,
        "skipped": len(skipped),
        "warnings": warnings,
    }
