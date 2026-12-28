from typing import Annotated

from fastapi import Depends, HTTPException, Request, status
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from sqlalchemy import Select, select
from sqlalchemy.orm import Session

from app.core.database import get_db
from app.core.security import decode_access_token
from app.models import Lead, Role, User

bearer = HTTPBearer(auto_error=False)
DB = Annotated[Session, Depends(get_db)]


def get_current_user(
    request: Request, db: DB, creds: Annotated[HTTPAuthorizationCredentials | None, Depends(bearer)]
) -> User:
    user_id = decode_access_token(creds.credentials) if creds else None
    user = db.get(User, user_id) if user_id else None
    if not user or not user.is_active:
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "Not authenticated")
    if not user.org.is_active:
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "Your company account is suspended. Contact Qorvex support.")
    from app.modules import LABEL, allowed, module_for

    if not allowed(user.org, request.url.path):  # the owner switched this module off for the company
        name = LABEL[module_for(request.url.path)]
        raise HTTPException(status.HTTP_403_FORBIDDEN, {"code": "module_off", "message": f"{name} is not part of your plan. Contact Qorvex to turn it on."})
    db.info["actor_id"] = user.id  # change log (app/audit.py): who made this request's edits
    return user


CurrentUser = Annotated[User, Depends(get_current_user)]


def require_manager(user: CurrentUser) -> User:
    if user.role not in (Role.admin, Role.manager):
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Manager access required")
    return user


Manager = Annotated[User, Depends(require_manager)]


def is_manager(user: User) -> bool:
    return user.role in (Role.admin, Role.manager)


def scoped_leads(user: User) -> Select[tuple[Lead]]:
    """Leads visible to this user: whole org for managers, own leads for reps."""
    q = select(Lead).where(Lead.org_id == user.org_id)
    if not is_manager(user):
        q = q.where(Lead.owner_id == user.id)
    return q


def get_lead_or_404(db: Session, user: User, lead_id: int) -> Lead:
    lead = db.scalar(scoped_leads(user).where(Lead.id == lead_id))
    if not lead:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Lead not found")
    return lead
