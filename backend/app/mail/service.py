"""Email sending: company SMTP settings, merge-tag rendering, branded HTML, logging.

Each company connects its own mailbox: "Connect with Google" (Gmail API, send-only access) or SMTP
(Zoho, Outlook, any provider, or Gmail with an app password). Secrets are encrypted at rest with the same
key as WhatsApp tokens.
"""

from __future__ import annotations

import html
import re
import smtplib
import ssl
from dataclasses import dataclass
from datetime import datetime
from email.message import EmailMessage
from email.utils import formataddr, make_msgid

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.mail.templates import DEFAULTS
from app.mail_models import EmailLog, EmailTemplate
from app.models import Activity, ActivityType, Lead, Organization, User
from app.services import org_tz
from app.whatsapp.crypto import decrypt

TAG = re.compile(r"\{\{\s*([\w.]+)\s*\}\}")
EMAIL_RE = re.compile(r"^[^@\s]+@[^@\s]+\.[^@\s]+$")
SMTP_TIMEOUT = 20


class EmailError(Exception):
    """Shown to the user as-is."""


# ---------------------------------------------------------------- settings
@dataclass
class SmtpConfig:
    host: str
    port: int
    security: str  # ssl | starttls | none
    username: str
    password: str
    from_email: str
    from_name: str
    reply_to: str | None = None
    provider: str = "smtp"  # smtp | google
    google_refresh: str | None = None


def smtp_config(org: Organization) -> SmtpConfig | None:
    """How this company sends mail (SMTP or Google), or None if no mailbox is connected and switched on."""
    s = org.email_settings or {}
    if not s.get("enabled", True):
        return None
    if s.get("provider") == "google":
        g = s.get("google") or {}
        refresh = decrypt(g.get("refresh_enc"))
        if not refresh or not g.get("email"):
            return None
        return SmtpConfig(host="gmail-api", port=0, security="none", username=g["email"], password="", from_email=g["email"],
                          from_name=s.get("from_name") or g.get("name") or org.name, reply_to=s.get("reply_to") or None,
                          provider="google", google_refresh=refresh)
    if not s.get("enabled") or not s.get("host") or not s.get("from_email"):
        return None
    return SmtpConfig(
        host=s["host"],
        port=int(s.get("port") or 587),
        security=s.get("security") or "starttls",
        username=s.get("username") or s["from_email"],
        password=decrypt(s.get("password_enc")) or "",
        from_email=s["from_email"],
        from_name=s.get("from_name") or org.name,
        reply_to=s.get("reply_to") or None,
    )


mail_config = smtp_config  # clearer name for new code


def deliver(cfg: SmtpConfig, msg: EmailMessage) -> None:
    """Hand the message to Gmail or the SMTP server. Tests replace this function."""
    if cfg.provider == "google":
        from app.mail import google

        try:
            google.send(cfg.google_refresh or "", msg)
        except google.GoogleError as e:
            raise EmailError(str(e)) from e
        return
    ctx = ssl.create_default_context()
    try:
        if cfg.security == "ssl":
            server = smtplib.SMTP_SSL(cfg.host, cfg.port, timeout=SMTP_TIMEOUT, context=ctx)
        else:
            server = smtplib.SMTP(cfg.host, cfg.port, timeout=SMTP_TIMEOUT)
        with server:
            if cfg.security == "starttls":
                server.starttls(context=ctx)
            if cfg.password:
                server.login(cfg.username, cfg.password)
            server.send_message(msg)
    except smtplib.SMTPAuthenticationError as e:
        raise EmailError("The mail server refused the username or password. For Gmail, use an app password.") from e
    except (smtplib.SMTPException, OSError) as e:
        raise EmailError(f"Could not send: {e}") from e


# ---------------------------------------------------------------- rendering
def _lookup(ctx: dict, path: str):
    cur = ctx
    for part in path.split("."):
        if isinstance(cur, dict):
            cur = cur.get(part)
        else:
            return None
    return cur


def render(text: str, ctx: dict, *, escape: bool) -> str:
    """Fill {{tags}}. Values are HTML-escaped when the result goes into HTML."""

    def sub(m: re.Match) -> str:
        v = _lookup(ctx, m.group(1))
        if v is None or isinstance(v, dict):
            return ""
        v = str(v)
        return html.escape(v) if escape else v

    return TAG.sub(sub, text or "")


_LINK = re.compile(r"(https?://[^\s<]+)")


def body_to_html(body: str) -> str:
    """Plain text (blank line = paragraph) becomes HTML; anything that already has tags is kept."""
    if re.search(r"<(p|div|br|table|ul|ol|h\d)\b", body, re.I):
        return body
    paras = [p for p in re.split(r"\n\s*\n", body.strip()) if p.strip()]
    out = []
    for p in paras:
        p = _LINK.sub(r'<a href="\1">\1</a>', p).replace("\n", "<br>")
        out.append(f'<p style="margin:0 0 14px">{p}</p>')
    return "\n".join(out)


def wrap(org: Organization, inner: str, footer: str = "") -> str:
    name = html.escape(org.name)
    return f"""<!doctype html><html><body style="margin:0;background:#f5f5f4;padding:24px 12px;font-family:Arial,Helvetica,sans-serif;color:#292524">
<table role="presentation" width="100%" cellspacing="0" cellpadding="0"><tr><td align="center">
<table role="presentation" width="600" cellspacing="0" cellpadding="0" style="max-width:600px;width:100%;background:#ffffff;border-radius:12px;border:1px solid #e7e5e4">
<tr><td style="padding:18px 28px;border-bottom:3px solid #10b981;font-size:17px;font-weight:bold;color:#0c0a09">{name}</td></tr>
<tr><td style="padding:24px 28px;font-size:15px;line-height:1.6">{inner}</td></tr>
<tr><td style="padding:14px 28px;border-top:1px solid #f5f5f4;font-size:12px;color:#a8a29e">Sent by {name}{footer}</td></tr>
</table></td></tr></table></body></html>"""


def build_context(db: Session, org: Organization, lead: Lead | None = None, sender: User | None = None, extra: dict | None = None) -> dict:
    owner = (db.get(User, lead.owner_id) if lead and lead.owner_id else None) or sender
    ctx: dict = {
        "company": {"name": org.name},
        "today": datetime.now(org_tz(org.timezone)).strftime("%d %b %Y"),
        "owner": {"name": owner.name, "email": owner.email, "phone": owner.phone or ""} if owner else {},
        "lead": {},
    }
    if lead:
        ctx["lead"] = {
            "name": lead.name,
            "first_name": (lead.name or "").split(" ")[0],
            "phone": lead.phone or "",
            "email": lead.email or "",
            "company": lead.company or "",
            "city": lead.city or "",
            "requirement": lead.requirement or "",
            "budget": lead.budget or "",
            "custom": {k: v for k, v in (lead.custom_fields or {}).items()},
        }
    for k, v in (extra or {}).items():
        ctx[k] = v
    return ctx


SAMPLE_LEAD = {
    "name": "Priya Sharma", "first_name": "Priya", "phone": "+91 98765 43210", "email": "priya@example.com",
    "company": "Sharma Traders", "city": "Chennai", "requirement": "2 BHK near the IT corridor", "budget": "75 lakhs", "custom": {},
}
SAMPLE_EXTRA = {
    "invoice": {"number": "INV-01", "type": "Tax invoice", "total": "₹59,000.00", "balance": "₹29,000.00", "due_date": "20 Dec 2026"},
    "payment": {"amount": "₹30,000.00"},
    "agreement": {"number": "SLA-001", "total": "₹1,18,000.00", "sign_url": "https://example.com/sign/abc", "expires": "16 Dec 2026"},
    "candidate": {"name": "Arun Kumar", "first_name": "Arun", "email": "arun@example.com", "phone": "+91 98400 12345"},
    "job": {"title": "Sales Executive"},
    "booking": {"url": "https://example.com/book/abc"},
    "interview": {"round": "HR round", "when": "Monday, 14 December 2026 at 11:00 AM (45 min)", "mode": "Video call",
                  "where": "https://meet.example.com/abc", "panel": "Priya Raman, Karthik S"},
}


# ---------------------------------------------------------------- templates
def get_template(db: Session, org_id: int, key: str) -> dict | None:
    """The company's version of a template (its edit, else the built-in default). None if unknown/archived."""
    row = db.scalar(select(EmailTemplate).where(EmailTemplate.org_id == org_id, EmailTemplate.key == key))
    if row and row.archived_at is None:
        return {"key": row.key, "name": row.name, "category": row.category, "subject": row.subject, "body": row.body, "enabled": row.enabled,
                "builtin": key in DEFAULTS, "edited": True}
    if key in DEFAULTS and not row:
        d = DEFAULTS[key]
        return {"key": key, **d, "enabled": True, "builtin": True, "edited": False}
    return None


# ---------------------------------------------------------------- send
@dataclass
class Attachment:
    filename: str
    content: bytes
    mime: str = "application/pdf"


def split_addresses(raw: str | None) -> list[str]:
    return [a.strip() for a in re.split(r"[,;\s]+", raw or "") if a.strip()]


def send_email(
    db: Session,
    org: Organization,
    *,
    to: str,
    subject: str,
    body: str,
    ctx: dict,
    cc: str | None = None,
    attachments: list[Attachment] | None = None,
    lead: Lead | None = None,
    sender: User | None = None,
    template_key: str | None = None,
    related: tuple[str, int] | None = None,
    unsubscribe_url: str | None = None,
    unsubscribe_post: bool = False,
    pixel_url: str | None = None,
    activity_text: str | None = None,
) -> EmailLog:
    """Render, send and log one email (and a timeline entry on the lead). Raises EmailError if it can't be sent;
    the failed attempt is still logged. The caller commits."""
    cfg = smtp_config(org)
    if not cfg:
        raise EmailError("Email isn't set up yet. An admin can connect a mailbox in Email → Settings.")
    tos, ccs = split_addresses(to), split_addresses(cc)
    bad = [a for a in tos + ccs if not EMAIL_RE.match(a)]
    if not tos or bad:
        raise EmailError(f"Check the email address: {', '.join(bad) or 'none given'}")
    if len(tos) + len(ccs) > 20:
        raise EmailError("At most 20 recipients")

    subj = render(subject, ctx, escape=False).replace("\n", " ").strip()[:300] or "(no subject)"
    inner = body_to_html(render(body, ctx, escape=True))
    footer = (f' · <a href="{html.escape(unsubscribe_url)}" style="color:#a8a29e">Unsubscribe</a>' if unsubscribe_url else "")
    full = wrap(org, inner, footer)
    if pixel_url:
        full = full.replace("</body>", f'<img src="{html.escape(pixel_url)}" width="1" height="1" alt="" style="display:block;border:0"></body>')

    msg = EmailMessage()
    msg["Subject"] = subj
    msg["From"] = formataddr((cfg.from_name, cfg.from_email))
    msg["To"] = ", ".join(tos)
    if ccs:
        msg["Cc"] = ", ".join(ccs)
    reply_to = cfg.reply_to or (sender.email if sender and sender.email != cfg.from_email else None)
    if reply_to:
        msg["Reply-To"] = reply_to
    msg["Message-ID"] = make_msgid(domain=cfg.from_email.split("@")[-1])
    if unsubscribe_url:
        msg["List-Unsubscribe"] = f"<{unsubscribe_url}>"
        if unsubscribe_post:
            msg["List-Unsubscribe-Post"] = "List-Unsubscribe=One-Click"
    text = re.sub(r"<[^>]+>", "", inner.replace("<br>", "\n").replace("</p>", "\n")).strip() or subj
    if unsubscribe_url:
        text += f"\n\n--\nUnsubscribe: {unsubscribe_url}"
    msg.set_content(text)
    msg.add_alternative(full, subtype="html")
    for a in attachments or []:
        main, _, sub = a.mime.partition("/")
        msg.add_attachment(a.content, maintype=main, subtype=sub or "octet-stream", filename=a.filename)

    log = EmailLog(
        org_id=org.id, lead_id=lead.id if lead else None, template_key=template_key, to=", ".join(tos), cc=", ".join(ccs) or None,
        subject=subj, body_html=inner, attachments=", ".join(a.filename for a in attachments or []) or None,
        status="sent", sent_by_id=sender.id if sender else None,
        related_type=related[0] if related else None, related_id=related[1] if related else None,
    )
    try:
        deliver(cfg, msg)
    except EmailError as e:
        log.status, log.error = "failed", str(e)[:500]
        db.add(log)
        db.flush()
        raise
    db.add(log)
    if lead:
        files = f" · attached {log.attachments}" if log.attachments else ""
        db.add(Activity(org_id=org.id, lead_id=lead.id, user_id=sender.id if sender else None, type=ActivityType.email,
                        content=activity_text or f"Email sent to {log.to}: {subj}{files}"))
    db.flush()
    return log
