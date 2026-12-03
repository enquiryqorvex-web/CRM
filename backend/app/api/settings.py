"""Company settings: the extra lead details each business captures."""

from fastapi import APIRouter, HTTPException, status
from pydantic import BaseModel

from app.deps import DB, CurrentUser, Manager
from app.lead_fields import MAX_FIELDS, PRESETS, GENERIC, clean, fields_for
from app.schemas import LeadFieldDef

router = APIRouter(prefix="/api/settings", tags=["settings"])


class LeadFieldsOut(BaseModel):
    industry: str | None
    is_custom: bool  # False = still using the industry preset
    fields: list[LeadFieldDef]
    presets: dict[str, list[LeadFieldDef]]


def _out(org) -> LeadFieldsOut:
    return LeadFieldsOut(
        industry=org.industry,
        is_custom=org.lead_fields is not None,
        fields=fields_for(org),
        presets={**{k: clean(v) for k, v in PRESETS.items()}, "Other / General": clean(GENERIC)},
    )


@router.get("/lead-fields", response_model=LeadFieldsOut)
def get_lead_fields(user: CurrentUser):
    return _out(user.org)


@router.put("/lead-fields", response_model=LeadFieldsOut)
def save_lead_fields(body: list[LeadFieldDef], db: DB, user: Manager):
    if len(body) > MAX_FIELDS:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, f"At most {MAX_FIELDS} fields")
    keys, labels = set(), set()
    fields = []
    for f in body:
        label = f.label.strip()
        if f.key in keys or label.lower() in labels:
            raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, f"'{label}' is listed twice")
        options = [o.strip()[:60] for o in f.options if o.strip()] if f.type == "select" else []
        if f.type == "select" and not options:
            raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, f"Add at least one option for '{label}'")
        keys.add(f.key)
        labels.add(label.lower())
        fields.append({"key": f.key, "label": label, "type": f.type, "options": list(dict.fromkeys(options))})
    # Removing a field only hides it from forms; values already saved on leads stay.
    user.org.lead_fields = fields
    db.commit()
    return _out(user.org)


@router.delete("/lead-fields", response_model=LeadFieldsOut)
def reset_lead_fields(db: DB, user: Manager):
    """Go back to the industry preset."""
    user.org.lead_fields = None
    db.commit()
    return _out(user.org)
