"""Per-source payload readers: provider payload -> Incoming. Field names are matched case-insensitively from alias lists."""

from __future__ import annotations

import hashlib
import html
import re

from app.integrations.intake import Incoming
from app.services import normalize_phone


def pick(payload: dict, *aliases: str) -> str | None:
    """First non-empty value among aliases (case-insensitive keys)."""
    low = {str(k).lower().strip(): v for k, v in payload.items()}
    for a in aliases:
        v = low.get(a.lower())
        if isinstance(v, list):
            v = v[0] if v else None
        if v not in (None, "") and str(v).strip() not in ("", "null", "None"):
            return str(v).strip()
    return None


# ---------------------------------------------------------------- JustDial
# JustDial's lead push (paid listings) calls our URL with GET query params or a POST form/JSON body:
# leadid, leadtype, prefix, name, mobile, phone, email, date, time, category, city, area, brancharea,
# pincode, company. Some accounts send caller_name / caller_phone / search_category instead.
JD_KNOWN = {"leadid", "lead_id", "id", "name", "lead_name", "caller_name", "prefix", "mobile", "phone", "caller_phone", "mobile_no",
            "email", "email_id", "category", "search_category", "service", "city", "area", "brancharea", "pincode", "company",
            "date", "time", "leadtype", "token", "dncmobile", "dncphone", "parentid", "branchpin"}


def justdial(payload: dict) -> Incoming:
    prefix = pick(payload, "prefix")
    name = pick(payload, "name", "lead_name", "caller_name", "customer_name")
    if name and prefix and not name.lower().startswith(prefix.lower()):
        name = f"{prefix} {name}"
    area = pick(payload, "area", "brancharea", "locality")
    city = pick(payload, "city")
    details = {
        "Lead type": pick(payload, "leadtype"),
        "Area": area,
        "PIN": pick(payload, "pincode"),
        "Enquired at": " ".join(x for x in (pick(payload, "date"), pick(payload, "time")) if x) or None,
    }
    low = {str(k).lower() for k in payload}
    for k in sorted(low - JD_KNOWN)[:10]:  # anything else they send, so nothing is lost
        v = pick(payload, k)
        if v:
            details[k.replace("_", " ").title()] = v[:200]
    return Incoming(
        external_id=pick(payload, "leadid", "lead_id", "id"),
        name=name,
        phone=pick(payload, "mobile", "mobile_no", "caller_phone", "phone"),
        email=pick(payload, "email", "email_id"),
        company=pick(payload, "company"),
        city=city or area,
        requirement=pick(payload, "category", "search_category", "service"),
        details={k: v for k, v in details.items() if v},
        raw=payload,
    )


# ---------------------------------------------------------------- IndiaMART
# Same record shape from the CRM Listing API v2 (pull) and the Push API, which wraps it as
# {"CODE": 200, "STATUS": "SUCCESS", "RESPONSE": {...}}.
IM_QUERY_TYPE = {"W": "Direct enquiry", "B": "Buy lead", "P": "Phone call (PNS)", "V": "Catalog view", "BIZ": "Catalog enquiry", "WA": "WhatsApp enquiry"}
_TAGS = re.compile(r"<[^>]+>")


def _plain(v: str | None) -> str | None:
    if not v:
        return None
    v = _TAGS.sub("\n", v)  # <br> and any other tag become line breaks
    v = re.sub(r"\n\s*\n+", "\n", html.unescape(v)).strip()
    return v or None


def indiamart(payload: dict) -> Incoming:
    rec = payload.get("RESPONSE") if isinstance(payload.get("RESPONSE"), dict) else payload
    product = pick(rec, "QUERY_PRODUCT_NAME", "SUBJECT", "QUERY_MCAT_NAME")
    message = _plain(pick(rec, "QUERY_MESSAGE", "ENQ_MESSAGE"))
    qtype = pick(rec, "QUERY_TYPE")
    secs = pick(rec, "CALL_DURATION")
    details = {
        "Enquiry type": IM_QUERY_TYPE.get((qtype or "").upper(), qtype),
        "Full message": message[:1000] if message and len(message) > 300 else None,  # the first 300 chars are in the requirement
        "Category": pick(rec, "QUERY_MCAT_NAME"),
        "Address": pick(rec, "SENDER_ADDRESS"),
        "State": pick(rec, "SENDER_STATE"),
        "PIN": pick(rec, "SENDER_PINCODE"),
        "Country": pick(rec, "SENDER_COUNTRY_ISO"),
        "Other mobile": pick(rec, "SENDER_MOBILE_ALT", "SENDER_PHONE_ALT"),
        "Other email": pick(rec, "SENDER_EMAIL_ALT"),
        "Call length": f"{secs} s" if secs and secs != "0" else None,
        "Enquired at": pick(rec, "QUERY_TIME"),
    }
    return Incoming(
        external_id=pick(rec, "UNIQUE_QUERY_ID", "QUERY_ID"),
        name=pick(rec, "SENDER_NAME"),
        phone=pick(rec, "SENDER_MOBILE", "SENDER_PHONE", "SENDER_MOBILE_ALT"),
        email=pick(rec, "SENDER_EMAIL", "SENDER_EMAIL_ALT"),
        company=pick(rec, "SENDER_COMPANY"),
        city=pick(rec, "SENDER_CITY"),
        requirement=" — ".join(x for x in (product, message and message[:300]) if x) or None,
        details={k: v for k, v in details.items() if v},
        raw=rec,
    )


SAMPLES = {
    "justdial": {"leadid": "JDTEST{n}", "leadtype": "category", "prefix": "Mr", "name": "Test Customer", "mobile": "9876500{n:03d}",
                 "email": "", "category": "Interior Designers", "city": "Chennai", "area": "Anna Nagar", "pincode": "600040",
                 "date": "2026-12-09", "time": "11:42:10"},
}

# ---------------------------------------------------------------- Google Sheets (and any header -> value row)
# Columns are matched by header, loosely: "Mobile Number", "phone_no", "WhatsApp" all mean phone.
def _norm(h: str) -> str:
    return re.sub(r"[^a-z0-9]", "", str(h).lower())


HEADERS = {
    "name": {"name", "fullname", "leadname", "customername", "contactname", "clientname", "studentname", "candidatename", "yourname", "customer", "client", "contactperson"},
    "first": {"firstname", "fname", "givenname"},
    "last": {"lastname", "lname", "surname", "familyname"},
    "phone": {"phone", "phonenumber", "phoneno", "mobile", "mobilenumber", "mobileno", "contact", "contactnumber", "contactno", "cell", "cellphone",
              "whatsapp", "whatsappnumber", "whatsappno", "telephone", "tel", "yourphone", "yourmobilenumber"},
    "email": {"email", "emailaddress", "emailid", "mail", "mailid", "youremail", "youremailaddress"},
    "company": {"company", "companyname", "business", "businessname", "organisation", "organization", "firm"},
    "city": {"city", "location", "town", "area", "district", "yourcity", "place"},
    "requirement": {"requirement", "requirements", "message", "enquiry", "inquiry", "query", "interest", "interestedin", "service", "product",
                    "course", "lookingfor", "description", "details", "yourmessage", "projecttype", "propertytype"},
    "budget": {"budget", "budgetrange", "yourbudget", "price", "pricerange"},
    "when": {"timestamp", "submittedat", "submittedon", "date", "createdat", "createdtime", "time"},
}
SHEET_META = {"_sheet", "_row", "_spreadsheet", "_backfill"}


def map_headers(headers: list[str]) -> dict[str, str]:
    """field -> header. Exact alias first, then a loose "contains" guess for name/phone/email."""
    out: dict[str, str] = {}
    norm = {h: _norm(h) for h in headers if h and not str(h).startswith("_")}
    for field, aliases in HEADERS.items():
        for h, n in norm.items():
            if n in aliases and h not in out.values():
                out[field] = h
                break
    loose = {  # Google Forms headers are questions: "Your mobile number?", "Which city are you in?"
        "phone": ("phone", "mobile", "whatsapp", "contactno", "contactnumber"), "email": ("email", "mail"), "name": ("name",),
        "city": ("city", "location", "whereareyou"), "budget": ("budget",),
        "requirement": ("lookingfor", "requirement", "interest", "message", "enquiry", "inquiry", "query", "needhelp", "service"),
    }
    for field, bits in loose.items():
        if field not in out:
            for h, n in norm.items():
                if h not in out.values() and any(b in n for b in bits) and not (field == "name" and ("company" in n or "business" in n)):
                    out[field] = h
                    break
    return out


def row_key(inc: Incoming) -> str:
    """Who and when, not the whole row: a teammate adding remarks to a row must not make it a new enquiry."""
    phone = normalize_phone(inc.phone) if inc.phone else None
    parts = [phone or "", (inc.email or "").strip().lower(), (inc.name or "").strip().lower(), inc.details.get("Submitted at", "")]
    return "r:" + hashlib.sha256("|".join(parts).encode()).hexdigest()[:40]


def sheet_row(row: dict, headers: dict[str, str] | None = None) -> Incoming:
    data = {str(k).strip(): ("" if v is None else str(v).strip()) for k, v in row.items() if str(k).strip()}
    m = headers or map_headers(list(data))

    def get(field: str) -> str | None:
        return (data.get(m[field]) or None) if field in m else None

    name = get("name") or " ".join(x for x in (get("first"), get("last")) if x) or None
    phone, email = get("phone"), get("email")
    if phone and phone[:2].lower() == "p:":  # Meta / Zapier exports write phones as "p:+91..."
        phone = phone[2:].strip()
    if email and "@" not in email and sum(ch.isdigit() for ch in email) >= 10 and not phone:  # phone typed in the email box
        phone, email = email, None
    used = set(m.values()) | SHEET_META
    details = {"Submitted at": get("when")} if get("when") else {}
    for k, v in data.items():
        if k not in used and v and len(details) < 25:
            details[k[:60]] = v[:300]
    inc = Incoming(external_id=None, name=name, phone=phone, email=email, company=get("company"), city=get("city"),
                   requirement=get("requirement"), budget=get("budget"), details=details, raw={k: v for k, v in data.items() if v})
    inc.external_id = row_key(inc)
    return inc


def google_sheets(payload: dict) -> Incoming:
    """One row pushed by the Apps Script: {header: value, ..., _sheet, _row}."""
    inc = sheet_row(payload)
    if payload.get("_sheet"):
        inc.details = {"Sheet": str(payload["_sheet"])[:100], **inc.details}
    return inc


SAMPLES["google_sheets"] = {"Timestamp": "09/12/2026 11:42:{n:03d}", "Full Name": "Test Sheet Lead", "Mobile Number": "98765 22{n:03d}",
                            "Email Address": "", "City": "Chennai", "What are you looking for?": "2 BHK apartment", "_sheet": "Form Responses 1"}

# ---------------------------------------------------------------- Meta Lead Ads
# A Graph "lead" object: {id, created_time, field_data: [{name, values: [..]}], form_id, ad_name, campaign_name, platform, ...}
META_PLATFORM = {"fb": "Facebook", "ig": "Instagram", "an": "Audience Network", "msgr": "Messenger"}


def meta_lead(lead: dict, form_name: str | None = None) -> Incoming:
    fields = {}
    for f in lead.get("field_data") or []:
        if isinstance(f, dict) and f.get("name"):
            vals = f.get("values") or []
            fields[str(f["name"])] = ", ".join(str(v) for v in vals if v not in (None, ""))
    inc = sheet_row(fields)
    extra = {
        "Campaign": lead.get("campaign_name"), "Ad set": lead.get("adset_name"), "Ad": lead.get("ad_name"),
        "Form": form_name or lead.get("form_name") or lead.get("form_id"),
        "Platform": META_PLATFORM.get(str(lead.get("platform") or "").lower(), lead.get("platform")),
        "Organic": "Yes" if lead.get("is_organic") else None,
        "Submitted at": lead.get("created_time"),
    }
    inc.details = {**{k: str(v)[:200] for k, v in extra.items() if v}, **{k.replace("_", " ").capitalize(): v for k, v in inc.details.items() if k != "Submitted at"}}
    inc.external_id = str(lead.get("id") or "") or inc.external_id
    inc.raw = lead
    return inc


SAMPLES["meta"] = {"id": "TEST{n}", "created_time": "2026-12-10T09:30:00+0000", "platform": "ig", "campaign_name": "Test campaign",
                   "ad_name": "Test ad", "form_id": "TESTFORM",
                   "field_data": [{"name": "full_name", "values": ["Test Meta Lead"]}, {"name": "phone_number", "values": ["+919876530{n:03d}"]},
                                  {"name": "email", "values": [""]}, {"name": "city", "values": ["Chennai"]},
                                  {"name": "what_are_you_looking_for?", "values": ["2 BHK"]}]}

# ---------------------------------------------------------------- Shopify
# Store webhooks (Settings -> Notifications -> Webhooks): customers/create, orders/create, checkouts/create|update.
SHOPIFY_KIND = {"customers": "customer", "orders": "order", "checkouts": "checkout"}
SHOPIFY_TAG = {"customer": "shopify-customer", "order": "shopify-order", "checkout": "abandoned-cart"}


def shopify_kind(topic: str | None, payload: dict) -> str | None:
    head = str(topic or "").split("/")[0].lower()
    if head in SHOPIFY_KIND:
        return SHOPIFY_KIND[head]
    if payload.get("order_number") or payload.get("order_status_url"):
        return "order"
    if payload.get("abandoned_checkout_url") or payload.get("cart_token"):
        return "checkout"
    if payload.get("first_name") is not None or payload.get("orders_count") is not None:
        return "customer"
    return None


def _money(amount, currency) -> str | None:
    if amount in (None, ""):
        return None
    sym = {"INR": "Rs. ", "USD": "$", "EUR": "EUR ", "GBP": "GBP "}.get(str(currency or "").upper(), f"{currency} " if currency else "")
    return f"{sym}{amount}"


def shopify(payload: dict, topic: str | None = None) -> Incoming:
    topic = topic or payload.get("_topic")
    kind = shopify_kind(topic, payload) or "order"
    cust = payload if kind == "customer" else (payload.get("customer") or {})
    addr = payload.get("shipping_address") or payload.get("billing_address") or cust.get("default_address") or {}
    name = " ".join(x for x in (cust.get("first_name") or addr.get("first_name"), cust.get("last_name") or addr.get("last_name")) if x) or addr.get("name")
    items = [str(li.get("title") or li.get("name") or "").strip() for li in payload.get("line_items") or [] if isinstance(li, dict)]
    items = [x for x in items if x]
    total = _money(payload.get("total_price"), payload.get("currency") or payload.get("presentment_currency"))
    ref = payload.get("name") or (f"#{payload['order_number']}" if payload.get("order_number") else None)
    event = {"customer": "New customer", "order": f"Order {ref or ''} placed".replace("  ", " "), "checkout": "Abandoned checkout"}[kind]
    details = {
        "Event": event if not items else None,  # with items, the requirement already reads "<event>: <items>"
        "Payment": payload.get("financial_status") if kind == "order" else None,
        "Checkout link": payload.get("abandoned_checkout_url") if kind == "checkout" else None,
        "Address": ", ".join(str(x) for x in (addr.get("address1"), addr.get("city"), addr.get("province"), addr.get("zip")) if x) or None,
        "Accepts marketing": "Yes" if cust.get("accepts_marketing") or (cust.get("email_marketing_consent") or {}).get("state") == "subscribed" else None,
        "Note": (payload.get("note") or "")[:300] or None,
    }
    ident = payload.get("token") if kind == "checkout" else payload.get("id")
    return Incoming(
        external_id=f"{kind}:{ident}" if ident else None,
        name=name or None,
        phone=cust.get("phone") or payload.get("phone") or addr.get("phone") or (payload.get("billing_address") or {}).get("phone"),
        email=cust.get("email") or payload.get("email") or payload.get("contact_email"),
        company=addr.get("company"),
        city=addr.get("city"),
        requirement=(f"{event}: " + ", ".join(items))[:2000] if items else event,
        budget=total if kind != "customer" else None,
        details={k: str(v) for k, v in details.items() if v},
        tags=[SHOPIFY_TAG[kind]],
        raw=payload,
    )


SAMPLES["shopify"] = {"_topic": "orders/create", "id": "5550000{n}", "name": "#TEST{n}", "order_number": 9000, "email": "", "currency": "INR",
                      "total_price": "2499.00", "financial_status": "paid",
                      "customer": {"first_name": "Test", "last_name": "Shopper", "phone": "+919876540{n:03d}"},
                      "shipping_address": {"address1": "12 Anna Salai", "city": "Chennai", "province": "Tamil Nadu", "zip": "600002"},
                      "line_items": [{"title": "Cotton Saree", "quantity": 1}]}

SAMPLES["indiamart"] = {
    "UNIQUE_QUERY_ID": "IMTEST{n}", "QUERY_TYPE": "W", "QUERY_TIME": "2026-12-09 11:42:10", "SENDER_NAME": "Test Buyer",
    "SENDER_MOBILE": "+91-9876511{n:03d}", "SENDER_EMAIL": "", "SUBJECT": "Requirement for Industrial Chairs",
    "SENDER_COMPANY": "Test Traders", "SENDER_CITY": "Coimbatore", "SENDER_STATE": "Tamil Nadu", "SENDER_PINCODE": "641001",
    "QUERY_PRODUCT_NAME": "Industrial Chairs", "QUERY_MESSAGE": "I want 50 chairs.<br>Please send the price.",
}

READERS = {"justdial": justdial, "indiamart": indiamart, "google_sheets": google_sheets, "meta": meta_lead, "shopify": shopify}
