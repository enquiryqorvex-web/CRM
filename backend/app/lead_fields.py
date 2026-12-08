"""Custom lead fields: every business captures different details about a lead.

A company keeps its own list of extra fields (Organization.lead_fields). Until an admin edits it,
the list comes from a preset for the company's industry. Values live on Lead.custom_fields as
{field key: text}. Excel columns the importer doesn't know are kept as custom fields too, so
no data from a customer's sheet is ever dropped.
"""

import re

FIELD_TYPES = ("text", "number", "date", "select")
MAX_FIELDS = 40

# Presets per industry. `samples` only feeds the sample Excel sheet; it is not stored on the org.
PRESETS: dict[str, list[dict]] = {
    "Real Estate": [
        {"key": "property_type", "label": "Property Type", "type": "select", "options": ["Flat", "Villa", "Plot", "Independent House", "Commercial"]},
        {"key": "bhk", "label": "BHK", "type": "select", "options": ["1 BHK", "2 BHK", "3 BHK", "4+ BHK"]},
        {"key": "preferred_location", "label": "Preferred Location", "type": "text", "samples": ["OMR", "Velachery", "Tambaram"]},
        {"key": "purpose", "label": "Purpose", "type": "select", "options": ["Own use", "Investment"]},
        {"key": "loan_needed", "label": "Home Loan Needed", "type": "select", "options": ["Yes", "No", "Not sure"]},
        {"key": "site_visit_date", "label": "Site Visit Date", "type": "date"},
    ],
    "IT Services / Software": [
        {"key": "service", "label": "Service Needed", "type": "select", "options": ["Website", "Mobile App", "CRM / ERP", "Digital Marketing", "Custom Software", "Cloud / Hosting"]},
        {"key": "team_size", "label": "Company Size", "type": "select", "options": ["1-10", "11-50", "51-200", "200+"]},
        {"key": "timeline", "label": "Timeline", "type": "select", "options": ["Immediately", "Within 1 month", "1-3 months", "Just exploring"]},
        {"key": "current_system", "label": "Current System", "type": "text", "samples": ["Excel", "Tally", "None"]},
        {"key": "decision_maker", "label": "Decision Maker", "type": "text", "samples": ["Owner", "CTO", "Operations head"]},
        {"key": "demo_date", "label": "Demo Date", "type": "date"},
    ],
    "Education": [
        {"key": "course", "label": "Course Interested", "type": "text", "samples": ["Data Science", "Full Stack", "NEET Coaching"]},
        {"key": "qualification", "label": "Qualification", "type": "select", "options": ["12th", "Diploma", "UG", "PG", "Working"]},
        {"key": "mode", "label": "Mode", "type": "select", "options": ["Online", "Offline", "Hybrid"]},
        {"key": "batch", "label": "Preferred Batch", "type": "select", "options": ["Weekday", "Weekend", "Evening"]},
        {"key": "parent_phone", "label": "Parent Phone", "type": "text"},
        {"key": "counselling_date", "label": "Counselling Date", "type": "date"},
    ],
    "Insurance / Finance": [
        {"key": "product", "label": "Product", "type": "select", "options": ["Health", "Life / Term", "Motor", "Home Loan", "Personal Loan", "Mutual Fund"]},
        {"key": "age", "label": "Age", "type": "number", "samples": ["32", "45", "28"]},
        {"key": "monthly_income", "label": "Monthly Income", "type": "number", "samples": ["60000", "120000", "45000"]},
        {"key": "existing_policy", "label": "Existing Policy", "type": "select", "options": ["Yes", "No"]},
        {"key": "sum_assured", "label": "Cover / Loan Amount", "type": "text", "samples": ["10 L", "1 Cr", "25 L"]},
        {"key": "renewal_date", "label": "Renewal Date", "type": "date"},
    ],
    "Healthcare": [
        {"key": "treatment", "label": "Treatment / Service", "type": "text", "samples": ["Dental implant", "Full body checkup", "Knee surgery"]},
        {"key": "patient_age", "label": "Patient Age", "type": "number", "samples": ["54", "30", "67"]},
        {"key": "doctor", "label": "Preferred Doctor", "type": "text"},
        {"key": "insurance", "label": "Insurance", "type": "select", "options": ["Yes", "No"]},
        {"key": "appointment_date", "label": "Appointment Date", "type": "date"},
    ],
    "Automobile": [
        {"key": "model", "label": "Model Interested", "type": "text", "samples": ["Creta", "Nexon EV", "Swift"]},
        {"key": "variant", "label": "Variant / Fuel", "type": "select", "options": ["Petrol", "Diesel", "CNG", "EV"]},
        {"key": "purchase_type", "label": "Purchase Type", "type": "select", "options": ["Cash", "Loan", "Exchange"]},
        {"key": "exchange_vehicle", "label": "Exchange Vehicle", "type": "text"},
        {"key": "test_drive_date", "label": "Test Drive Date", "type": "date"},
    ],
    "Retail": [
        {"key": "product_category", "label": "Product Category", "type": "text", "samples": ["Furniture", "Electronics", "Apparel"]},
        {"key": "quantity", "label": "Quantity", "type": "number", "samples": ["10", "250", "1"]},
        {"key": "customer_type", "label": "Customer Type", "type": "select", "options": ["Retail", "Wholesale", "Distributor"]},
        {"key": "delivery_location", "label": "Delivery Location", "type": "text"},
        {"key": "expected_purchase", "label": "Expected Purchase Date", "type": "date"},
    ],
}
GENERIC = [
    {"key": "product_service", "label": "Product / Service", "type": "text", "samples": ["Annual maintenance", "Bulk order", "Consultation"]},
    {"key": "decision_maker", "label": "Decision Maker", "type": "text"},
    {"key": "timeline", "label": "Timeline", "type": "select", "options": ["Immediately", "Within 1 month", "1-3 months", "Just exploring"]},
    {"key": "meeting_date", "label": "Meeting Date", "type": "date"},
]


def clean(fields: list[dict]) -> list[dict]:
    """Strip preset-only keys so what we store/return is just the definition."""
    return [{k: f[k] for k in ("key", "label", "type", "options") if k in f} | {"options": f.get("options", [])} for f in fields]


def preset_for(industry: str | None) -> list[dict]:
    return PRESETS.get(industry or "", GENERIC)


def fields_for(org) -> list[dict]:
    """The company's field list: its own if an admin saved one, else the industry preset."""
    return org.lead_fields if org.lead_fields is not None else clean(preset_for(org.industry))


def slug(label: str) -> str:
    s = re.sub(r"[^a-z0-9]+", "_", str(label).strip().lower()).strip("_")
    return (s or "field")[:40]


# Sheet columns that carry no lead information.
IGNORED_COLUMNS = {"s no", "sno", "s.no", "sl no", "sl.no", "serial no", "serial number", "#", "no", "id", "sr no", "sr.no"}


def facts(lead, fields: list[dict]) -> str:
    """'Label: value' lines for AI prompts."""
    vals = lead.custom_fields or {}
    labels = {f["key"]: f["label"] for f in fields}
    lines = [f"{labels.get(k, k.replace('_', ' ').title())}: {v}" for k, v in vals.items() if v not in (None, "")]
    return "; ".join(lines)


def lead_details(lead) -> str:
    """The lead's custom details as one prompt line, labelled with the company's field names."""
    if not lead.custom_fields:
        return ""
    from sqlalchemy.orm import object_session

    from app.models import Organization

    sess = object_session(lead)
    org = sess.get(Organization, lead.org_id) if sess else None
    text = facts(lead, fields_for(org) if org else [])
    return f"Other lead details: {text}" if text else ""


# ---------------------------------------------------------------- AI fill from calls
# Built-in lead columns the call AI may fill (key -> label, max length). Requirement and budget
# keep their own dedicated insight fields, so they are not listed here.
CALL_CORE_FIELDS = {"name": ("Name", 200), "email": ("Email", 255), "company": ("Company", 200), "city": ("City", 100)}
CALL_EDITABLE_CORE = {**CALL_CORE_FIELDS, "requirement": ("Requirement", 2000), "budget": ("Budget", 100)}


def call_fields(lead, org) -> list[dict]:
    """Fields the call AI may suggest values for, with their current values. Custom keys are 'cf:<key>'."""
    out = [{"key": k, "label": lbl, "type": "text", "options": [], "current": getattr(lead, k) or ""} for k, (lbl, _) in CALL_CORE_FIELDS.items()]
    vals = lead.custom_fields or {}
    for f in fields_for(org) if org else []:
        out.append({"key": f"cf:{f['key']}", "label": f["label"], "type": f.get("type", "text"), "options": f.get("options") or [], "current": vals.get(f["key"], "")})
    return out


def normalize_value(field: dict, value) -> str | None:
    """Clean a value for a field; None if it isn't valid for the field's type."""
    v = str(value or "").strip()
    if not v:
        return None
    t = field.get("type", "text")
    if t == "select":
        return next((o for o in field.get("options") or [] if o.lower() == v.lower()), None)
    if t == "number":
        n = re.sub(r"[,\s₹]", "", v)
        return n if re.fullmatch(r"-?\d+(\.\d+)?", n) else None
    if t == "date":
        from datetime import date

        try:
            return date.fromisoformat(v[:10]).isoformat()
        except ValueError:
            return None
    if field["key"] == "email":
        return v.lower() if re.fullmatch(r"[^@\s]+@[^@\s]+\.[^@\s]+", v) else None
    return v[:1000]
