"""Create the Qorvex platform owner (owner portal login), or reset their password.

    python -m app.create_owner --email you@example.com --name "Your Name"

A strong random password is generated and written to backend/OWNER_LOGIN.txt (never printed).
Running it again for the same email resets that owner's password the same way.
"""

from __future__ import annotations

import argparse
import re
import secrets
import sys

from sqlalchemy import func, select

from app.core.config import BACKEND_DIR
from app.core.database import Base, SessionLocal, add_missing_columns, engine
from app.core.security import hash_password
from app.models import PlatformOwner


def main() -> None:
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("--email", required=True)
    p.add_argument("--name", default="Qorvex Owner")
    args = p.parse_args()
    email = args.email.strip().lower()
    if not re.match(r"^[^@\s]+@[^@\s]+\.[^@\s]+$", email):
        sys.exit("Invalid --email")

    Base.metadata.create_all(engine)
    add_missing_columns()
    password = secrets.token_urlsafe(12)
    with SessionLocal() as db:
        owner = db.scalar(select(PlatformOwner).where(func.lower(PlatformOwner.email) == email))
        action = "Password reset for" if owner else "Created"
        if owner is None:
            owner = PlatformOwner(email=email, name=args.name.strip())
            db.add(owner)
        owner.password_hash = hash_password(password)
        owner.is_active = True
        db.commit()

    out = BACKEND_DIR / "OWNER_LOGIN.txt"
    out.write_text(
        "Qorvex OWNER PORTAL login  (open /owner in the app)\n"
        f"Email: {email}\nPassword: {password}\n\n"
        "This login controls ALL companies. Save it in a password manager, then DELETE this file.\n",
        encoding="utf-8",
    )
    print(f"{action} owner {email}. Password written to {out} (not shown here). Delete that file after saving it.")


if __name__ == "__main__":
    main()
