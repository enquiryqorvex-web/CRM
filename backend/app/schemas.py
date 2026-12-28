from datetime import date, datetime
from typing import Literal

from pydantic import BaseModel, ConfigDict, EmailStr, Field

from app.models import ActivityType, CallOutcome, Role, Stage

Temperature = Literal["hot", "warm", "cold"]


class ORM(BaseModel):
    model_config = ConfigDict(from_attributes=True)


# ---------- Auth / users ----------
class LoginIn(BaseModel):
    email: EmailStr
    password: str


class UserOut(ORM):
    id: int
    name: str
    email: str
    phone: str | None
    role: Role
    is_active: bool


class LeadFieldDef(BaseModel):
    key: str = Field(min_length=1, max_length=40, pattern=r"^[a-z0-9_]+$")
    label: str = Field(min_length=1, max_length=60)
    type: Literal["text", "number", "date", "select"] = "text"
    options: list[str] = []


class OrgOut(ORM):
    id: int
    name: str
    industry: str | None
    timezone: str
    wallet_balance: float = 0
    lead_field_defs: list[LeadFieldDef] = []
    enabled_modules: list[str] = []


class MeOut(UserOut):
    org: OrgOut


class TokenOut(BaseModel):
    access_token: str
    token_type: str = "bearer"
    user: MeOut


class SignupIn(BaseModel):
    org_name: str = Field(min_length=2, max_length=200)
    industry: str | None = Field(None, max_length=100)
    name: str = Field(min_length=1, max_length=120)
    email: EmailStr
    phone: str | None = Field(None, max_length=20)
    password: str = Field(min_length=8, max_length=128)


class UserCreate(BaseModel):
    name: str = Field(min_length=1, max_length=120)
    email: EmailStr
    phone: str | None = None
    password: str = Field(min_length=8)
    role: Role = Role.rep


# ---------- Leads ----------
class LeadBase(BaseModel):
    name: str = Field(min_length=1, max_length=200)
    phone: str | None = None
    email: EmailStr | None = None
    company: str | None = None
    city: str | None = None
    source: str | None = None
    deal_value: float = 0
    requirement: str | None = None
    budget: str | None = None
    temperature: Temperature | None = None
    tags: list[str] = []
    custom_fields: dict[str, str | None] = {}
    expected_close_on: date | None = None


class LeadCreate(LeadBase):
    owner_id: int | None = None
    stage: Stage = Stage.new
    next_followup_at: datetime | None = None


class LeadUpdate(BaseModel):
    name: str | None = None
    phone: str | None = None
    email: EmailStr | None = None
    company: str | None = None
    city: str | None = None
    source: str | None = None
    deal_value: float | None = None
    requirement: str | None = None
    budget: str | None = None
    temperature: Temperature | None = None
    tags: list[str] | None = None
    custom_fields: dict[str, str | None] | None = None
    owner_id: int | None = None
    stage: Stage | None = None
    lost_reason: str | None = None
    next_followup_at: datetime | None = None
    expected_close_on: date | None = None


class LeadOut(ORM):
    id: int
    name: str
    phone: str | None
    email: str | None
    company: str | None
    city: str | None
    source: str | None
    stage: Stage
    deal_value: float
    score: int
    requirement: str | None
    budget: str | None
    temperature: str | None = None
    lost_reason: str | None
    tags: list[str]
    custom_fields: dict[str, str | None] | None = None
    owner_id: int | None
    owner_name: str | None = None
    next_followup_at: datetime | None
    expected_close_on: date | None = None
    last_contacted_at: datetime | None
    created_at: datetime
    updated_at: datetime


class LeadPage(BaseModel):
    items: list[LeadOut]
    total: int
    page: int
    page_size: int


# ---------- Activities ----------
class ActivityCreate(BaseModel):
    type: ActivityType = ActivityType.call
    outcome: CallOutcome | None = None
    duration_sec: int | None = Field(default=None, ge=0)
    content: str | None = None
    # Optional "update the lead in the same step" fields — this is what makes logging a call 2 taps.
    new_stage: Stage | None = None
    lost_reason: str | None = None
    next_followup_at: datetime | None = None


class ActivityOut(ORM):
    id: int
    lead_id: int
    user_id: int | None
    user_name: str | None = None
    type: ActivityType
    outcome: CallOutcome | None
    duration_sec: int | None
    content: str | None
    created_at: datetime


# ---------- Tasks ----------
class TaskCreate(BaseModel):
    title: str = Field(min_length=1, max_length=300)
    due_at: datetime
    lead_id: int | None = None
    assignee_id: int | None = None


class TaskUpdate(BaseModel):
    title: str | None = None
    due_at: datetime | None = None
    done: bool | None = None


class TaskOut(ORM):
    id: int
    title: str
    due_at: datetime
    done: bool
    done_at: datetime | None
    lead_id: int | None
    lead_name: str | None = None
    lead_phone: str | None = None
    assignee_id: int
    assignee_name: str | None = None


# ---------- Queue ----------
class QueueItem(BaseModel):
    lead: LeadOut
    reason: str
    urgency: str  # overdue | today | new


class AtRiskItem(BaseModel):
    lead: LeadOut
    kind: str  # missed | no_next_step | quiet | not_reachable | bad_call
    reason: str
    severity: int  # 0-100, higher = closer to being lost


# ---------- Import ----------
class ImportResult(BaseModel):
    created: int
    duplicates: int
    invalid: int
    column_mapping: dict[str, str]
    custom_columns: list[str] = []
    errors: list[str]
