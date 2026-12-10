"""Invoice maths (GST, totals, status) and helpers. Pure functions on Decimal, rounded half-up to paise."""

from __future__ import annotations

import re
from dataclasses import dataclass
from datetime import date
from decimal import ROUND_HALF_UP, Decimal

P = Decimal("0.01")
ZERO = Decimal("0")

# GST state codes (first 2 digits of a GSTIN) -> state, for place of supply.
STATES = {
    "01": "Jammu and Kashmir", "02": "Himachal Pradesh", "03": "Punjab", "04": "Chandigarh", "05": "Uttarakhand", "06": "Haryana",
    "07": "Delhi", "08": "Rajasthan", "09": "Uttar Pradesh", "10": "Bihar", "11": "Sikkim", "12": "Arunachal Pradesh", "13": "Nagaland",
    "14": "Manipur", "15": "Mizoram", "16": "Tripura", "17": "Meghalaya", "18": "Assam", "19": "West Bengal", "20": "Jharkhand",
    "21": "Odisha", "22": "Chhattisgarh", "23": "Madhya Pradesh", "24": "Gujarat", "26": "Dadra and Nagar Haveli and Daman and Diu",
    "27": "Maharashtra", "29": "Karnataka", "30": "Goa", "31": "Lakshadweep", "32": "Kerala", "33": "Tamil Nadu", "34": "Puducherry",
    "35": "Andaman and Nicobar Islands", "36": "Telangana", "37": "Andhra Pradesh", "38": "Ladakh",
}
GSTIN_RE = re.compile(r"^\d{2}[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z]$")


def money(v) -> Decimal:
    return Decimal(str(v or 0)).quantize(P, rounding=ROUND_HALF_UP)


def state_of_gstin(gstin: str | None) -> str | None:
    return STATES.get((gstin or "")[:2]) if gstin else None


@dataclass
class Line:
    description: str
    quantity: Decimal
    unit_price: Decimal
    discount_pct: Decimal = ZERO
    tax_rate: Decimal = Decimal("18")
    hsn: str | None = None
    # computed
    gross: Decimal = ZERO
    discount: Decimal = ZERO
    taxable: Decimal = ZERO
    tax: Decimal = ZERO
    amount: Decimal = ZERO


@dataclass
class Totals:
    gross: Decimal
    discount: Decimal
    subtotal: Decimal  # taxable value
    cgst: Decimal
    sgst: Decimal
    igst: Decimal
    total: Decimal
    tax_by_rate: dict[Decimal, tuple[Decimal, Decimal]]  # rate -> (taxable, tax)


def compute(lines: list[Line], supply_type: str) -> Totals:
    """Fill each line's numbers and return invoice totals. intra = CGST + SGST (half each), inter = IGST."""
    by_rate: dict[Decimal, tuple[Decimal, Decimal]] = {}
    for ln in lines:
        ln.gross = money(Decimal(ln.quantity) * Decimal(ln.unit_price))
        ln.discount = money(ln.gross * Decimal(ln.discount_pct) / 100)
        ln.taxable = ln.gross - ln.discount
        ln.tax = money(ln.taxable * Decimal(ln.tax_rate) / 100)
        ln.amount = ln.taxable + ln.tax
        t, x = by_rate.get(Decimal(ln.tax_rate), (ZERO, ZERO))
        by_rate[Decimal(ln.tax_rate)] = (t + ln.taxable, x + ln.tax)
    gross = sum((ln.gross for ln in lines), ZERO)
    discount = sum((ln.discount for ln in lines), ZERO)
    subtotal = sum((ln.taxable for ln in lines), ZERO)
    tax = sum((ln.tax for ln in lines), ZERO)
    if supply_type == "inter":
        cgst = sgst = ZERO
        igst = tax
    else:
        cgst = money(tax / 2)
        sgst = tax - cgst  # keeps cgst + sgst == tax exactly
        igst = ZERO
    return Totals(gross, discount, subtotal, cgst, sgst, igst, subtotal + tax, by_rate)


def net_payable(total: Decimal, tds: Decimal) -> Decimal:
    return max(ZERO, money(total) - money(tds))


def derive_status(*, current: str, total: Decimal, tds: Decimal, paid: Decimal, sent: bool) -> str:
    """Status follows the money. cancelled / converted are final and set elsewhere."""
    if current in ("cancelled", "converted"):
        return current
    due = net_payable(total, tds)
    if paid > 0 and paid >= due:
        return "paid"
    if paid > 0:
        return "partially_paid"
    return "sent" if sent else "draft"


def is_overdue(status: str, due_date: date | None, today: date) -> bool:
    return bool(due_date and due_date < today and status in ("sent", "partially_paid", "draft"))


def next_number(existing: list[str], prefix: str) -> str:
    """Highest trailing number already used with this prefix, plus one (at least 3 digits)."""
    best, width = 0, 3
    pat = re.compile(rf"^{re.escape(prefix)}(\d+)$")
    for n in existing:
        if m := pat.match(n or ""):
            best = max(best, int(m.group(1)))
            width = max(width, len(m.group(1)))
    return f"{prefix}{best + 1:0{width}d}"


# ---------------------------------------------------------------- amount in words (Indian system)
_ONES = ["", "One", "Two", "Three", "Four", "Five", "Six", "Seven", "Eight", "Nine", "Ten", "Eleven", "Twelve", "Thirteen",
         "Fourteen", "Fifteen", "Sixteen", "Seventeen", "Eighteen", "Nineteen"]
_TENS = ["", "", "Twenty", "Thirty", "Forty", "Fifty", "Sixty", "Seventy", "Eighty", "Ninety"]


def _below_1000(n: int) -> str:
    out = []
    if n >= 100:
        out.append(f"{_ONES[n // 100]} Hundred")
        n %= 100
    if n >= 20:
        out.append(_TENS[n // 10] + (f" {_ONES[n % 10]}" if n % 10 else ""))
    elif n:
        out.append(_ONES[n])
    return " ".join(out)


def _words(n: int) -> str:
    if n == 0:
        return "Zero"
    parts = []
    for div, name in ((10**7, "Crore"), (10**5, "Lakh"), (1000, "Thousand")):
        if n >= div:
            parts.append(f"{_words(n // div) if div == 10**7 else _below_1000(n // div)} {name}")
            n %= div
    if n:
        parts.append(_below_1000(n))
    return " ".join(parts)


def amount_in_words(v: Decimal) -> str:
    v = money(v)
    rupees, paise = int(v), int((v - int(v)) * 100)
    s = f"Rupees {_words(rupees)}"
    if paise:
        s += f" and {_below_1000(paise)} Paise"
    return s + " Only"


def inr(v) -> str:
    """12,34,567.80 (Indian grouping)."""
    v = money(v)
    neg = v < 0
    whole, frac = f"{abs(v):.2f}".split(".")
    if len(whole) > 3:
        head, tail = whole[:-3], whole[-3:]
        groups = []
        while len(head) > 2:
            groups.insert(0, head[-2:])
            head = head[:-2]
        if head:
            groups.insert(0, head)
        whole = ",".join(groups + [tail])
    return ("-" if neg else "") + f"{whole}.{frac}"
