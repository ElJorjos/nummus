"""Pruebas del lector de PDF con extractos sintéticos (no dependen del servidor web)."""
import io
import subprocess
import shutil

import pytest

pytest.importorskip("reportlab")
pytest.importorskip("pdfplumber")
from reportlab.lib.pagesizes import A4  # noqa: E402
from reportlab.pdfgen import canvas  # noqa: E402

from app.importer import StatementError, parse_statement  # noqa: E402


def make_pdf(lines):
    buf = io.BytesIO()
    c = canvas.Canvas(buf, pagesize=A4)
    y = 800
    for ln in lines:
        c.setFont("Helvetica", 9)
        c.drawString(40, y, ln)
        y -= 14
        if y < 40:
            c.showPage(); y = 800
    c.save()
    return buf.getvalue()


def rows(pdf, **ov):
    return parse_statement("extracto.pdf", pdf, ov)["rows"]


def test_bancolombia_estilo_sin_anio_y_signo_explicito():
    pdf = make_pdf([
        "BANCOLOMBIA  ESTADO DE CUENTA DE AHORROS",
        "DESDE: 2024/10/01  HASTA: 2024/10/31",
        "FECHA DESCRIPCION SUCURSAL DCTO. VALOR SALDO",
        "SALDO ANTERIOR 1,000,000.00",
        "1/10 COMPRA EN EXITO CALLE 80 -85,000.00 915,000.00",
        "3/10 TRANSFERENCIA DE NOMINA EMPRESA SA 3,200,000.00 4,115,000.00",
        "15/10 PAGO PSE EPM -120,500.50 3,994,499.50",
        "TOTAL ABONOS 3,200,000.00",
    ])
    r = rows(pdf)
    assert [(x["date"], x["amount"]) for x in r] == [
        ("2024-10-01", -85000.0), ("2024-10-03", 3200000.0), ("2024-10-15", -120500.5)]
    assert "EXITO" in r[0]["description"]


def test_nequi_estilo_signo_por_saldo():
    pdf = make_pdf([
        "Extracto Nequi  Periodo 01/10/2024 al 31/10/2024",
        "Fecha Descripcion Valor Saldo",
        "Saldo inicial $ 100.000,00",
        "02/10/2024 Pago en comercio Rappi $ 25.000,00 $ 75.000,00",
        "05/10/2024 Recibiste de Ana Perez $ 50.000,00 $ 125.000,00",
        "07/10/2024 Movimiento raro $ 5.000,00 $ 120.000,00",
    ])
    r = rows(pdf)
    assert [x["amount"] for x in r] == [-25000.0, 50000.0, -5000.0]


def test_un_solo_monto_signo_por_palabras_y_aviso():
    pdf = make_pdf([
        "DAVIPLATA  Movimientos octubre 2024",
        "05 oct 2024 Recarga desde cuenta bancaria 100.000",
        "05 oct 2024 Retiro cajero 40.000,00",
        "06 oct 2024 Cosa sin pista 7.000,00",
    ])
    sp = parse_statement("d.pdf", pdf, {})
    assert [x["amount"] for x in sp["rows"]] == [100000.0, -40000.0, -7000.0]
    assert any("signo" in w.lower() or "revisa" in w.lower() for w in sp["warnings"])


def test_invertir_signo():
    pdf = make_pdf(["01/10/2024 COMPRA TIENDA -10,000.00", "02/10/2024 ABONO 5,000.00"])
    a = rows(pdf)
    b = rows(pdf, invert=True)
    assert [x["amount"] for x in b] == [-x["amount"] for x in a]


def test_cruce_de_anio():
    pdf = make_pdf([
        "Periodo: 2024/12/15 a 2025/01/14",
        "20/12 COMPRA A -10,000.00", "05/01 COMPRA B -20,000.00",
    ])
    assert [x["date"] for x in rows(pdf)] == ["2024-12-20", "2025-01-05"]


def test_pdf_sin_texto_o_sin_movimientos():
    with pytest.raises(StatementError):
        rows(make_pdf(["hola"]))
    with pytest.raises(StatementError):
        rows(make_pdf(["Documento sin movimientos de ningun tipo, solo texto de relleno largo para pasar"]))


def test_pdf_basura():
    with pytest.raises(StatementError) as e:
        parse_statement("x.pdf", b"%PDF-1.4 ...", {})
    assert "PDF" in str(e.value)


@pytest.mark.skipif(not shutil.which("qpdf"), reason="qpdf no instalado")
def test_pdf_con_contrasena(tmp_path):
    src, dst = tmp_path / "a.pdf", tmp_path / "b.pdf"
    src.write_bytes(make_pdf(["01/10/2024 COMPRA TIENDA -10,000.00", "02/10/2024 PAGO LUZ -5,000.00",
                              "Extracto de prueba con suficiente texto de encabezado para el lector"]))
    subprocess.run(["qpdf", "--encrypt", "1234567", "1234567", "256", "--", str(src), str(dst)], check=True)
    data = dst.read_bytes()
    with pytest.raises(StatementError) as e:
        parse_statement("b.pdf", data, {})
    assert "contraseña" in str(e.value)
    with pytest.raises(StatementError) as e:
        parse_statement("b.pdf", data, {"password": "mala"})
    assert "no es correcta" in str(e.value)
    ok = parse_statement("b.pdf", data, {"password": "1234567"})["rows"]
    assert [x["amount"] for x in ok] == [-10000.0, -5000.0]


# ---------------------------------------------------------------- formatos reales

def test_nequi_valor_con_signo_y_saldo_al_reves():
    """Nequi: más nuevo primero, el valor trae «-» solo en las salidas, y hay columna de saldo."""
    pdf = make_pdf([
        "Extracto de depósito de bajo monto de: NEQUI S.A.",
        "Estado de depósito de bajo monto para el período de: 2026/10/01 a 2026/10/31",
        "Saldo anterior $3,647.96 Saldo promedio $12,968.90",
        "Total abonos $26,500.00 Cuentas por cobrar $0.00",
        "Total cargos $8,000.00 Valor de intereses pagados $0.00",
        "Fecha del movimiento Descripción Valor Saldo",
        "30/10/2026 PAGO EN QR BRE-B: $-8,000.00 $22,147.96",
        "29/10/2026 De DIEGO PEREZ $6,500.00 $30,147.96",
        "20/10/2026 De AGUSTIN NEIRA $20,000.00 $23,647.96",
    ])
    sp = parse_statement("nequi.pdf", pdf, {})
    assert [(x["date"], x["amount"]) for x in sp["rows"]] == [
        ("2026-10-30", -8000.0), ("2026-10-29", 6500.0), ("2026-10-20", 20000.0)]
    assert any("cuadra" in w for w in sp["warnings"])


def test_daviplata_signo_al_final_y_valor_en_medio():
    """Daviplata: «02 / 10», el valor va en la segunda columna y el signo va detrás (+ o -)."""
    pdf = make_pdf([
        "DAVIPLATA  Informe del mes: Octubre / 2026",
        "Saldo anterior $28,035.25",
        "Más créditos $20,000.00",
        "Menos débitos $14,100.00",
        "Fecha (Día / Mes) Valor No. de autorización Destino Clase de movimiento (descripción)",
        "02 / 10 $9,000.00- 707840 Compra con QR",
        "02 / 10 $20,000.00+ 029230 Recibio plata de otro DaviPlata",
        "08 / 10 $5,100.00- 538996 3143558031 Paso plata a otro DaviPlata",
    ])
    sp = parse_statement("daviplata.pdf", pdf, {})
    assert [(x["date"], x["amount"]) for x in sp["rows"]] == [
        ("2026-10-02", -9000.0), ("2026-10-02", 20000.0), ("2026-10-08", -5100.0)]
    # el número de autorización y el destino no ensucian la descripción
    assert sp["rows"][2]["description"] == "Paso plata a otro DaviPlata"
    assert any("cuadra" in w for w in sp["warnings"])


def test_aviso_si_no_cuadra_con_el_resumen():
    pdf = make_pdf([
        "Extracto octubre 2026", "Total abonos $999,999.00", "Total cargos $1,000.00",
        "01/10/2026 COMPRA UNO $-1,000.00 $5,000.00",
    ])
    assert any("Ojo" in w for w in parse_statement("x.pdf", pdf, {})["warnings"])


def test_pdf_de_imagen_sin_ocr_disponible(monkeypatch):
    """Si falta tesseract, el mensaje dice qué hacer en vez de fallar en seco."""
    import app.pdfstatement as P
    monkeypatch.setattr(P, "_ocr_page", lambda page: (_ for _ in ()).throw(
        StatementError("Este PDF es una imagen y falta el programa de OCR (tesseract) en el servidor.")))
    buf = io.BytesIO()
    c = canvas.Canvas(buf, pagesize=A4)
    c.drawInlineImage(_blank_png(), 40, 600, 200, 100)
    c.save()
    with pytest.raises(StatementError) as e:
        parse_statement("img.pdf", buf.getvalue(), {})
    assert "OCR" in str(e.value) or "imagen" in str(e.value)


def _blank_png():
    from PIL import Image
    return Image.new("RGB", (64, 32), "white")
