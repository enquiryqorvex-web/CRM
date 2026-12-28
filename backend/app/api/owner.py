"""Owner portal: the Qorvex platform owner manages every company (create, suspend, wallet, users).

Owner accounts live in their own table and use their own token type, so a CRM user token can
never reach these endpoints and an owner token can never act inside a company's CRM.
Create the first owner with:  python -m app.create_owner --email you@example.com --name "Your Name"
"""

from __future__ import annotations

from datetime import datetime, timedelta
from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Query, status
from fastapi.security import HTTPAuthorizationCredentials
from pydantic import BaseModel, EmailStr, Field
from sqlalchemy import func, select

from app.ai import billing
from app.core.database import utcnow
from app.core.security import create_access_token, decode_access_token, hash_password, verify_password
from app.deps import DB, bearer
from app.models import AiUsage, Lead, Organization, PlatformOwner, Role, User, WalletTxn
from app.modules import KEYS as MODULE_KEYS, MODULES, clean as clean_modules, enabled as enabled_modules

router = APIRouter(prefix="/api/owner", tags=["owner"])

OWNER_TOKEN_MINUTES = 12 * 60  # owners re-login twice a day; their token is powerful
MAX_WALLET_CHANGE = 10_000_000


def get_owner(db: DB, creds: Annotated[HTTPAuthorizationCredentials | None, Depends(bearer)]) -> PlatformOwner:
    owner_id = decode_access_token(creds.credentials, kind="owner") if creds else None
    owner = db.get(PlatformOwner, owner_id) if owner_id else None
    if not owner or not owner.is_active:
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "Owner login required")
    return owner


Owner = Annotated[PlatformOwner, Depends(get_owner)]


# ---------------------------------------------------------------- schemas
class OwnerLoginIn(BaseModel):
    email: EmailStr
    password: str


class OwnerOut(BaseModel):
    id: int
    name: str
    email: str


class OwnerToken(BaseModel):
    access_token: str
    owner: OwnerOut


class OrgRow(BaseModel):
    id: int
    name: str
    industry: str | None
    timezone: str
    is_active: bool
    wallet_balance: float
    signup_source: str
    created_at: datetime
    users: int
    active_users: int
    leads: int
    admin_email: str | None
    modules: list[str]  # switched on for this company (all of them unless the owner limited it)
    all_modules: bool


class OrgCreate(BaseModel):
    name: str = Field(min_length=2, max_length=200)
    industry: str | None = Field(None, max_length=100)
    timezone: str = "Asia/Kolkata"
    opening_credits: float = Field(0, ge=0, le=MAX_WALLET_CHANGE)
    admin_name: str = Field(min_length=1, max_length=120)
    admin_email: EmailStr
    admin_password: str = Field(min_length=8, max_length=128)
    modules: list[str] | None = None  # None = everything


class OrgUpdate(BaseModel):
    name: str | None = Field(None, min_length=2, max_length=200)
    industry: str | None = Field(None, max_length=100)
    is_active: bool | None = None
    modules: list[str] | None = None  # send null to give everything back


class WalletIn(BaseModel):
    amount: float = Field(description="Positive to add credits, negative to deduct.")
    reason: str = Field(min_length=2, max_length=300)


class TxnOut(BaseModel):
    id: int
    amount: float
    balance_after: float
    reason: str
    owner_name: str | None
    created_at: datetime


class OrgUserOut(BaseModel):
    id: int
    name: str
    email: str
    phone: str | None
    role: Role
    is_active: bool
    created_at: datetime


class OrgUserCreate(BaseModel):
    name: str = Field(min_length=1, max_length=120)
    email: EmailStr
    phone: str | None = Field(None, max_length=20)
    role: Role = Role.rep
    password: str = Field(min_length=8, max_length=128)


class OrgUserUpdate(BaseModel):
    role: Role | None = None
    is_active: bool | None = None
    password: str | None = Field(None, min_length=8, max_length=128)


# ---------------------------------------------------------------- helpers
def _org(db: DB, org_id: int) -> Organization:
    org = db.get(Organization, org_id)
    if not org:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Company not found")
    return org


def _modules(keys: list[str] | None) -> list[str] | None:
    """Stored list: None when every module is on (so new modules reach the company too)."""
    keys = clean_modules(keys)
    return None if keys is None or set(keys) == set(MODULE_KEYS) else keys


def _email_free(db: DB, email: str) -> None:
    if db.scalar(select(User.id).where(func.lower(User.email) == email.lower())):
        raise HTTPException(status.HTTP_409_CONFLICT, f"{email} is already used by another user")


def _rows(db: DB, orgs: list[Organization]) -> list[OrgRow]:
    ids = [o.id for o in orgs]
    if not ids:
        return []
    users = dict(db.execute(select(User.org_id, func.count()).where(User.org_id.in_(ids)).group_by(User.org_id)).all())
    active = dict(
        db.execute(select(User.org_id, func.count()).where(User.org_id.in_(ids), User.is_active.is_(True)).group_by(User.org_id)).all()
    )
    leads = dict(db.execute(select(Lead.org_id, func.count()).where(Lead.org_id.in_(ids)).group_by(Lead.org_id)).all())
    admins: dict[int, str] = {}
    for org_id, email in db.execute(select(User.org_id, User.email).where(User.org_id.in_(ids), User.role == Role.admin).order_by(User.id)):
        admins.setdefault(org_id, email)
    return [
        OrgRow(
            id=o.id, name=o.name, industry=o.industry, timezone=o.timezone, is_active=o.is_active,
            wallet_balance=round(o.wallet_balance or 0, 2), signup_source=o.signup_source or "owner", created_at=o.created_at,
            users=users.get(o.id, 0), active_users=active.get(o.id, 0), leads=leads.get(o.id, 0), admin_email=admins.get(o.id),
            modules=enabled_modules(o), all_modules=o.modules is None,
        )
        for o in orgs
    ]


def _wallet(db: DB, org: Organization, amount: float, reason: str, owner: PlatformOwner | None) -> WalletTxn:
    amount = round(amount, 2)
    if amount == 0 or abs(amount) > MAX_WALLET_CHANGE:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "Amount must be non-zero and at most 1,00,00,000")
    new_balance = round((org.wallet_balance or 0) + amount, 2)
    if new_balance < 0:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, f"Not enough credits: balance is {org.wallet_balance or 0:g}")
    org.wallet_balance = new_balance
    txn = WalletTxn(org_id=org.id, amount=amount, balance_after=new_balance, reason=reason.strip(), owner_id=owner.id if owner else None)
    db.add(txn)
    return txn


# ---------------------------------------------------------------- auth
@router.post("/login", response_model=OwnerToken)
def owner_login(body: OwnerLoginIn, db: DB):
    owner = db.scalar(select(PlatformOwner).where(func.lower(PlatformOwner.email) == body.email.lower()))
    if not owner or not owner.is_active or not verify_password(body.password, owner.password_hash):
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "Invalid owner email or password")
    token = create_access_token(owner.id, kind="owner", minutes=OWNER_TOKEN_MINUTES)
    return OwnerToken(access_token=token, owner=OwnerOut(id=owner.id, name=owner.name, email=owner.email))


@router.get("/me", response_model=OwnerOut)
def owner_me(owner: Owner):
    return OwnerOut(id=owner.id, name=owner.name, email=owner.email)


# ---------------------------------------------------------------- companies
@router.get("/stats")
def stats(db: DB, _: Owner):
    return {
        "companies": db.scalar(select(func.count()).select_from(Organization)) or 0,
        "active_companies": db.scalar(select(func.count()).select_from(Organization).where(Organization.is_active.is_(True))) or 0,
        "users": db.scalar(select(func.count()).select_from(User)) or 0,
        "leads": db.scalar(select(func.count()).select_from(Lead)) or 0,
        "wallet_total": round(db.scalar(select(func.coalesce(func.sum(Organization.wallet_balance), 0))) or 0, 2),
    }


@router.get("/orgs", response_model=list[OrgRow])
def list_orgs(db: DB, _: Owner, q: str | None = Query(None, max_length=100)):
    stmt = select(Organization).order_by(Organization.created_at.desc(), Organization.id.desc())
    if q and q.strip():
        stmt = stmt.where(Organization.name.ilike(f"%{q.strip()}%"))
    return _rows(db, list(db.scalars(stmt)))


@router.post("/orgs", response_model=OrgRow, status_code=201)
def create_org(body: OrgCreate, db: DB, owner: Owner):
    _email_free(db, body.admin_email)
    org = Organization(name=body.name.strip(), industry=(body.industry or "").strip() or None, timezone=body.timezone, signup_source="owner",
                       modules=_modules(body.modules))
    db.add(org)
    db.flush()
    db.add(User(org_id=org.id, name=body.admin_name.strip(), email=body.admin_email.lower(), role=Role.admin,
                password_hash=hash_password(body.admin_password)))
    if body.opening_credits:
        _wallet(db, org, body.opening_credits, "Opening credits", owner)
    db.commit()
    return _rows(db, [org])[0]


@router.get("/orgs/{org_id}", response_model=OrgRow)
def get_org(org_id: int, db: DB, _: Owner):
    return _rows(db, [_org(db, org_id)])[0]


@router.patch("/orgs/{org_id}", response_model=OrgRow)
def update_org(org_id: int, body: OrgUpdate, db: DB, _: Owner):
    org = _org(db, org_id)
    if body.name is not None:
        org.name = body.name.strip()
    if "industry" in body.model_fields_set:
        org.industry = (body.industry or "").strip() or None
    if body.is_active is not None:
        org.is_active = body.is_active
    if "modules" in body.model_fields_set:
        org.modules = _modules(body.modules)
    db.commit()
    return _rows(db, [org])[0]


@router.get("/modules")
def module_catalog(_: Owner):
    """The parts of Qorvex the owner can switch on or off for each company."""
    return MODULES


# ---------------------------------------------------------------- wallet
@router.post("/orgs/{org_id}/wallet", response_model=TxnOut, status_code=201)
def adjust_wallet(org_id: int, body: WalletIn, db: DB, owner: Owner):
    org = _org(db, org_id)
    txn = _wallet(db, org, body.amount, body.reason, owner)
    db.commit()
    return TxnOut(id=txn.id, amount=txn.amount, balance_after=txn.balance_after, reason=txn.reason, owner_name=owner.name, created_at=txn.created_at)


@router.get("/orgs/{org_id}/wallet", response_model=list[TxnOut])
def wallet_history(org_id: int, db: DB, _: Owner, limit: int = Query(100, le=500)):
    _org(db, org_id)
    rows = db.scalars(select(WalletTxn).where(WalletTxn.org_id == org_id).order_by(WalletTxn.created_at.desc(), WalletTxn.id.desc()).limit(limit))
    return [
        TxnOut(id=t.id, amount=t.amount, balance_after=t.balance_after, reason=t.reason, owner_name=t.owner.name if t.owner else None, created_at=t.created_at)
        for t in rows
    ]


# ---------------------------------------------------------------- users
def _user_out(u: User) -> OrgUserOut:
    return OrgUserOut(id=u.id, name=u.name, email=u.email, phone=u.phone, role=Role(u.role), is_active=u.is_active, created_at=u.created_at)


@router.get("/orgs/{org_id}/users", response_model=list[OrgUserOut])
def org_users(org_id: int, db: DB, _: Owner):
    _org(db, org_id)
    return [_user_out(u) for u in db.scalars(select(User).where(User.org_id == org_id).order_by(User.role, User.name))]


@router.post("/orgs/{org_id}/users", response_model=OrgUserOut, status_code=201)
def create_org_user(org_id: int, body: OrgUserCreate, db: DB, _: Owner):
    _org(db, org_id)
    _email_free(db, body.email)
    u = User(org_id=org_id, name=body.name.strip(), email=body.email.lower(), phone=body.phone or None, role=body.role,
             password_hash=hash_password(body.password))
    db.add(u)
    db.commit()
    db.refresh(u)
    return _user_out(u)


@router.patch("/orgs/{org_id}/users/{user_id}", response_model=OrgUserOut)
def update_org_user(org_id: int, user_id: int, body: OrgUserUpdate, db: DB, _: Owner):
    u = db.get(User, user_id)
    if not u or u.org_id != org_id:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "User not found in this company")
    removing_admin = u.role == Role.admin and u.is_active and (
        (body.role is not None and body.role != Role.admin) or body.is_active is False
    )
    if removing_admin:
        other_admins = db.scalar(
            select(func.count()).select_from(User)
            .where(User.org_id == org_id, User.role == Role.admin, User.is_active.is_(True), User.id != u.id)
        )
        if not other_admins:
            raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "A company needs at least one active admin. Add another admin first.")
    if body.role is not None:
        u.role = body.role
    if body.is_active is not None:
        u.is_active = body.is_active
    if body.password:
        u.password_hash = hash_password(body.password)
    db.commit()
    return _user_out(u)


# ---------------------------------------------------------------- owners (manage portal logins)
class OwnerRow(BaseModel):
    id: int
    name: str
    email: str
    is_active: bool
    created_at: datetime


class OwnerCreate(BaseModel):
    name: str = Field(min_length=1, max_length=120)
    email: EmailStr
    password: str = Field(min_length=8, max_length=128)


class OwnerUpdate(BaseModel):
    name: str | None = Field(None, min_length=1, max_length=120)
    email: EmailStr | None = None
    is_active: bool | None = None
    password: str | None = Field(None, min_length=8, max_length=128)


class PasswordChange(BaseModel):
    current_password: str
    new_password: str = Field(min_length=8, max_length=128)


def _owner_row(o: PlatformOwner) -> OwnerRow:
    return OwnerRow(id=o.id, name=o.name, email=o.email, is_active=o.is_active, created_at=o.created_at)


def _owner_email_free(db: DB, email: str, except_id: int | None = None) -> None:
    q = select(PlatformOwner.id).where(func.lower(PlatformOwner.email) == email.lower())
    if except_id:
        q = q.where(PlatformOwner.id != except_id)
    if db.scalar(q):
        raise HTTPException(status.HTTP_409_CONFLICT, f"{email} is already an owner login")


@router.post("/me/password", status_code=204)
def change_my_password(body: PasswordChange, db: DB, owner: Owner):
    if not verify_password(body.current_password, owner.password_hash):
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "Current password is wrong")
    owner.password_hash = hash_password(body.new_password)
    db.commit()


@router.get("/owners", response_model=list[OwnerRow])
def list_owners(db: DB, _: Owner):
    return [_owner_row(o) for o in db.scalars(select(PlatformOwner).order_by(PlatformOwner.id))]


@router.post("/owners", response_model=OwnerRow, status_code=201)
def create_owner(body: OwnerCreate, db: DB, _: Owner):
    _owner_email_free(db, body.email)
    o = PlatformOwner(name=body.name.strip(), email=body.email.lower(), password_hash=hash_password(body.password))
    db.add(o)
    db.commit()
    db.refresh(o)
    return _owner_row(o)


@router.patch("/owners/{owner_id}", response_model=OwnerRow)
def update_owner(owner_id: int, body: OwnerUpdate, db: DB, me: Owner):
    o = db.get(PlatformOwner, owner_id)
    if not o:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Owner not found")
    if body.is_active is False:
        if o.id == me.id:
            raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "You can't deactivate your own login")
    if body.email is not None:
        _owner_email_free(db, body.email, except_id=o.id)
        o.email = body.email.lower()
    if body.name is not None:
        o.name = body.name.strip()
    if body.is_active is not None:
        o.is_active = body.is_active
    if body.password:
        o.password_hash = hash_password(body.password)
    db.commit()
    return _owner_row(o)


# ---------------------------------------------------------------- AI spend & price list
class AiAction(BaseModel):
    key: str
    label: str
    unit: str
    price: float
    typical_cost: float


class AiSettingsOut(BaseModel):
    charge_wallet: bool
    usd_inr: float
    low_balance_alert: float
    actions: list[AiAction]
    model_prices: dict[str, list[float]]


class AiSettingsIn(BaseModel):
    charge_wallet: bool | None = None
    usd_inr: float | None = Field(None, ge=50, le=200)
    low_balance_alert: float | None = Field(None, ge=0, le=100_000)
    prices: dict[str, float] | None = None
    model_prices: dict[str, list[float]] | None = None


def _ai_settings_out(s: dict) -> AiSettingsOut:
    return AiSettingsOut(
        charge_wallet=s["charge_wallet"], usd_inr=s["usd_inr"], low_balance_alert=s["low_balance_alert"], model_prices=s["model_prices"],
        actions=[AiAction(key=k, label=v[0], unit=v[1], price=s["prices"][k], typical_cost=v[3]) for k, v in billing.ACTIONS.items()],
    )


@router.get("/ai/settings", response_model=AiSettingsOut)
def ai_settings(db: DB, _: Owner):
    return _ai_settings_out(billing.load_settings(db))


@router.put("/ai/settings", response_model=AiSettingsOut)
def save_ai_settings(body: AiSettingsIn, db: DB, _: Owner):
    data = body.model_dump(exclude_none=True)
    if "prices" in data:
        bad = [k for k, v in data["prices"].items() if k not in billing.ACTIONS or not 0 <= v <= 1000]
        if bad:
            raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, f"Prices must be ₹0–1000 for known AI actions ({', '.join(bad)})")
        data["prices"] = {**billing.load_settings(db)["prices"], **{k: round(v, 2) for k, v in data["prices"].items()}}
    if "model_prices" in data:
        for m, p in data["model_prices"].items():
            if len(p) != 2 or not all(0 <= x <= 1000 for x in p) or not m.strip():
                raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, f"Model price for '{m}' must be [input, output] USD per 1M tokens")
    return _ai_settings_out(billing.save_settings(db, data))


def _since(days: int):
    return utcnow() - timedelta(days=days)


def _agg(rows) -> dict:
    return {"qty": round(rows[0] or 0, 2), "charged": round(rows[1] or 0, 2), "cost": round(rows[2] or 0, 2)}


@router.get("/ai/spend")
def ai_spend(db: DB, _: Owner, days: int = Query(30, ge=1, le=365)):
    """AI Spend: what companies were charged for AI vs what Gemini cost us, per action, per company and per day."""
    since = _since(days)
    cols = (func.sum(AiUsage.units), func.sum(AiUsage.charged), func.sum(AiUsage.cost))
    base = select(*cols).where(AiUsage.created_at >= since)
    tot = _agg(db.execute(base).one())
    by_action = []
    for key, qty, charged, cost in db.execute(
        select(AiUsage.action, *cols).where(AiUsage.created_at >= since).group_by(AiUsage.action)
    ).all():
        a = _agg((qty, charged, cost))
        label, unit = billing.ACTIONS.get(key, (key, "use"))[:2]
        by_action.append({"key": key, "label": label, "unit": unit, **a, "profit": round(a["charged"] - a["cost"], 2),
                          "avg_cost": round(a["cost"] / a["qty"], 3) if a["qty"] else 0})
    by_action.sort(key=lambda x: -x["cost"])
    s = billing.load_settings(db)
    by_company = []
    rows = db.execute(
        select(Organization.id, Organization.name, Organization.wallet_balance, *cols)
        .join(AiUsage, AiUsage.org_id == Organization.id).where(AiUsage.created_at >= since).group_by(Organization.id)
    ).all()
    for oid, name, bal, qty, charged, cost in rows:
        a = _agg((qty, charged, cost))
        by_company.append({"org_id": oid, "name": name, "wallet_balance": round(bal or 0, 2), **a, "profit": round(a["charged"] - a["cost"], 2),
                           "low_balance": (bal or 0) < s["low_balance_alert"]})
    by_company.sort(key=lambda x: -x["charged"] - x["cost"])
    daily: dict[str, dict] = {}
    for created, charged, cost in db.execute(select(AiUsage.created_at, AiUsage.charged, AiUsage.cost).where(AiUsage.created_at >= since)):
        d = daily.setdefault(created.date().isoformat(), {"date": created.date().isoformat(), "charged": 0.0, "cost": 0.0})
        d["charged"] += charged or 0
        d["cost"] += cost or 0
    return {
        "days": days, "charge_wallet": s["charge_wallet"],
        "totals": {**tot, "profit": round(tot["charged"] - tot["cost"], 2), "companies": len(by_company),
                   "failed_cost": round(db.scalar(select(func.sum(AiUsage.cost)).where(AiUsage.created_at >= since, AiUsage.status == "failed")) or 0, 2)},
        "by_action": by_action, "by_company": by_company,
        "daily": [{**d, "charged": round(d["charged"], 2), "cost": round(d["cost"], 2)} for d in sorted(daily.values(), key=lambda x: x["date"])],
    }


@router.get("/orgs/{org_id}/ai")
def org_ai_spend(org_id: int, db: DB, _: Owner, days: int = Query(30, ge=1, le=365)):
    """One company's AI usage: per action totals and the latest AI actions."""
    _org(db, org_id)
    since = _since(days)
    cols = (func.sum(AiUsage.units), func.sum(AiUsage.charged), func.sum(AiUsage.cost))
    by_action = []
    for key, qty, charged, cost in db.execute(
        select(AiUsage.action, *cols).where(AiUsage.org_id == org_id, AiUsage.created_at >= since).group_by(AiUsage.action)
    ).all():
        a = _agg((qty, charged, cost))
        label, unit = billing.ACTIONS.get(key, (key, "use"))[:2]
        by_action.append({"key": key, "label": label, "unit": unit, **a, "profit": round(a["charged"] - a["cost"], 2)})
    by_action.sort(key=lambda x: -x["charged"] - x["cost"])
    recent = db.scalars(select(AiUsage).where(AiUsage.org_id == org_id).order_by(AiUsage.created_at.desc(), AiUsage.id.desc()).limit(50))
    return {
        "by_action": by_action,
        "recent": [{"id": u.id, "action": u.action, "label": billing.label(u.action), "units": u.units, "charged": u.charged, "cost": round(u.cost, 4),
                    "tokens": u.input_tokens + u.output_tokens, "model": u.model, "status": u.status, "created_at": u.created_at} for u in recent],
    }
