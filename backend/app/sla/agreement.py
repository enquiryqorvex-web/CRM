"""Agreements: money maths, the editable agreement text ({{tags}}), signature clean-up and the PDF.

The agreement text is kept on each agreement, so editing the company template later never changes
an agreement that's already out for signature or signed.
"""

from __future__ import annotations

import io
import re
from dataclasses import dataclass
from datetime import date, datetime
from decimal import Decimal

from fpdf import FPDF
from PIL import Image, UnidentifiedImageError

from app.invoices.calc import inr, money
from app.invoices.pdf import BRAND, INK, LINE, MUTED, _d, _t

ZERO = Decimal(0)

DEFAULT_BODY = """# 1. Scope of services
{{company.name}} will provide {{client.name}} the services listed in this agreement, as described above.

# 2. Term
This agreement starts on {{agreement.effective_date}} and stays in force until {{agreement.expiry_date}}, unless either party ends it earlier as set out below.

# 3. Fees and payment
The total fee is {{agreement.total}}. An advance of {{agreement.advance}} is payable on signing; the balance of {{agreement.balance}} is payable as invoiced. Invoices are due within 15 days.

# 4. Service levels
We will respond to support requests within one working day and keep you informed until each request is closed.

# 5. Confidentiality
Each party will keep the other's business information confidential and use it only for this agreement.

# 6. Termination
Either party may end this agreement with 30 days' written notice. Fees for work already done remain payable.

# 7. Governing law
This agreement is governed by the laws of India. Courts at {{company.city}} have jurisdiction."""

TAGS = [
    ("client.name", "Client name"),
    ("client.address", "Client address"),
    ("client.gstin", "Client GSTIN"),
    ("company.name", "Your company"),
    ("company.city", "Your city"),
    ("agreement.number", "Agreement number"),
    ("agreement.total", "Total value"),
    ("agreement.advance", "Advance"),
    ("agreement.balance", "Balance"),
    ("agreement.effective_date", "Start date"),
    ("agreement.expiry_date", "End date"),
    ("today", "Today's date"),
]
_TAG = re.compile(r"\{\{\s*([a-z_]+(?:\.[a-z_]+)?)\s*\}\}")


# ---------------------------------------------------------------- money
@dataclass
class Amounts:
    subtotal: Decimal
    tax: Decimal
    total: Decimal
    advance: Decimal
    balance: Decimal


def compute(amounts: list, gst_mode: str, gst_rate, advance_type: str, advance_value) -> Amounts:
    """exclusive: prices + GST. inclusive: prices already include GST. none: no GST."""
    base = money(sum((money(a) for a in amounts), ZERO))
    rate = Decimal(str(gst_rate or 0))
    if gst_mode == "none" or rate == 0:
        subtotal, tax = base, ZERO
    elif gst_mode == "inclusive":
        subtotal = money(base * 100 / (100 + rate))
        tax = base - subtotal
    else:
        subtotal, tax = base, money(base * rate / 100)
    total = subtotal + tax
    v = money(advance_value or 0)
    adv = money(total * v / 100) if advance_type == "percent" else v
    adv = max(ZERO, min(adv, total))
    return Amounts(subtotal, tax, total, adv, total - adv)


# ---------------------------------------------------------------- text
def context(a, org_name: str, seller: dict) -> dict:
    city = ""
    if seller.get("address"):
        parts = [p.strip() for p in seller["address"].split(",") if p.strip()]
        city = parts[-1] if parts else ""
    return {
        "client.name": a.client_name or "",
        "client.address": a.client_address or "",
        "client.gstin": a.client_gstin or "",
        "company.name": seller.get("legal_name") or org_name,
        "company.city": city or seller.get("state") or "",
        "agreement.number": a.number,
        "agreement.total": f"Rs. {inr(a.total)}",
        "agreement.advance": f"Rs. {inr(a.advance_amount)}",
        "agreement.balance": f"Rs. {inr(money(a.total) - money(a.advance_amount))}",
        "agreement.effective_date": _d(a.effective_date),
        "agreement.expiry_date": _d(a.expiry_date) if a.expiry_date else "the work is complete",
        "today": _d(date.today()),
    }


def render(text: str, ctx: dict) -> str:
    return _TAG.sub(lambda m: str(ctx.get(m.group(1), "")), text or "")


def blocks(text: str) -> list[tuple[str, str]]:
    """[("h", heading) | ("p", paragraph)] from the agreement text. '# ' starts a heading; blank line = new paragraph."""
    out: list[tuple[str, str]] = []
    para: list[str] = []

    def flush():
        if para:
            out.append(("p", " ".join(para).strip()))
            para.clear()

    for line in (text or "").splitlines():
        s = line.strip()
        if not s:
            flush()
        elif s.startswith("#"):
            flush()
            out.append(("h", s.lstrip("#").strip()))
        elif s.startswith(("- ", "* ")):
            flush()
            out.append(("li", s[2:].strip()))
        else:
            para.append(s)
    flush()
    return out


# ---------------------------------------------------------------- signature
class BadSignature(ValueError):
    pass


def clean_signature(data_url: str) -> bytes:
    """A drawn/uploaded signature as a data URL -> small, re-encoded PNG (drops anything else hidden in the file)."""
    import base64

    m = re.match(r"^data:image/(png|jpeg|jpg|webp);base64,([A-Za-z0-9+/=\s]+)$", data_url or "")
    if not m:
        raise BadSignature("Draw or upload your signature")
    raw = base64.b64decode(m.group(2), validate=False)
    if len(raw) > 2_000_000:
        raise BadSignature("Signature image is too large (max 2 MB)")
    try:
        img = Image.open(io.BytesIO(raw))
        img.load()
    except (UnidentifiedImageError, OSError) as e:
        raise BadSignature("That signature image couldn't be read") from e
    if img.width * img.height > 25_000_000:
        raise BadSignature("Signature image is too large")
    rgba = img.convert("RGBA")
    flat = Image.new("RGB", rgba.size, (255, 255, 255))
    flat.paste(rgba, mask=rgba.getchannel("A"))  # transparent pen strokes -> ink on white
    ink = flat.convert("L").point(lambda p: 255 if p < 235 else 0)  # where there's ink
    bbox = ink.getbbox()
    if not bbox:
        raise BadSignature("The signature is empty")
    flat = flat.crop(bbox)
    if flat.width < 20 and flat.height < 20:
        raise BadSignature("The signature is too small")
    flat.thumbnail((600, 200))
    out = io.BytesIO()
    flat.save(out, "PNG", optimize=True)
    return out.getvalue()


# ---------------------------------------------------------------- PDF
class _Doc(FPDF):
    footer_text = ""

    def footer(self):
        self.set_y(-12)
        self.set_font("helvetica", "", 7)
        self.set_text_color(*MUTED)
        self.cell(0, 5, _t(f"{self.footer_text}   Page {self.page_no()}/{{nb}}"), align="C")


def build_pdf(a, seller: dict, org_name: str, provider_signature: bytes | None = None, provider_name: str | None = None) -> bytes:
    ctx = context(a, org_name, seller)
    pdf = _Doc(format="A4")
    pdf.footer_text = f"Agreement {a.number}" + (" - signed electronically" if a.signed_at else "")
    pdf.alias_nb_pages()
    pdf.set_auto_page_break(True, margin=18)
    pdf.set_margins(16, 14, 16)
    pdf.add_page()
    W = pdf.w - 32
    company = ctx["company.name"]

    # header
    pdf.set_text_color(*INK)
    pdf.set_font("helvetica", "B", 14)
    pdf.cell(W * 0.6, 7, _t(company))
    pdf.set_font("helvetica", "", 8.5)
    pdf.set_text_color(*MUTED)
    pdf.cell(W * 0.4, 7, _t(f"No. {a.number}"), align="R", new_x="LMARGIN", new_y="NEXT")
    for ln in (seller.get("address"), f"GSTIN: {seller['gstin']}" if seller.get("gstin") else None):
        if ln:
            pdf.multi_cell(W * 0.6, 4.2, _t(ln), new_x="LMARGIN", new_y="NEXT")
    pdf.ln(2)
    pdf.set_draw_color(*BRAND)
    pdf.set_line_width(0.6)
    pdf.line(16, pdf.get_y(), 16 + W, pdf.get_y())
    pdf.ln(6)
    pdf.set_text_color(*INK)
    pdf.set_font("helvetica", "B", 16)
    pdf.multi_cell(W, 8, _t(a.title or "Service Level Agreement"), align="C", new_x="LMARGIN", new_y="NEXT")
    pdf.set_font("helvetica", "", 9)
    pdf.set_text_color(*MUTED)
    period = f"Effective {_d(a.effective_date)}" + (f" until {_d(a.expiry_date)}" if a.expiry_date else "")
    pdf.cell(W, 5, _t(period), align="C", new_x="LMARGIN", new_y="NEXT")
    pdf.ln(5)

    # parties
    pdf.set_text_color(*INK)
    pdf.set_font("helvetica", "", 9.5)
    client = a.client_name + (f", {a.client_address}" if a.client_address else "") + (f" (GSTIN {a.client_gstin})" if a.client_gstin else "")
    pdf.multi_cell(W, 5, _t(f"This agreement is between {company} (\"the Provider\") and {client} (\"the Client\")."), new_x="LMARGIN", new_y="NEXT")
    pdf.ln(4)

    # services
    pdf.set_fill_color(245, 245, 244)
    pdf.set_font("helvetica", "B", 8.5)
    pdf.set_text_color(*MUTED)
    pdf.cell(W * 0.08, 7, "#", align="C", fill=True)
    pdf.cell(W * 0.67, 7, "Service / deliverable", fill=True)
    pdf.cell(W * 0.25, 7, "Amount" + (" (incl. GST)" if a.gst_mode == "inclusive" else ""), align="R", fill=True, new_x="LMARGIN", new_y="NEXT")
    pdf.set_text_color(*INK)
    pdf.set_draw_color(*LINE)
    pdf.set_line_width(0.2)
    pdf.set_font("helvetica", "", 9)
    for i, s in enumerate(a.services or [], 1):
        lines = pdf.multi_cell(W * 0.67, 4.6, _t(s.get("description")), dry_run=True, output="LINES")
        h = max(7, 4.6 * len(lines) + 2.4)
        if pdf.get_y() + h > pdf.page_break_trigger:
            pdf.add_page()
        y0 = pdf.get_y()
        pdf.set_xy(16, y0 + 1.2)
        pdf.cell(W * 0.08, 4.6, str(i), align="C")
        pdf.set_xy(16 + W * 0.08, y0 + 1.2)
        pdf.multi_cell(W * 0.67, 4.6, _t(s.get("description")))
        pdf.set_xy(16 + W * 0.75, y0 + 1.2)
        pdf.cell(W * 0.25, 4.6, "Rs. " + inr(s.get("amount") or 0), align="R")
        pdf.set_y(y0 + h)
        pdf.line(16, pdf.get_y(), 16 + W, pdf.get_y())
    pdf.ln(2)
    rows = []
    if a.gst_mode != "none" and money(a.tax) > 0:
        rows += [("Value before GST", a.subtotal), (f"GST @ {Decimal(a.gst_rate).normalize():f}%", a.tax)]
    rows.append(("Total contract value", a.total))
    if money(a.advance_amount) > 0:
        rows += [("Advance on signing", a.advance_amount), ("Balance", money(a.total) - money(a.advance_amount))]
    for k, v in rows:
        bold = k == "Total contract value"
        pdf.set_x(16 + W * 0.5)
        pdf.set_font("helvetica", "B" if bold else "", 9.5 if bold else 9)
        pdf.set_text_color(*(INK if bold else MUTED))
        pdf.cell(W * 0.28, 5.5, _t(k))
        pdf.set_text_color(*INK)
        pdf.cell(W * 0.22, 5.5, "Rs. " + inr(v), align="R", new_x="LMARGIN", new_y="NEXT")
    pdf.ln(5)

    # terms
    for kind, text in blocks(render(a.body, ctx)):
        if kind == "h":
            if pdf.get_y() > pdf.page_break_trigger - 20:
                pdf.add_page()
            pdf.ln(1.5)
            pdf.set_font("helvetica", "B", 10)
            pdf.set_text_color(*INK)
            pdf.multi_cell(W, 5.5, _t(text), new_x="LMARGIN", new_y="NEXT")
        elif kind == "li":
            pdf.set_font("helvetica", "", 9)
            pdf.set_text_color(55, 52, 50)
            pdf.set_x(20)
            pdf.multi_cell(W - 4, 4.8, _t("- " + text), new_x="LMARGIN", new_y="NEXT")
        else:
            pdf.set_font("helvetica", "", 9)
            pdf.set_text_color(55, 52, 50)
            pdf.multi_cell(W, 4.8, _t(text), new_x="LMARGIN", new_y="NEXT")
            pdf.ln(1.5)

    # signatures
    if pdf.get_y() > pdf.page_break_trigger - 50:
        pdf.add_page()
    pdf.ln(8)
    top = pdf.get_y()
    col = W / 2 - 6
    signer = a.signer or {}

    def block(x: float, label: str, png: bytes | None, lines: list[str]):
        pdf.set_xy(x, top)
        pdf.set_font("helvetica", "B", 8)
        pdf.set_text_color(*MUTED)
        pdf.cell(col, 5, _t(label), new_x="LEFT", new_y="NEXT")
        if png:
            pdf.image(io.BytesIO(png), x=x, y=top + 6, h=18, keep_aspect_ratio=True, w=col * 0.8)
        pdf.set_draw_color(*INK)
        pdf.set_line_width(0.3)
        pdf.line(x, top + 26, x + col, top + 26)
        pdf.set_xy(x, top + 27.5)
        pdf.set_text_color(*INK)
        for i, ln in enumerate(l for l in lines if l):
            pdf.set_font("helvetica", "B" if i == 0 else "", 8.5 if i == 0 else 7.5)
            pdf.set_x(x)
            pdf.multi_cell(col, 4, _t(ln), new_x="LEFT", new_y="NEXT")

    block(16, f"FOR {company.upper()}", provider_signature, [provider_name or "Authorised signatory"])
    if a.signed_at:
        when = a.signed_at.strftime("%d %b %Y, %H:%M UTC") if isinstance(a.signed_at, datetime) else str(a.signed_at)
        client_lines = [signer.get("name"), signer.get("designation"), signer.get("company") or a.client_name,
                        f"Signed {when}", f"IP {signer.get('ip')}" if signer.get("ip") else None]
    else:
        client_lines = ["Name, designation", a.client_name, "Date"]
    block(16 + W / 2 + 6, "FOR THE CLIENT", a.signature_png if a.signed_at else None, client_lines)
    return bytes(pdf.output())
