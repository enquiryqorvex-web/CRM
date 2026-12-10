"""Invoice PDF (A4) with fpdf2. Uses the built-in Helvetica font, so text is kept to Latin-1 ("Rs." for the rupee)."""

from __future__ import annotations

from decimal import Decimal

from fpdf import FPDF

from app.invoices.calc import amount_in_words, inr, money, net_payable

INK = (28, 25, 23)
MUTED = (120, 113, 108)
LINE = (231, 229, 228)
BRAND = (16, 185, 129)
_SUBS = {"₹": "Rs.", "–": "-", "—": "-", "‘": "'", "’": "'", "“": '"', "”": '"', "…": "...", "•": "-", " ": " "}


def _t(s) -> str:
    s = "" if s is None else str(s)
    for a, b in _SUBS.items():
        s = s.replace(a, b)
    return s.encode("latin-1", "replace").decode("latin-1")


def _d(d) -> str:
    return d.strftime("%d %b %Y") if d else "-"


class _Doc(FPDF):
    def footer(self):
        self.set_y(-12)
        self.set_font("helvetica", "", 7)
        self.set_text_color(*MUTED)
        self.cell(0, 5, _t(f"This is a computer-generated invoice.   Page {self.page_no()}/{{nb}}"), align="C")


def build_pdf(inv, seller: dict, org_name: str) -> bytes:
    pdf = _Doc(format="A4")
    pdf.alias_nb_pages()
    pdf.set_auto_page_break(True, margin=18)
    pdf.set_margins(14, 14, 14)
    pdf.add_page()
    W = pdf.w - 28

    # ---- seller + title
    pdf.set_text_color(*INK)
    pdf.set_font("helvetica", "B", 15)
    pdf.cell(W * 0.6, 8, _t(seller.get("legal_name") or org_name))
    pdf.set_font("helvetica", "B", 13)
    pdf.set_text_color(*BRAND)
    pdf.cell(W * 0.4, 8, "PROFORMA INVOICE" if inv.type == "proforma" else "TAX INVOICE", align="R", new_x="LMARGIN", new_y="NEXT")
    pdf.set_text_color(*MUTED)
    pdf.set_font("helvetica", "", 8.5)
    lines = [seller.get("address"), ", ".join(x for x in (seller.get("state"), seller.get("pincode")) if x),
             " | ".join(x for x in (seller.get("phone"), seller.get("email")) if x),
             " | ".join(x for x in ((f"GSTIN: {seller['gstin']}" if seller.get("gstin") else ""), (f"PAN: {seller['pan']}" if seller.get("pan") else "")) if x)]
    for ln in [x for x in lines if x]:
        pdf.multi_cell(W * 0.6, 4.2, _t(ln), new_x="LMARGIN", new_y="NEXT")
    pdf.ln(2)
    pdf.set_draw_color(*BRAND)
    pdf.set_line_width(0.6)
    pdf.line(14, pdf.get_y(), 14 + W, pdf.get_y())
    pdf.ln(4)

    # ---- bill to / meta
    y = pdf.get_y()
    pdf.set_font("helvetica", "B", 8)
    pdf.set_text_color(*MUTED)
    pdf.cell(W * 0.55, 4.5, "BILL TO", new_x="LMARGIN", new_y="NEXT")
    pdf.set_text_color(*INK)
    pdf.set_font("helvetica", "B", 10.5)
    pdf.multi_cell(W * 0.55, 5, _t(inv.client_name), new_x="LMARGIN", new_y="NEXT")
    pdf.set_font("helvetica", "", 8.5)
    for ln in (inv.client_address, " | ".join(x for x in (inv.client_phone, inv.client_email) if x),
               f"GSTIN: {inv.client_gstin}" if inv.client_gstin else None):
        if ln:
            pdf.multi_cell(W * 0.55, 4.2, _t(ln), new_x="LMARGIN", new_y="NEXT")
    left_end = pdf.get_y()

    meta = [("Invoice no.", inv.number), ("Date", _d(inv.issue_date)), ("Due date", _d(inv.due_date)),
            ("Place of supply", inv.client_state or seller.get("state") or "-")]
    pdf.set_y(y)
    for k, v in meta:
        pdf.set_x(14 + W * 0.58)
        pdf.set_font("helvetica", "", 8.5)
        pdf.set_text_color(*MUTED)
        pdf.cell(W * 0.17, 5, _t(k))
        pdf.set_font("helvetica", "B", 8.5)
        pdf.set_text_color(*INK)
        pdf.cell(W * 0.25, 5, _t(v), align="R", new_x="LMARGIN", new_y="NEXT")
    pdf.set_y(max(left_end, pdf.get_y()) + 5)

    # ---- items
    cols = [("#", 0.04, "C"), ("Description", 0.28, "L"), ("HSN/SAC", 0.09, "C"), ("Qty", 0.06, "R"), ("Rate", 0.12, "R"),
            ("Disc %", 0.07, "R"), ("Taxable", 0.13, "R"), ("GST %", 0.07, "R"), ("Amount", 0.14, "R")]
    widths = [W * c[1] for c in cols]
    widths[-1] = W - sum(widths[:-1])
    pdf.set_fill_color(245, 245, 244)
    pdf.set_font("helvetica", "B", 8)
    pdf.set_text_color(*MUTED)
    for (name, _, al), w in zip(cols, widths):
        pdf.cell(w, 7, name, align=al, fill=True)
    pdf.ln(7)
    pdf.set_text_color(*INK)
    pdf.set_draw_color(*LINE)
    pdf.set_line_width(0.2)
    for i, it in enumerate(inv.items, 1):
        pdf.set_font("helvetica", "", 8.5)
        qty = f"{Decimal(it.quantity).normalize():f}"
        vals = [str(i), it.description, it.hsn or "", qty, inr(it.unit_price), f"{Decimal(it.discount_pct).normalize():f}" if it.discount_pct else "-",
                inr(it.taxable), f"{Decimal(it.tax_rate).normalize():f}", inr(it.amount)]
        # Description may wrap: measure its height first.
        desc_lines = pdf.multi_cell(widths[1], 4.5, _t(it.description), dry_run=True, output="LINES")
        h = max(6.5, 4.5 * len(desc_lines) + 2)
        if pdf.get_y() + h > pdf.page_break_trigger:
            pdf.add_page()
        y0 = pdf.get_y()
        x = 14
        for (name, _, al), w, v in zip(cols, widths, vals):
            pdf.set_xy(x, y0 + 1)
            if name == "Description":
                pdf.multi_cell(w, 4.5, _t(v), align="L")
            else:
                pdf.cell(w, 4.5, _t(v), align=al)
            x += w
        pdf.set_y(y0 + h)
        pdf.line(14, pdf.get_y(), 14 + W, pdf.get_y())

    # ---- totals
    pdf.ln(3)
    rows = [("Taxable value", inv.subtotal)]
    if inv.discount_total and money(inv.discount_total) > 0:
        rows[:0] = [("Gross amount", money(inv.subtotal) + money(inv.discount_total)), ("Less discount", -money(inv.discount_total))]
    if inv.supply_type == "inter":
        rows.append(("IGST", inv.igst))
    else:
        rows += [("CGST", inv.cgst), ("SGST", inv.sgst)]
    rows.append(("Total", inv.total))
    if money(inv.tds_amount) > 0:
        rows += [("Less TDS", -money(inv.tds_amount)), ("Net payable", net_payable(inv.total, inv.tds_amount))]
    if money(inv.paid) != 0:
        rows += [("Less received", -money(inv.paid)), ("Balance due", net_payable(inv.total, inv.tds_amount) - money(inv.paid))]
    for k, v in rows:
        bold = k in ("Total", "Balance due", "Net payable")
        pdf.set_x(14 + W * 0.6)
        pdf.set_font("helvetica", "B" if bold else "", 9.5 if bold else 8.5)
        pdf.set_text_color(*(INK if bold else MUTED))
        pdf.cell(W * 0.22, 5.5, k)
        pdf.set_text_color(*INK)
        amt = money(v)
        pdf.cell(W * 0.18, 5.5, ("- " if amt < 0 else "") + "Rs. " + inr(abs(amt)), align="R", new_x="LMARGIN", new_y="NEXT")
    pdf.ln(2)
    pdf.set_font("helvetica", "I", 8.5)
    pdf.set_text_color(*INK)
    pdf.multi_cell(W, 4.5, _t(amount_in_words(inv.total)), new_x="LMARGIN", new_y="NEXT")

    # ---- bank / notes / terms
    bank = seller.get("bank") or {}
    blocks = []
    if any(bank.get(k) for k in ("account_name", "account_no", "ifsc", "bank_name")):
        blocks.append(("Bank details", "\n".join(x for x in (
            f"A/c name: {bank['account_name']}" if bank.get("account_name") else "",
            f"A/c no: {bank['account_no']}" if bank.get("account_no") else "",
            f"IFSC: {bank['ifsc']}" if bank.get("ifsc") else "",
            " ".join(x for x in (bank.get("bank_name"), bank.get("branch")) if x),
            f"UPI: {bank['upi']}" if bank.get("upi") else "",
        ) if x)))
    if inv.notes:
        blocks.append(("Notes", inv.notes))
    if inv.terms:
        blocks.append(("Terms", inv.terms))
    for title, text in blocks:
        pdf.ln(3)
        pdf.set_font("helvetica", "B", 8)
        pdf.set_text_color(*MUTED)
        pdf.cell(W, 4.5, title.upper(), new_x="LMARGIN", new_y="NEXT")
        pdf.set_font("helvetica", "", 8.5)
        pdf.set_text_color(*INK)
        pdf.multi_cell(W, 4.3, _t(text), new_x="LMARGIN", new_y="NEXT")

    pdf.ln(8)
    pdf.set_x(14 + W * 0.6)
    pdf.set_font("helvetica", "B", 8.5)
    pdf.cell(W * 0.4, 5, _t(f"For {seller.get('legal_name') or org_name}"), align="R", new_x="LMARGIN", new_y="NEXT")
    pdf.ln(10)
    pdf.set_x(14 + W * 0.6)
    pdf.set_font("helvetica", "", 8)
    pdf.set_text_color(*MUTED)
    pdf.cell(W * 0.4, 5, "Authorised signatory", align="R")
    return bytes(pdf.output())
