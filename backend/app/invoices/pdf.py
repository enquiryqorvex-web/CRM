"""Invoice PDF (A4) with fpdf2. Modern Qorvex executive template with dark-jade hero banner, info cards, and mint callouts."""

from __future__ import annotations

from decimal import Decimal
from functools import lru_cache
import io
import re

from fpdf import FPDF
from PIL import Image, ImageDraw

from app.invoices.calc import amount_in_words, inr, money, net_payable

INK = (15, 16, 18)         # #0f1012
DARK = (22, 23, 26)        # #16171a
CHARCOAL = (58, 60, 64)    # #3a3c40
MUTED = (110, 114, 118)
LINE = (222, 226, 223)
ZEBRA = (244, 245, 243)    # #f4f5f3 paper
BRAND = (0, 180, 132)      # #00b484 Qorvex jade
BRAND_DARK = (5, 98, 75)   # #05624b
BRAND_SOFT = (234, 250, 244)  # #eafaf4
WHITE = (255, 255, 255)
_SUBS = {"₹": "Rs.", "–": "-", "—": "-", "‘": "'", "’": "'", "“": '"', "”": '"', "…": "...", "•": "-", "\u00a0": " "}


def _t(s) -> str:
    s = "" if s is None else str(s)
    for a, b in _SUBS.items():
        s = s.replace(a, b)
    return s.encode("latin-1", "replace").decode("latin-1")


def _d(d) -> str:
    return d.strftime("%d %b %Y") if d else "-"


def _initials(name: str) -> str:
    parts = [p for p in (name or "Q").replace("&", " ").split() if p]
    if len(parts) >= 2:
        return (parts[0][0] + parts[1][0]).upper()
    return (parts[0][:2] if parts else "Q").upper()


# Exact vector paths from frontend/src/components/Logo.tsx (viewBox: 64.8 48.4 70.5 70.5)
_LOGO_INK = "M113.1 98.3L112.5 98.3L112.1 97.7L112.0 96.6L112.2 95.6L113.0 94.4L115.6 91.6L117.6 88.6L118.8 85.8L119.5 82.4L119.7 79.4L119.4 76.9L118.7 73.8L117.8 71.4L116.7 69.4L115.6 67.7L113.8 65.5L111.5 63.4L108.3 61.2L103.9 59.2L99.7 58.3L97.1 58.1L94.3 58.1L89.8 58.8L88.8 58.7L87.9 58.4L87.0 57.7L86.3 56.8L85.9 56.0L85.8 55.0L85.9 54.0L86.2 53.2L86.9 52.4L87.7 51.8L90.0 51.0L96.4 50.5L102.8 51.1L107.0 52.3L111.5 54.3L114.7 56.3L117.3 58.3L120.9 62.1L123.7 66.3L124.5 68.3L123.1 70.7L122.6 72.5L122.6 73.7L123.1 78.4L123.1 80.9L122.8 84.6L121.8 88.0L120.6 90.5L118.6 93.6L115.7 96.6L113.1 98.3ZM71.5 97.9L69.9 97.7L68.4 96.6L67.9 95.6L67.1 92.9L66.8 88.6L66.8 85.5L67.1 82.0L68.1 77.8L70.1 72.8L72.4 69.1L75.4 65.4L77.7 63.3L80.4 61.2L82.3 60.0L84.3 59.2L85.0 59.3L87.2 60.7L88.5 61.0L90.0 61.1L94.0 60.5L96.9 60.5L98.9 60.6L101.9 61.1L105.0 62.2L108.6 64.1L111.6 66.6L114.1 69.6L114.6 70.6L114.3 71.3L113.4 71.6L112.1 71.5L110.7 70.7L108.0 68.2L105.2 66.3L102.7 65.1L98.5 64.1L95.7 64.0L92.4 64.3L89.1 65.3L85.0 67.3L82.2 69.4L79.9 71.7L78.1 74.3L76.2 77.9L75.1 81.0L74.3 86.0L74.3 88.9L74.9 93.2L74.8 95.2L74.4 96.1L73.5 97.1L72.5 97.7L71.5 97.9ZM106.9 116.9L101.2 116.9L98.3 116.6L94.9 115.8L92.1 114.9L87.4 112.7L83.4 109.8L80.7 107.3L78.1 104.2L75.6 100.0L75.5 98.9L76.8 96.7L77.2 95.0L76.7 86.4L77.1 82.6L78.1 79.3L79.3 76.7L81.4 73.7L83.8 71.1L86.4 69.2L87.2 69.2L87.7 69.6L87.9 70.6L87.7 71.7L86.7 73.3L83.8 76.4L82.3 78.7L81.1 81.5L80.4 84.9L80.2 87.5L80.3 89.8L81.1 93.5L81.7 95.4L81.0 97.5L80.7 99.1L81.2 102.0L82.6 104.2L84.1 105.7L84.8 106.1L85.7 106.0L87.2 105.0L88.8 104.9L90.0 105.2L92.4 106.7L94.8 107.7L98.8 108.8L103.3 109.4L110.8 108.7L112.2 109.0L113.5 110.6L114.0 111.6L114.1 113.0L113.6 114.5L112.7 115.4L111.9 115.8L109.4 116.6L106.9 116.9Z"
_LOGO_JADE = "M113.7 108.9L113.0 109.0L112.3 108.8L109.8 107.0L108.2 106.4L106.9 106.4L103.7 106.7L101.0 106.6L96.7 105.8L93.5 104.7L92.7 104.8L90.8 105.3L87.2 104.4L85.3 103.4L84.3 102.4L83.2 100.1L83.2 98.7L84.1 97.0L84.9 96.3L86.1 96.1L88.4 96.3L89.5 96.9L92.3 99.6L95.1 101.3L100.0 103.1L102.7 103.5L106.3 103.3L108.9 102.5L110.9 102.1L115.4 99.9L119.2 96.6L120.9 94.4L123.1 90.4L125.1 85.4L125.4 84.1L125.5 82.4L125.5 77.1L125.2 73.4L125.6 71.7L126.3 70.7L127.3 70.1L128.7 69.9L129.9 70.1L131.3 71.1L132.2 72.7L133.3 79.4L133.2 81.8L132.0 88.8L131.4 90.8L130.4 92.7L129.6 94.9L128.4 96.5L127.4 98.5L123.5 103.1L120.1 105.7L117.8 107.2L113.7 108.9Z"


@lru_cache(maxsize=1)
def qorvex_logo_png() -> bytes:
    """Render the official Qorvex circular logo at 4x supersampling as a transparent PNG."""
    size = 256
    scale = size / 70.5
    ox, oy = 64.8, 48.4
    img = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    draw = ImageDraw.Draw(img)

    def draw_path(d: str, fill: tuple[int, int, int, int]):
        for sub in d.split("Z"):
            sub = sub.strip()
            if not sub:
                continue
            pts = [(float(x) - ox, float(y) - oy) for x, y in re.findall(r"([0-9.]+)\s+([0-9.]+)", sub)]
            if len(pts) >= 3:
                draw.polygon([(x * scale, y * scale) for x, y in pts], fill=fill)

    draw_path(_LOGO_INK, (255, 255, 255, 255))
    draw_path(_LOGO_JADE, (0, 180, 132, 255))
    img = img.resize((128, 128), Image.Resampling.LANCZOS)
    buf = io.BytesIO()
    img.save(buf, "PNG", optimize=True)
    return buf.getvalue()


class _Doc(FPDF):
    contact_phone = ""
    contact_addr = ""
    contact_email = ""

    def footer(self):
        self.set_y(-21)
        self.set_draw_color(*LINE)
        self.set_line_width(0.25)
        self.line(14, self.get_y(), self.w - 14, self.get_y())
        self.set_y(-18.5)
        w = (self.w - 28) / 3
        self.set_font("helvetica", "", 7)
        self.set_text_color(*CHARCOAL)
        self.set_x(14)
        self.cell(w, 4.5, _t(self.contact_phone or " "), align="L")
        self.cell(w, 4.5, _t(self.contact_addr or " "), align="C")
        self.cell(w, 4.5, _t(self.contact_email or " "), align="R")

        self.set_fill_color(*BRAND)
        self.rect(0, self.h - 9.5, self.w, 1.3, "F")
        self.set_fill_color(*INK)
        self.rect(0, self.h - 8.2, self.w, 8.2, "F")
        self.set_y(-6.6)
        self.set_font("helvetica", "", 6.8)
        self.set_text_color(190, 195, 192)
        self.cell(0, 4, _t(f"Generated by Qorvex   |   Page {self.page_no()}/{{nb}}"), align="C")


def build_pdf(inv, seller: dict, org_name: str) -> bytes:
    company = seller.get("legal_name") or org_name
    pdf = _Doc(format="A4")
    pdf.contact_phone = seller.get("phone") or ""
    addr_parts = [seller.get("address"), ", ".join(x for x in (seller.get("state"), seller.get("pincode")) if x)]
    pdf.contact_addr = " · ".join(x for x in addr_parts if x)[:55]
    pdf.contact_email = seller.get("email") or (f"GSTIN: {seller['gstin']}" if seller.get("gstin") else "")
    pdf.alias_nb_pages()
    pdf.set_auto_page_break(True, margin=24)
    pdf.set_margins(14, 14, 14)
    pdf.add_page()
    W = pdf.w - 28

    # ---- Full-bleed dark-jade Hero Header
    pdf.set_fill_color(*INK)
    pdf.rect(0, 0, pdf.w, 34, "F")
    # Diagonal jade accent polygon on right
    pdf.set_fill_color(*BRAND_DARK)
    pdf.polygon([(pdf.w - 74, 0), (pdf.w, 0), (pdf.w, 34), (pdf.w - 92, 34)], style="F")
    # Bottom jade accent bar
    pdf.set_fill_color(*BRAND)
    pdf.rect(0, 32.4, pdf.w, 1.6, "F")

    # Official Qorvex circular logo
    pdf.image(io.BytesIO(qorvex_logo_png()), x=14, y=7.5, w=17, h=17)

    # Company name + tax IDs
    pdf.set_xy(35, 8.5)
    pdf.set_font("helvetica", "B", 15)
    pdf.set_text_color(*WHITE)
    pdf.cell(W * 0.52, 7, _t(company[:34]), new_x="LMARGIN", new_y="NEXT")
    pdf.set_x(35)
    pdf.set_font("helvetica", "", 7.8)
    pdf.set_text_color(175, 225, 208)
    tax_line = "  |  ".join(x for x in (
        f"GSTIN: {seller['gstin']}" if seller.get("gstin") else None,
        f"PAN: {seller['pan']}" if seller.get("pan") else None,
        seller.get("state"),
    ) if x)
    pdf.cell(W * 0.52, 5, _t(tax_line or "Billing & Tax Document"))

    # Right hero title + doc number badge
    pdf.set_xy(14 + W * 0.56, 7.5)
    pdf.set_font("helvetica", "B", 19)
    pdf.set_text_color(*WHITE)
    pdf.cell(W * 0.44, 8, "PROFORMA" if inv.type == "proforma" else "TAX INVOICE", align="R", new_x="LMARGIN", new_y="NEXT")
    pdf.set_x(14 + W * 0.56)
    pdf.set_font("helvetica", "B", 9.5)
    pdf.set_text_color(*BRAND_SOFT)
    pdf.cell(W * 0.44, 6, _t(f"# {inv.number}"), align="R")

    # ---- Two-Card Info Grid (Bill To Card + Details/Bank Card)
    y_cards = 40
    card_w = (W - 5) / 2
    bank = seller.get("bank") or {}
    has_bank = any(bank.get(k) for k in ("account_name", "account_no", "ifsc", "bank_name", "upi"))

    # Measure card height dynamically
    left_lines = 4 + (1 if inv.client_address else 0) + (1 if inv.client_gstin else 0) + (1 if (inv.client_phone or inv.client_email) else 0)
    right_lines = 4 + (3 if has_bank else 0)
    card_h = max(32, max(left_lines, right_lines) * 4.8 + 10)

    # Left Card: BILL TO (paper tint + jade left accent)
    pdf.set_fill_color(*ZEBRA)
    pdf.rect(14, y_cards, card_w, card_h, "F")
    pdf.set_fill_color(*BRAND)
    pdf.rect(14, y_cards, 1.5, card_h, "F")

    pdf.set_xy(18.5, y_cards + 3.5)
    pdf.set_font("helvetica", "B", 7.2)
    pdf.set_text_color(*BRAND_DARK)
    pdf.cell(card_w - 7, 4, "BILLED TO", new_x="LMARGIN", new_y="NEXT")
    pdf.set_x(18.5)
    pdf.set_font("helvetica", "B", 11)
    pdf.set_text_color(*INK)
    pdf.multi_cell(card_w - 7, 5, _t(inv.client_name), new_x="LMARGIN", new_y="NEXT")
    pdf.set_font("helvetica", "", 8)
    pdf.set_text_color(*CHARCOAL)
    if inv.client_address:
        pdf.set_x(18.5)
        pdf.multi_cell(card_w - 7, 4, _t(inv.client_address), new_x="LMARGIN", new_y="NEXT")
    if inv.client_gstin:
        pdf.set_x(18.5)
        pdf.set_font("helvetica", "B", 7.8)
        pdf.set_text_color(*BRAND_DARK)
        pdf.cell(card_w - 7, 4.3, _t(f"GSTIN: {inv.client_gstin}"), new_x="LMARGIN", new_y="NEXT")
    if inv.client_phone or inv.client_email:
        pdf.set_x(18.5)
        pdf.set_font("helvetica", "", 7.8)
        pdf.set_text_color(*MUTED)
        pdf.multi_cell(card_w - 7, 4, _t(" | ".join(x for x in (inv.client_phone, inv.client_email) if x)), new_x="LMARGIN", new_y="NEXT")

    # Right Card: INVOICE DETAILS & PAYMENT (mint tint)
    rx = 14 + card_w + 5
    pdf.set_fill_color(*BRAND_SOFT)
    pdf.rect(rx, y_cards, card_w, card_h, "F")
    pdf.set_fill_color(*DARK)
    pdf.rect(rx, y_cards, 1.5, card_h, "F")

    pdf.set_xy(rx + 4.5, y_cards + 3.5)
    pdf.set_font("helvetica", "B", 7.2)
    pdf.set_text_color(*BRAND_DARK)
    pdf.cell(card_w - 7, 4, "INVOICE & PAYMENT DETAILS", new_x="LMARGIN", new_y="NEXT")

    meta = [
        ("Issue Date", _d(inv.issue_date)),
        ("Due Date", _d(inv.due_date)),
        ("Supply", inv.client_state or seller.get("state") or ("Inter-state" if inv.supply_type == "inter" else "Intra-state")),
    ]
    if bank.get("account_no"):
        meta.append(("Bank A/c", bank["account_no"]))
    if bank.get("ifsc"):
        meta.append(("IFSC", bank["ifsc"]))
    if bank.get("upi"):
        meta.append(("UPI ID", bank["upi"]))

    for k, v in meta:
        pdf.set_x(rx + 4.5)
        pdf.set_font("helvetica", "", 7.8)
        pdf.set_text_color(*MUTED)
        pdf.cell(22, 4.3, _t(k))
        pdf.set_font("helvetica", "B", 8)
        pdf.set_text_color(*INK)
        pdf.cell(card_w - 28, 4.3, _t(v), align="R", new_x="LMARGIN", new_y="NEXT")

    pdf.set_y(y_cards + card_h + 6)

    # ---- Dark-Ink Table Header + Jade Accent Underline + Zebra Rows
    cols = [
        ("#", 0.05, "C"),
        ("DESCRIPTION", 0.31, "L"),
        ("HSN/SAC", 0.09, "C"),
        ("QTY", 0.07, "R"),
        ("PRICE", 0.12, "R"),
        ("DISC", 0.07, "R"),
        ("TAXABLE", 0.11, "R"),
        ("GST", 0.06, "R"),
        ("AMOUNT", 0.12, "R"),
    ]
    widths = [W * c[1] for c in cols]
    widths[-1] = W - sum(widths[:-1])

    def draw_table_header():
        pdf.set_fill_color(*DARK)
        pdf.set_text_color(*WHITE)
        pdf.set_font("helvetica", "B", 7.5)
        for (name, _, al), w in zip(cols, widths):
            pdf.cell(w, 8, name, align=al, fill=True)
        pdf.ln(8)
        pdf.set_fill_color(*BRAND)
        pdf.rect(14, pdf.get_y(), W, 0.8, "F")
        pdf.ln(0.8)

    draw_table_header()
    for i, it in enumerate(inv.items, 1):
        qty = f"{Decimal(it.quantity).normalize():f}"
        vals = [
            f"{i:02d}",
            it.description,
            it.hsn or "-",
            qty,
            inr(it.unit_price),
            f"{Decimal(it.discount_pct).normalize():f}%" if it.discount_pct else "-",
            inr(it.taxable),
            f"{Decimal(it.tax_rate).normalize():f}%",
            inr(it.amount),
        ]
        desc_lines = pdf.multi_cell(widths[1], 4.5, _t(it.description), dry_run=True, output="LINES")
        h = max(8.2, 4.5 * len(desc_lines) + 3.2)
        if pdf.get_y() + h > pdf.page_break_trigger:
            pdf.add_page()
            draw_table_header()
        y0 = pdf.get_y()
        if i % 2 == 0:
            pdf.set_fill_color(*ZEBRA)
            pdf.rect(14, y0, W, h, "F")
        x = 14
        pdf.set_font("helvetica", "", 8.2)
        pdf.set_text_color(*INK)
        for (name, _, al), w, v in zip(cols, widths, vals):
            pdf.set_xy(x, y0 + 1.6)
            if name == "DESCRIPTION":
                pdf.multi_cell(w, 4.5, _t(v), align="L")
            else:
                pdf.cell(w, 4.5, _t(v), align=al)
            x += w
        pdf.set_y(y0 + h)

    # ---- Dual-Column Summary: Mint Callout Card (Left) + Dark/Jade Total Card (Right)
    pdf.ln(5)
    if pdf.get_y() + 45 > pdf.page_break_trigger:
        pdf.add_page()
    y_sum = pdf.get_y()

    net = net_payable(inv.total, inv.tds_amount)
    bal = max(Decimal(0), net - money(inv.paid))

    # Left Mint Callout Card
    left_w = W * 0.48
    pdf.set_fill_color(*BRAND_SOFT)
    pdf.rect(14, y_sum, left_w, 26, "F")
    pdf.set_fill_color(*BRAND)
    pdf.rect(14, y_sum, 1.8, 26, "F")
    pdf.set_xy(19, y_sum + 3)
    pdf.set_font("helvetica", "B", 7.4)
    pdf.set_text_color(*BRAND_DARK)
    pdf.cell(left_w - 7, 4, "BALANCE DUE" if money(inv.paid) > 0 else "NET PAYABLE", new_x="LMARGIN", new_y="NEXT")
    pdf.set_x(19)
    pdf.set_font("helvetica", "B", 16)
    pdf.set_text_color(*INK)
    pdf.cell(left_w - 7, 7.5, _t(f"Rs. {inr(bal)}"), new_x="LMARGIN", new_y="NEXT")
    pdf.set_x(19)
    pdf.set_font("helvetica", "I", 7.5)
    pdf.set_text_color(*CHARCOAL)
    pdf.multi_cell(left_w - 7, 3.8, _t(amount_in_words(inv.total)), new_x="LMARGIN", new_y="NEXT")
    left_sum_end = max(y_sum + 26, pdf.get_y())

    # Right Summary Rows + Jade/Ink Total Bar
    rows = [("Sub Total", inv.subtotal)]
    if inv.discount_total and money(inv.discount_total) > 0:
        rows[:0] = [("Gross", money(inv.subtotal) + money(inv.discount_total)), ("Discount", -money(inv.discount_total))]
    if inv.supply_type == "inter":
        rows.append(("IGST", inv.igst))
    else:
        rows += [("CGST", inv.cgst), ("SGST", inv.sgst)]
    if money(inv.tds_amount) > 0:
        rows.append(("Less TDS", -money(inv.tds_amount)))
    if money(inv.paid) != 0:
        rows.append(("Paid", -money(inv.paid)))

    pdf.set_y(y_sum)
    for k, v in rows:
        pdf.set_x(14 + W * 0.54)
        pdf.set_font("helvetica", "", 8.4)
        pdf.set_text_color(*MUTED)
        pdf.cell(W * 0.22, 5.4, k)
        pdf.set_text_color(*INK)
        amt = money(v)
        pdf.cell(W * 0.24, 5.4, ("- " if amt < 0 else "") + "Rs. " + inr(abs(amt)), align="R", new_x="LMARGIN", new_y="NEXT")
        pdf.set_draw_color(*LINE)
        pdf.set_line_width(0.15)
        pdf.line(14 + W * 0.54, pdf.get_y(), 14 + W, pdf.get_y())

    pdf.ln(1.5)
    pdf.set_x(14 + W * 0.54)
    pdf.set_fill_color(*INK)
    pdf.set_text_color(*WHITE)
    pdf.set_font("helvetica", "B", 9.5)
    pdf.cell(W * 0.20, 8.5, "  TOTAL", fill=True)
    pdf.set_fill_color(*BRAND_DARK)
    pdf.cell(W * 0.26, 8.5, _t(f"Rs. {inr(inv.total)}  "), align="R", fill=True, new_x="LMARGIN", new_y="NEXT")

    pdf.set_y(max(left_sum_end, pdf.get_y()) + 8)

    # ---- Terms & Notes (Left) + Authorised Signatory (Right)
    y_bot = pdf.get_y()
    if y_bot + 30 > pdf.page_break_trigger:
        pdf.add_page()
        y_bot = pdf.get_y()

    notes_blocks = []
    if inv.notes:
        notes_blocks.append(("Notes", inv.notes))
    if inv.terms:
        notes_blocks.append(("Terms & Conditions", inv.terms))
    for title_b, text_b in notes_blocks:
        pdf.set_x(14)
        pdf.set_font("helvetica", "B", 8.2)
        pdf.set_text_color(*INK)
        pdf.cell(W * 0.58, 4.5, _t(title_b), new_x="LMARGIN", new_y="NEXT")
        pdf.set_font("helvetica", "", 7.8)
        pdf.set_text_color(*CHARCOAL)
        pdf.multi_cell(W * 0.58, 4, _t(text_b), new_x="LMARGIN", new_y="NEXT")
        pdf.ln(2)

    pdf.set_y(y_bot + 10)
    pdf.set_x(14 + W * 0.64)
    pdf.set_draw_color(*BRAND)
    pdf.set_line_width(0.4)
    pdf.line(14 + W * 0.66, pdf.get_y(), 14 + W, pdf.get_y())
    pdf.ln(1.5)
    pdf.set_x(14 + W * 0.64)
    pdf.set_font("helvetica", "B", 8.5)
    pdf.set_text_color(*INK)
    pdf.cell(W * 0.36, 4.5, _t(company[:34]), align="R", new_x="LMARGIN", new_y="NEXT")
    pdf.set_x(14 + W * 0.64)
    pdf.set_font("helvetica", "", 7.5)
    pdf.set_text_color(*MUTED)
    pdf.cell(W * 0.36, 4, "Authorised Signatory", align="R")

    return bytes(pdf.output())
