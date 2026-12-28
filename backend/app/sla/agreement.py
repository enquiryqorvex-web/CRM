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
from app.invoices.pdf import BRAND, BRAND_DARK, BRAND_SOFT, CHARCOAL, DARK, INK, LINE, MUTED, WHITE, ZEBRA, _d, _t, qorvex_logo_png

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
    contact_phone = ""
    contact_addr = ""
    contact_email = ""

    def footer(self):
        self.set_y(-21)
        self.set_draw_color(*LINE)
        self.set_line_width(0.25)
        self.line(16, self.get_y(), self.w - 16, self.get_y())
        self.set_y(-19)
        w = (self.w - 32) / 3
        self.set_font("helvetica", "", 7)
        self.set_text_color(*CHARCOAL)
        self.set_x(16)
        self.cell(w, 4.5, _t(self.contact_phone or " "), align="L")
        self.cell(w, 4.5, _t(self.contact_addr or " "), align="C")
        self.cell(w, 4.5, _t(self.contact_email or " "), align="R")

        self.set_fill_color(*BRAND)
        self.rect(0, self.h - 9.5, self.w, 1.2, "F")
        self.set_fill_color(*INK)
        self.rect(0, self.h - 8.3, self.w, 8.3, "F")
        self.set_y(-6.8)
        self.set_font("helvetica", "", 6.8)
        self.set_text_color(190, 195, 192)
        self.cell(0, 4, _t(f"{self.footer_text}   |   Page {self.page_no()}/{{nb}}"), align="C")


def build_pdf(a, seller: dict, org_name: str, provider_signature: bytes | None = None, provider_name: str | None = None) -> bytes:
    ctx = context(a, org_name, seller)
    company = ctx["company.name"]
    pdf = _Doc(format="A4")
    pdf.footer_text = f"Agreement {a.number}" + (" - signed electronically" if a.signed_at else "")
    pdf.contact_phone = seller.get("phone") or ""
    addr_parts = [seller.get("address"), ", ".join(x for x in (seller.get("state"), seller.get("pincode")) if x)]
    pdf.contact_addr = " · ".join(x for x in addr_parts if x)[:55]
    pdf.contact_email = seller.get("email") or (f"GSTIN: {seller['gstin']}" if seller.get("gstin") else "")
    pdf.alias_nb_pages()
    pdf.set_auto_page_break(True, margin=24)
    pdf.set_margins(16, 14, 16)
    pdf.add_page()
    W = pdf.w - 32

    # ---- Full-bleed dark-jade Hero Header
    pdf.set_fill_color(*INK)
    pdf.rect(0, 0, pdf.w, 34, "F")
    pdf.set_fill_color(*BRAND_DARK)
    pdf.polygon([(pdf.w - 74, 0), (pdf.w, 0), (pdf.w, 34), (pdf.w - 92, 34)], style="F")
    pdf.set_fill_color(*BRAND)
    pdf.rect(0, 32.4, pdf.w, 1.6, "F")

    pdf.image(io.BytesIO(qorvex_logo_png()), x=16, y=7.5, w=17, h=17)

    pdf.set_xy(37, 8.5)
    pdf.set_font("helvetica", "B", 15)
    pdf.set_text_color(*WHITE)
    pdf.cell(W * 0.50, 7, _t(company[:34]), new_x="LMARGIN", new_y="NEXT")
    pdf.set_x(37)
    pdf.set_font("helvetica", "", 7.8)
    pdf.set_text_color(175, 225, 208)
    pdf.cell(W * 0.50, 5, _t((a.title or "SERVICE LEVEL AGREEMENT")[:45]))

    pdf.set_xy(16 + W * 0.54, 7.5)
    pdf.set_font("helvetica", "B", 19)
    pdf.set_text_color(*WHITE)
    pdf.cell(W * 0.46, 8, "AGREEMENT", align="R", new_x="LMARGIN", new_y="NEXT")
    pdf.set_x(16 + W * 0.54)
    pdf.set_font("helvetica", "B", 9.5)
    pdf.set_text_color(*BRAND_SOFT)
    pdf.cell(W * 0.46, 6, _t(f"# {a.number}"), align="R")

    # ---- Two-Card Parties & Contract Block
    y_cards = 40
    card_w = (W - 5) / 2
    card_h = 30

    pdf.set_fill_color(*ZEBRA)
    pdf.rect(16, y_cards, card_w, card_h, "F")
    pdf.set_fill_color(*BRAND)
    pdf.rect(16, y_cards, 1.5, card_h, "F")
    pdf.set_xy(20.5, y_cards + 3.5)
    pdf.set_font("helvetica", "B", 7.2)
    pdf.set_text_color(*BRAND_DARK)
    pdf.cell(card_w - 7, 4, "PREPARED FOR", new_x="LMARGIN", new_y="NEXT")
    pdf.set_x(20.5)
    pdf.set_font("helvetica", "B", 11)
    pdf.set_text_color(*INK)
    pdf.multi_cell(card_w - 7, 5, _t(a.client_name), new_x="LMARGIN", new_y="NEXT")
    pdf.set_font("helvetica", "", 8)
    pdf.set_text_color(*CHARCOAL)
    if a.client_address:
        pdf.set_x(20.5)
        pdf.multi_cell(card_w - 7, 4, _t(a.client_address), new_x="LMARGIN", new_y="NEXT")
    if a.client_gstin:
        pdf.set_x(20.5)
        pdf.set_font("helvetica", "B", 7.8)
        pdf.set_text_color(*BRAND_DARK)
        pdf.cell(card_w - 7, 4.3, _t(f"GSTIN: {a.client_gstin}"), new_x="LMARGIN", new_y="NEXT")

    rx = 16 + card_w + 5
    pdf.set_fill_color(*BRAND_SOFT)
    pdf.rect(rx, y_cards, card_w, card_h, "F")
    pdf.set_fill_color(*DARK)
    pdf.rect(rx, y_cards, 1.5, card_h, "F")
    pdf.set_xy(rx + 4.5, y_cards + 3.5)
    pdf.set_font("helvetica", "B", 7.2)
    pdf.set_text_color(*BRAND_DARK)
    pdf.cell(card_w - 7, 4, "CONTRACT DETAILS", new_x="LMARGIN", new_y="NEXT")
    for k, v in [
        ("Effective", _d(a.effective_date)),
        ("Valid Until", _d(a.expiry_date) if a.expiry_date else "Open-ended"),
        ("Status", "Signed" if a.signed_at else "Pending Signature"),
    ]:
        pdf.set_x(rx + 4.5)
        pdf.set_font("helvetica", "", 7.8)
        pdf.set_text_color(*MUTED)
        pdf.cell(22, 4.5, _t(k))
        pdf.set_font("helvetica", "B", 8)
        pdf.set_text_color(*INK)
        pdf.cell(card_w - 28, 4.5, _t(v), align="R", new_x="LMARGIN", new_y="NEXT")

    pdf.set_y(y_cards + card_h + 6)

    # ---- Dark-ink table header + zebra deliverables
    def draw_table_header():
        pdf.set_fill_color(*INK)
        pdf.set_text_color(*WHITE)
        pdf.set_font("helvetica", "B", 7.8)
        pdf.cell(W * 0.08, 8, "#", align="C", fill=True)
        pdf.cell(W * 0.67, 8, "SERVICE / DELIVERABLE", fill=True)
        pdf.cell(W * 0.25, 8, "AMOUNT" + (" (INCL. GST)" if a.gst_mode == "inclusive" else ""), align="R", fill=True, new_x="LMARGIN", new_y="NEXT")

    draw_table_header()
    pdf.set_font("helvetica", "", 8.8)
    for i, s in enumerate(a.services or [], 1):
        lines = pdf.multi_cell(W * 0.67, 4.6, _t(s.get("description")), dry_run=True, output="LINES")
        h = max(8, 4.6 * len(lines) + 3)
        if pdf.get_y() + h > pdf.page_break_trigger:
            pdf.add_page()
            draw_table_header()
        y0 = pdf.get_y()
        if i % 2 == 0:
            pdf.set_fill_color(*ZEBRA)
            pdf.rect(16, y0, W, h, "F")
        pdf.set_text_color(*INK)
        pdf.set_xy(16, y0 + 1.5)
        pdf.cell(W * 0.08, 4.6, f"{i:02d}", align="C")
        pdf.set_xy(16 + W * 0.08, y0 + 1.5)
        pdf.multi_cell(W * 0.67, 4.6, _t(s.get("description")))
        pdf.set_xy(16 + W * 0.75, y0 + 1.5)
        pdf.cell(W * 0.25, 4.6, "Rs. " + inr(s.get("amount") or 0), align="R")
        pdf.set_y(y0 + h)

    # ---- Advance callout (left) + Total bar (right)
    pdf.ln(4)
    y_sum = pdf.get_y()
    if money(a.advance_amount) > 0:
        pdf.set_xy(16, y_sum)
        pdf.set_font("helvetica", "B", 7.8)
        pdf.set_text_color(*MUTED)
        pdf.cell(W * 0.45, 4, "ADVANCE ON SIGNING", new_x="LMARGIN", new_y="NEXT")
        pdf.set_font("helvetica", "B", 15)
        pdf.set_text_color(*INK)
        pdf.cell(W * 0.45, 7, _t(f"Rs. {inr(a.advance_amount)}"), new_x="LMARGIN", new_y="NEXT")
        pdf.set_draw_color(*BRAND)
        pdf.set_line_width(0.7)
        pdf.line(16, pdf.get_y() + 0.5, 16 + 42, pdf.get_y() + 0.5)
    left_sum_end = pdf.get_y()

    rows = []
    if a.gst_mode != "none" and money(a.tax) > 0:
        rows += [("Value before GST", a.subtotal), (f"GST @ {Decimal(a.gst_rate).normalize():f}%", a.tax)]
    if money(a.advance_amount) > 0:
        rows.append(("Balance after advance", money(a.total) - money(a.advance_amount)))
    pdf.set_y(y_sum)
    for k, v in rows:
        pdf.set_x(16 + W * 0.52)
        pdf.set_font("helvetica", "", 8.5)
        pdf.set_text_color(*MUTED)
        pdf.cell(W * 0.26, 5.5, _t(k))
        pdf.set_text_color(*INK)
        pdf.cell(W * 0.22, 5.5, "Rs. " + inr(v), align="R", new_x="LMARGIN", new_y="NEXT")
        pdf.set_draw_color(*LINE)
        pdf.set_line_width(0.15)
        pdf.line(16 + W * 0.52, pdf.get_y(), 16 + W, pdf.get_y())
    pdf.ln(1.5)
    pdf.set_x(16 + W * 0.52)
    pdf.set_fill_color(*INK)
    pdf.set_text_color(*WHITE)
    pdf.set_font("helvetica", "B", 9.5)
    pdf.cell(W * 0.24, 8, "  TOTAL VALUE", fill=True)
    pdf.cell(W * 0.24, 8, _t(f"Rs. {inr(a.total)}  "), align="R", fill=True, new_x="LMARGIN", new_y="NEXT")
    pdf.set_y(max(left_sum_end, pdf.get_y()) + 6)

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
