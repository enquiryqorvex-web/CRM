from fastapi import APIRouter, HTTPException, status
from sqlalchemy import func, select

from app.core.security import create_access_token, hash_password, verify_password
from app.deps import DB, CurrentUser, Manager
from app.models import Role, User
from app.schemas import LoginIn, MeOut, TokenOut, UserCreate, UserOut

router = APIRouter(prefix="/api", tags=["auth"])


@router.post("/auth/login", response_model=TokenOut)
def login(body: LoginIn, db: DB):
    user = db.scalar(select(User).where(func.lower(User.email) == body.email.lower()))
    if not user or not user.is_active or not verify_password(body.password, user.password_hash):
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "Invalid email or password")
    return TokenOut(access_token=create_access_token(user.id), user=MeOut.model_validate(user))


@router.get("/auth/me", response_model=MeOut)
def me(user: CurrentUser):
    return user


@router.get("/users", response_model=list[UserOut])
def list_users(db: DB, user: CurrentUser):
    return db.scalars(select(User).where(User.org_id == user.org_id).order_by(User.name)).all()


@router.post("/users", response_model=UserOut, status_code=201)
def create_user(body: UserCreate, db: DB, user: Manager):
    if body.role == Role.admin and user.role != Role.admin:
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Only admins can create admins")
    if db.scalar(select(User).where(func.lower(User.email) == body.email.lower())):
        raise HTTPException(status.HTTP_409_CONFLICT, "Email already registered")
    new = User(
        org_id=user.org_id,
        name=body.name,
        email=body.email.lower(),
        phone=body.phone,
        password_hash=hash_password(body.password),
        role=body.role,
    )
    db.add(new)
    db.commit()
    return new
