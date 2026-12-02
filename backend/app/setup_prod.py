"""Start fresh for real use: remove ALL demo data and create your own company + admin login.

    python -m app.setup_prod
    python -m app.setup_prod --show-password   # if hidden password typing doesn't work in your terminal

- Backs up the current SQLite database and uploaded recordings first (nothing is lost).
- Deletes every organisation, user, lead, call and report, then creates one organisation and one admin.
- Asks for the password in the terminal (hidden); it is never stored anywhere except as a bcrypt hash.
After this, log in as the admin and add your team from the Team page, then import leads from Excel.
"""

from __future__ import annotations

import argparse
import getpass
import re
import secrets
import shutil
import sys
from datetime import datetime
from pathlib import Path
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from app.core.config import BACKEND_DIR, get_settings
from app.core.database import Base, SessionLocal, engine
from app.core.security import hash_password
from app.models import Organization, Role, User

EMAIL_RE = re.compile(r"^[^@\s]+@[^@\s]+\.[^@\s]+$")


def ask(label: str, default: str | None = None, required: bool = True) -> str:
    while True:
        suffix = f" [{default}]" if default else ""
        value = input(f"{label}{suffix}: ").strip() or (default or "")
        if value or not required:
            return value
        print("  This is required.")


def ask_password(visible: bool = False) -> str:
    """Hidden input by default. Some Windows terminals (VS Code, Git Bash) mangle hidden input,
    so after two mismatches, or with --show-password, the password is typed visibly instead."""
    misses = 0
    while True:
        if visible:
            read = lambda prompt: input(prompt)  # noqa: E731
            hint = "visible"
        else:
            read = getpass.getpass
            hint = "hidden"
        pw = read(f"Admin password (min 8 characters, {hint}): ").strip()
        if len(pw) < 8:
            print("  Too short. Use at least 8 characters.")
            continue
        if pw != read("Type the password again: ").strip():
            print("  Passwords did not match. Try again.")
            misses += 1
            if not visible and misses >= 2:
                print("  Hidden typing doesn't seem to work in this terminal.")
                if input("  Type the password visibly instead? (y/n): ").strip().lower().startswith("y"):
                    visible = True
                    print("  Clear the terminal (cls) after setup so the password isn't left on screen.")
            continue
        return pw


def backup() -> None:
    s = get_settings()
    stamp = datetime.now().strftime("%Y%m%d-%H%M%S")
    folder = BACKEND_DIR / "backups" / f"before-prod-{stamp}"
    url = s.database_url
    if url.startswith("sqlite:///"):
        db_path = Path(url.removeprefix("sqlite:///"))
        if not db_path.is_absolute():
            db_path = (BACKEND_DIR / db_path).resolve()
        if db_path.exists():
            folder.mkdir(parents=True, exist_ok=True)
            engine.dispose()  # release the file before copying
            shutil.copy2(db_path, folder / db_path.name)
            print(f"  Database backed up to {folder / db_path.name}")
    else:
        print("  Not SQLite: take a database backup yourself (e.g. pg_dump) before continuing.")
        if input("  Type YES if you have a backup: ").strip() != "YES":
            sys.exit("Cancelled.")
    uploads = Path(s.upload_dir)
    if uploads.exists() and any(uploads.iterdir()):
        folder.mkdir(parents=True, exist_ok=True)
        shutil.move(str(uploads), folder / "uploads")
        uploads.mkdir(parents=True, exist_ok=True)
        print(f"  Old call recordings moved to {folder / 'uploads'}")


def reset_and_create(org_name: str, industry: str | None, tz: str, admin_name: str, email: str, phone: str | None, password: str) -> None:
    backup()
    Base.metadata.drop_all(engine)
    Base.metadata.create_all(engine)
    with SessionLocal() as db:
        org = Organization(name=org_name, industry=industry, timezone=tz)
        db.add(org)
        db.flush()
        db.add(User(org_id=org.id, name=admin_name, email=email, phone=phone, role=Role.admin, password_hash=hash_password(password)))
        db.commit()


def main_unattended(args: argparse.Namespace) -> None:
    """No prompts: a strong random password is written to a local file (never printed)."""
    email = args.email.strip().lower()
    if not EMAIL_RE.match(email):
        sys.exit("Invalid --email")
    ZoneInfo(args.timezone)
    password = secrets.token_urlsafe(12)
    reset_and_create(args.org, args.industry, args.timezone, args.name, email, None, password)
    out = BACKEND_DIR / "ADMIN_LOGIN.txt"
    out.write_text(f"Qorvex admin login\nEmail: {email}\nPassword: {password}\n\n"
                   "Save this in a password manager, then DELETE this file.\n", encoding="utf-8")
    print(f"Done. All demo data is removed. Organisation '{args.org}' and admin {email} created.")
    print(f"The admin password was written to {out} (not shown here). Delete that file after saving it.")


def main() -> None:
    parser = argparse.ArgumentParser(description="Remove demo data and create your company + admin.")
    parser.add_argument("--show-password", action="store_true", help="type the password visibly (for terminals where hidden input fails)")
    parser.add_argument("--yes", action="store_true", help="no prompts; needs --org, --name, --email; generates the password")
    parser.add_argument("--org")
    parser.add_argument("--industry")
    parser.add_argument("--name")
    parser.add_argument("--email")
    parser.add_argument("--timezone", default="Asia/Kolkata")
    args = parser.parse_args()
    if args.yes:
        if not (args.org and args.name and args.email):
            sys.exit("--yes needs --org, --name and --email")
        return main_unattended(args)

    print("\nQorvex production setup")
    print("=" * 40)
    print("This DELETES all demo data (Sunrise Realty, demo users, sample leads, calls, reports).")
    print("A backup is taken first.\n")

    org_name = ask("Company name")
    industry = ask("Industry (e.g. Real Estate, Insurance, Education)", required=False) or None
    while True:
        tz = ask("Timezone", "Asia/Kolkata")
        try:
            ZoneInfo(tz)
            break
        except ZoneInfoNotFoundError:
            print("  Unknown timezone. Example: Asia/Kolkata")
    admin_name = ask("Your name")
    while True:
        email = ask("Your login email").lower()
        if EMAIL_RE.match(email):
            break
        print("  That doesn't look like an email address.")
    phone = ask("Your phone (optional)", required=False) or None
    password = ask_password(visible=args.show_password)

    print(f"\nAbout to reset the database and create '{org_name}' with admin {email}.")
    if input("Type RESET to continue: ").strip() != "RESET":
        sys.exit("Cancelled. Nothing was changed.")

    reset_and_create(org_name, industry, tz, admin_name, email, phone, password)
    print("\nDone. All demo data is removed.")
    print(f"Log in at the app with {email}.")
    print("Next: Team page -> add your managers/reps, then Import -> upload your leads Excel.")


if __name__ == "__main__":
    main()
