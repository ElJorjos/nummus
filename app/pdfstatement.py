"""Lectura de extractos bancarios en PDF (con texto, no escaneados).

No hay un formato único: cada banco o billetera arma el PDF distinto. Por eso se lee el texto
línea por línea y se buscan las que empiezan con una fecha y terminan con uno o dos montos
(valor y, a veces, saldo). El signo se decide, en este orden, así:
  1. si el monto trae signo explícito (-, paréntesis, DB/CR);
  2. si hay columna de saldo: por cómo cambió el saldo respecto a la fila anterior;
  3. por palabras de la descripción («pago», «retiro», «recibiste»…).
El usuario siempre ve una vista previa y puede invertir el signo o desmarcar filas.
"""
import io
import re
from datetime import date

from .importer import MONTHS, StatementError, norm, parse_amount

MAX_PAGES = 80
OCR_MAX_PAGES = 12  # el OCR tarda ~2 s por página: tope para no dejar la petición colgada
MAX_ROWS = 20000

_MON = "|".join(sorted((k for k in MONTHS if len(k) >= 3), key=len, reverse=True))

# fecha al inicio de la línea: (patrón, tipo)
_DATE_PATTERNS = [
    (re.compile(r"^(\d{4})[/\-.](\d{1,2})[/\-.](\d{1,2})(?!\d)"), "ymd"),
    (re.compile(r"^(\d{1,2})\s*[/\-.]\s*(\d{1,2})\s*[/\-.]\s*(\d{4}|\d{2})(?![\d/])"), "dmy"),
    (re.compile(rf"^(\d{{1,2}})[ /\-.]+(?:de\s+)?({_MON})\.?(?:[ /\-.,]+(?:de\s+)?(\d{{4}}|\d{{2}}))?(?![a-záéíóú])", re.I), "dmony"),
    (re.compile(r"^(\d{1,2})\s*[/\-.]\s*(\d{1,2})(?!\s*[\d/\-.])"), "dm"),
]

# monto: tiene separador de miles/decimales o signo $ (un entero suelto puede ser una referencia)
_AMT_TOKEN = re.compile(
    r"^[-−–+(]?\$?[-−–+]?\d[\d.,]*[)]?[-−–+]?(?:cr|db|dr)?$", re.I)

_SKIP = re.compile(
    r"saldo\s+(anterior|inicial|final|actual|disponible|total|promedio)|nuevo saldo|total\s+(abonos|cargos|debitos|creditos|"
    r"retiros|depositos|ingresos|egresos)|resumen|p[aá]gina|pagina|^fecha\b", re.I)

_NEG_WORDS = ("pago", "compra", "retiro", "envio", "enviaste", "envi", "cuota", "debito", "cargo", "comision", "iva",
              "impuesto", "4x1000", "gmf", "avance", "transferencia a", "transf a", "pse", "cobro", "gasto")
_POS_WORDS = ("recibiste", "recibido", "abono", "deposito", "consignacion", "nomina", "interes", "rendimiento",
              "transferencia de", "transf de", "reembolso", "devolucion", "ingreso", "credito", "pago recibido", "te enviaron", "recarga desde", "recarga de")


def _clean_token(t: str) -> str:
    return t.replace(" ", " ").strip()


def _is_money(t: str) -> bool:
    """Un número suelto puede ser una referencia: solo cuenta como valor si trae $ o separador."""
    t = _clean_token(t)
    if not _AMT_TOKEN.match(t):
        return False
    if not (re.search(r"[.,]", t) or "$" in t):
        return False
    return parse_amount(t) is not None


def _scan_amounts(line: str):
    """Separa la descripción de los valores, estén al final (Nequi) o en medio (Daviplata).
    Devuelve (texto, [valores]) quitando los números de referencia del principio."""
    line = re.sub(r"\$\s+", "$", line.replace(" ", " ").strip())
    toks = line.split()
    idx = [i for i, t in enumerate(toks) if _is_money(t)]
    if len(idx) > 3:
        idx = idx[-3:]
    amts = [_clean_token(toks[i]) for i in idx]
    drop = set(idx)
    rest = [t for i, t in enumerate(toks) if i not in drop]
    while rest and re.fullmatch(r"\d{4,}", rest[0]):  # número de autorización, destino…
        rest.pop(0)
    return " ".join(rest), amts


def _explicit_sign(tok: str):
    """Signo que trae el propio token: -1, 1, o None si no dice nada."""
    t = _clean_token(tok).lower()
    if re.search(r"^[(−–-]|[−–)-]$|^\$[−–-]|(?<=\d)(db|dr)$", t) or t.endswith("db"):
        return -1
    if t.endswith("+") or t.startswith("+") or t.endswith("cr"):
        return 1
    return None


def _find_period(text: str):
    """Rango (inicio, fin) del extracto, si el encabezado lo trae completo; si no, solo un año."""
    ds = []
    for m in re.finditer(r"(?<!\d)(\d{4})[/\-.](\d{1,2})[/\-.](\d{1,2})(?!\d)", text):
        try:
            ds.append(date(int(m[1]), int(m[2]), int(m[3])))
        except ValueError:
            pass
    for m in re.finditer(r"(?<!\d)(\d{1,2})[/\-.](\d{1,2})[/\-.](\d{4})(?!\d)", text):
        try:
            ds.append(date(int(m[3]), int(m[2]), int(m[1])))
        except ValueError:
            pass
    for m in re.finditer(rf"(\d{{1,2}})\s+(?:de\s+)?({_MON})\.?\s+(?:de\s+)?(\d{{4}})", text, re.I):
        mo = MONTHS.get(m[2].lower())
        if mo:
            try:
                ds.append(date(int(m[3]), mo, int(m[1])))
            except ValueError:
                pass
    if ds:
        return min(ds), max(ds), None
    ys = re.findall(r"(?<!\d)(20\d{2})(?!\d)", text)
    if ys:
        return None, None, int(max(set(ys), key=ys.count))
    return None, None, None


def _year_for(month: int, period):
    lo, hi, year = period
    if lo and hi:
        if lo.year == hi.year:
            return lo.year
        return lo.year if month >= lo.month else hi.year  # extracto que cruza diciembre-enero
    return year


def _parse_line_date(line: str, period):
    """(iso, resto de la línea) o None."""
    s = line.lstrip()
    for rx, kind in _DATE_PATTERNS:
        m = rx.match(s)
        if not m:
            continue
        try:
            if kind == "ymd":
                y, mo, d = int(m[1]), int(m[2]), int(m[3])
            elif kind == "dmy":
                d, mo, y = int(m[1]), int(m[2]), int(m[3])
                if y < 100:
                    y += 2000
            elif kind == "dmony":
                d, mo = int(m[1]), MONTHS[m[2].lower()]
                y = int(m[3]) if m[3] else _year_for(mo, period)
                if y is not None and y < 100:
                    y += 2000
            else:  # dd/mm sin año
                d, mo = int(m[1]), int(m[2])
                y = _year_for(mo, period)
            if y is None:
                continue
            return date(y, mo, d).isoformat(), s[m.end():].strip(" -–|")
        except (ValueError, KeyError):
            continue
    return None


def _word_sign(desc: str):
    n = norm(desc)
    pos = any(w in n for w in _POS_WORDS)
    neg = any(w in n for w in _NEG_WORDS)
    if pos and not neg:
        return 1
    if neg and not pos:
        return -1
    if pos and neg:  # «pago recibido» y similares: gana lo más específico (más largo)
        return 1 if max((len(w) for w in _POS_WORDS if w in n), default=0) >= max((len(w) for w in _NEG_WORDS if w in n), default=0) else -1
    return None


def _needs_password(e: BaseException) -> bool:
    """pdfplumber envuelve el error de pdfminer (PDFPasswordIncorrect) en PdfminerException."""
    names = [type(e).__name__] + [type(a).__name__ for a in e.args] + ([type(e.__cause__).__name__] if e.__cause__ else [])
    return any(k in n.lower() for n in names for k in ("password", "encrypt", "decrypt"))


def _ocr_page(page) -> str:
    """Lee con reconocimiento de texto una página que es una imagen (así son los extractos de Daviplata)."""
    try:
        import pytesseract
        from pytesseract import TesseractNotFoundError
    except ImportError:
        raise StatementError(
            "Este PDF es una imagen y este servidor no tiene instalado el lector de imágenes (OCR). "
            "Reconstruye la app con la versión nueva, o descarga el extracto en Excel o CSV.")
    try:
        img = page.to_image(resolution=300).original
        return pytesseract.image_to_string(img, lang="spa+eng")
    except TesseractNotFoundError:
        raise StatementError(
            "Este PDF es una imagen y falta el programa de OCR (tesseract) en el servidor. "
            "Reconstruye la app con la versión nueva (docker compose up -d --build).")
    except Exception:
        raise StatementError("Este PDF es una imagen y no pude reconocer su texto.")


def _extract_text(data: bytes, password: str | None):
    try:
        import pdfplumber
    except ImportError:  # pragma: no cover
        raise StatementError("Este servidor no tiene instalado el lector de PDF (pdfplumber).")
    try:
        pdf = pdfplumber.open(io.BytesIO(data), password=password or None)
    except Exception as e:  # pdfminer lanza varias clases según la versión
        if _needs_password(e):
            raise StatementError(
                "La contraseña del PDF no es correcta. Inténtalo de nuevo." if password
                else "Este PDF tiene contraseña. Escríbela para poder leerlo (en Nequi y Daviplata suele ser tu cédula)."
            )
        raise StatementError("No pude abrir el PDF. Puede estar dañado; descárgalo de nuevo desde tu banco.")
    pages, ocr_pages = [], []
    try:
        for i, page in enumerate(pdf.pages[:MAX_PAGES]):
            t = page.extract_text(x_tolerance=2, y_tolerance=3) or ""
            if len(t.strip()) < 40 and page.images:
                ocr_pages.append(i)  # página hecha de imágenes: se lee con OCR más abajo
            pages.append(t)
        for i in ocr_pages[:OCR_MAX_PAGES]:
            pages[i] = _ocr_page(pdf.pages[i])
    except StatementError:
        raise
    except Exception as e:
        if _needs_password(e):
            raise StatementError("La contraseña del PDF no es correcta. Inténtalo de nuevo.")
        raise StatementError("No pude leer el texto del PDF.")
    finally:
        pdf.close()
    return pages, (len(ocr_pages), min(len(ocr_pages), OCR_MAX_PAGES))


_TOT_CRE = re.compile(r"(?:total\s+abonos|mas\s+creditos|total\s+creditos|total\s+(?:depositos|consignaciones))"
                      r"[^\d$-]{0,20}\$?\s?([\d.,]+)")
_TOT_DEB = re.compile(r"(?:total\s+cargos|menos\s+debitos|total\s+debitos|total\s+retiros)"
                      r"[^\d$-]{0,20}\$?\s?([\d.,]+)")


def _declared_totals(text: str):
    """Totales que el propio extracto dice tener (abonos y cargos), para comprobar la lectura."""
    n = norm(text)
    out = []
    for rx in (_TOT_CRE, _TOT_DEB):
        m = rx.search(n)
        v = parse_amount(m[1]) if m else None
        out.append(abs(v) if v is not None else None)
    return out[0], out[1]


def parse_pdf(data: bytes, overrides: dict | None = None, password: str | None = None) -> dict:
    overrides = overrides or {}
    pages, (ocr_total, ocr_done) = _extract_text(data, password)
    used_ocr = ocr_done > 0
    text = "\n".join(pages)
    if len(text.strip()) < 30:
        raise StatementError(
            "Este PDF parece una imagen escaneada, sin texto que se pueda leer. "
            "Descarga el extracto directamente desde la app o la página de tu banco.")
    period = _find_period(text[:4000])

    raw = []  # (iso, desc, [tokens de monto])
    skipped = 0
    for line in text.splitlines():
        line = line.strip()
        if not line:
            continue
        pd = _parse_line_date(line, period)
        if not pd:
            continue
        iso, rest = pd
        if _SKIP.search(rest):
            skipped += 1
            continue
        desc, amts = _scan_amounts(rest)
        if not amts:
            skipped += 1
            continue
        raw.append((iso, desc, amts))
        if len(raw) >= MAX_ROWS:
            break
    if not raw:
        raise StatementError(
            "No encontré movimientos en este PDF. Si es un extracto de tu banco con un formato poco común, "
            "descárgalo en Excel o CSV si tu banco lo permite.")

    # ¿hay columna de saldo? Es la última cuando casi todas las filas traen 2 o más montos.
    with_two = sum(len(a) >= 2 for _, _, a in raw)
    has_balance = with_two >= max(2, 0.6 * len(raw))

    # Primera pasada: fecha, descripción, valor y saldo tal como vienen.
    items = []
    for iso, desc, amts in raw:
        if has_balance and len(amts) >= 2:
            bal, body = parse_amount(amts[-1]), amts[:-1]
        else:
            bal, body = None, amts
        if len(body) == 2:  # débitos y créditos en columnas separadas
            deb, cre = abs(parse_amount(body[0]) or 0), abs(parse_amount(body[1]) or 0)
            val, signed = cre - deb, True
        else:
            v = parse_amount(body[-1])
            if v is None:
                skipped += 1
                continue
            sg = _explicit_sign(body[-1])
            signed = sg is not None
            val = sg * abs(v) if signed else abs(v)
        items.append({"date": iso, "desc": desc, "val": val, "signed": signed, "bal": bal})
    if not items:
        raise StatementError("No pude leer ningún movimiento de este PDF.")

    # Segunda pasada: el saldo manda. El extracto puede venir del más viejo al más nuevo o al revés,
    # así que se prueban las dos lecturas y gana la que cuadre con más filas.
    def fits(i, j):
        """¿El salto de saldo entre las filas i y j equivale al valor de la fila i?"""
        a, b, v = items[i]["bal"], items[j]["bal"], abs(items[i]["val"])
        if a is None or b is None:
            return None
        return abs(abs(a - b) - v) < 0.02 * max(1.0, v) + 0.01

    older_first = [fits(i, i - 1) for i in range(1, len(items))]          # saldo anterior = fila de arriba
    newer_first = [fits(i, i + 1) for i in range(len(items) - 1)]         # saldo anterior = fila de abajo
    score = lambda xs: sum(1 for x in xs if x)
    usable = sum(1 for x in older_first + newer_first if x is not None) / 2 or 1
    best, prev_of = max(((score(older_first), -1), (score(newer_first), 1)), key=lambda t: t[0])
    use_balance = best >= 0.6 * usable

    # Si en el archivo hay valores con menos explícito, los que no lo traen son entradas.
    explicit_neg = any(it["signed"] and it["val"] < 0 for it in items)

    out, sign_guess = [], 0
    for i, it in enumerate(items):
        val = it["val"]
        if not it["signed"]:
            s = None
            if use_balance:
                j = i + prev_of
                if 0 <= j < len(items) and items[i]["bal"] is not None and items[j]["bal"] is not None:
                    delta = items[i]["bal"] - items[j]["bal"]
                    if abs(abs(delta) - abs(val)) < 0.02 * max(1.0, abs(val)) + 0.01:
                        s = 1 if delta > 0 else -1
            if s is None and explicit_neg:
                s = 1
            if s is None:
                s = _word_sign(it["desc"])
            if s is None:
                s, _g = -1, None  # en un extracto lo más común son gastos
                sign_guess += 1
            val = s * abs(val)
        if overrides.get("invert"):
            val = -val
        if abs(val) < 0.005:
            skipped += 1
            continue
        out.append({"date": it["date"], "amount": round(val, 2),
                    "description": re.sub(r"\s+", " ", it["desc"]).strip()[:300] or "(sin descripción)"})

    if not out:
        raise StatementError("No pude leer ningún movimiento de este PDF.")
    warnings = []
    if used_ocr:
        warnings.append("Este PDF era una imagen, así que lo leí con reconocimiento de texto (OCR). "
                        "Revisa con cuidado los valores antes de importar.")
    else:
        warnings.append("Leí este PDF automáticamente. Revisa fecha, valor y signo (gasto o ingreso) antes de "
                        "importar; cada fila se puede corregir o desmarcar.")
    if ocr_total > ocr_done:
        warnings.append(f"El PDF tiene {ocr_total} páginas en imagen y solo pude leer las primeras {ocr_done}. "
                        "Súbelo por partes si falta algo.")
    cre, deb = _declared_totals(text[:6000])
    got_cre = round(sum(o["amount"] for o in out if o["amount"] > 0), 2)
    got_deb = round(-sum(o["amount"] for o in out if o["amount"] < 0), 2)
    if cre is not None and deb is not None:
        if abs(got_cre - cre) < 1 and abs(got_deb - deb) < 1:
            warnings.append(f"Comprobado: lo que leí cuadra con el resumen del propio extracto "
                            f"(entradas {got_cre:,.0f} y salidas {got_deb:,.0f}).".replace(",", "."))
        else:
            warnings.append(
                f"Ojo: el extracto dice que suma {cre:,.0f} de entradas y {deb:,.0f} de salidas, y yo leí "
                f"{got_cre:,.0f} y {got_deb:,.0f}. Puede que falte alguna fila o que algún valor esté mal; "
                "revisa la lista antes de importar.".replace(",", "."))
    if sign_guess:
        warnings.append(f"En {sign_guess} movimiento{'s' if sign_guess != 1 else ''} no pude saber si era gasto o ingreso "
                        "y los marqué como gasto. Si todo salió al revés, activa «Invertir signo».")
    return {
        "headers": [], "header_row": None,
        "mapping": {"date": None, "desc": None, "amount": None, "debit": None, "credit": None},
        "mode": "pdf", "rows": out, "skipped": skipped, "warnings": warnings,
    }
