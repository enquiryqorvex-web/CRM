"""Bot → team hand-off.

When the AI assistant should stop (the customer asks for a person, sends a photo, has asked many questions,
turns hot, or the AI can't help), the chat is handed over:

1. the bot tells the customer the team will contact them (settings: handoff_message),
2. the rep the chat/lead is assigned to (else the company's admin / manager) gets a WhatsApp alert from the
   business number: name, phone, purpose, and two link buttons:
      "Call & follow up"  → /h/<token>      a small page (no login, the token is the key) to call and log the result
      "Open chat in CRM"  → /whatsapp?c=<id> the chat in the CRM inbox
3. a WaHandoff row records who was alerted and whether it worked; the inbox shows it.

The alert is a message the business starts, so Meta needs an approved template (TEMPLATE_NAME, category UTILITY).
A template's phone button holds one fixed number, so both buttons are links to the CRM.
"""

from __future__ import annotations

import logging
import re
import secrets
from datetime import timedelta

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.database import SessionLocal, utcnow
from app.models import Activity, ActivityType, Lead, Role, User
from app.wa_models import WaAccount, WaConversation, WaHandoff, WaTemplate
from app.whatsapp.meta import MetaClient, MetaError

log = logging.getLogger("qorvex.whatsapp")

TEMPLATE_NAME = "qorvex_lead_alert"
TEMPLATE_BODY = ("New lead needs your attention.\n\nName: {{1}}\nPhone: {{2}}\nPurpose: {{3}}\n\n"
                 "Tap a button below to call them or open the chat.")
TEMPLATE_FOOTER = "Sent by your CRM"
CALL_BUTTON, CHAT_BUTTON = "Call & follow up", "Open chat in CRM"
DEFAULT_MESSAGE = "Thanks {name}! Our team will contact you shortly."
DEFAULT_AFTER = 8
LINK_DAYS = 7

REASONS = {
    "keyword": "asked for a person",
    "ai": "needs a person (AI)",
    "limit": "asked many questions",
    "hot": "hot lead",
    "photo": "sent a photo or file",
    "flow": "chatbot flow hand-off",
    "voice": "voice note needs a person",
    "no_credits": "AI credits ran out",
    "ai_error": "AI couldn't reply",
    "test": "test alert",
}
FILE_WORD = {"image": "photo", "video": "video", "document": "file", "sticker": "sticker"}


def settings(acc: WaAccount) -> dict:
    return {
        "alerts": acc.handoff_alerts is not False,
        "after": DEFAULT_AFTER if acc.handoff_after is None else max(0, acc.handoff_after),
        "on_hot": acc.handoff_on_hot is not False,
        "message": (acc.handoff_message or "").strip() or DEFAULT_MESSAGE,
    }


def template_buttons(base: str) -> list[dict]:
    base = base.rstrip("/")
    return [
        {"type": "URL", "text": CALL_BUTTON, "url": base + "/h/{{1}}", "example": base + "/h/sample-link"},
        {"type": "URL", "text": CHAT_BUTTON, "url": base + "/whatsapp?c={{1}}", "example": base + "/whatsapp?c=1"},
    ]


def alert_template(db: Session, org_id: int) -> WaTemplate | None:
    rows = db.scalars(select(WaTemplate).where(WaTemplate.org_id == org_id, WaTemplate.name == TEMPLATE_NAME)).all()
    return next((t for t in rows if t.status == "APPROVED"), rows[0] if rows else None)


def recipient(db: Session, conv: WaConversation, lead: Lead | None) -> User | None:
    """The assigned rep (chat, then lead owner); if none, the company's admin, then a manager. People with a phone first."""
    for uid in (conv.assigned_to, lead.owner_id if lead else None):
        u = db.get(User, uid) if uid else None
        if u and u.is_active and u.org_id == conv.org_id:
            return u
    bosses = db.scalars(select(User).where(User.org_id == conv.org_id, User.is_active.is_(True), User.role.in_([Role.admin, Role.manager]))
                        .order_by(User.id)).all()
    bosses.sort(key=lambda u: (not u.phone, u.role != Role.admin))
    return bosses[0] if bosses else None


def _one_line(s: str | None, n: int) -> str:
    """Meta refuses template values with new lines, tabs or more than 4 spaces in a row."""
    s = re.sub(r"\s+", " ", s or "").strip()
    return (s[: n - 1] + "…") if len(s) > n else s


def nice_phone(wa_id: str) -> str:
    d = re.sub(r"\D", "", wa_id or "")
    if len(d) == 12 and d.startswith("91"):
        return f"+91 {d[2:7]} {d[7:]}"
    return "+" + d if d else ""


def purpose_of(db: Session, conv: WaConversation, lead: Lead | None, hint: str | None = None) -> str:
    """What the customer wants, without another AI call: the AI's own one-liner, else the lead's details, else their last words."""
    if hint and hint.strip():
        return _one_line(hint, 200)
    bits = []
    if lead:
        bits = [x for x in (lead.requirement, lead.budget and f"budget {lead.budget}", lead.city) if x]
    if bits:
        return _one_line(", ".join(bits), 200)
    from app.whatsapp.service import history_of

    said = []
    for who, t in history_of(db, conv.id, 10):
        if who != "customer" or not t:
            continue
        m = re.match(r"^\[(image|video|document|sticker)\]\s*(.*)$", t, re.S)
        if m:  # "[image] is this plot available?" -> "Sent a photo: is this plot available?"
            t = f"Sent a {FILE_WORD[m.group(1)]}" + (f": {m.group(2).strip()}" if m.group(2).strip() else "")
        elif t.startswith("[voice note]"):
            t = t[len("[voice note]"):].strip()
        elif t.startswith("["):
            continue
        if t:
            said.append(t)
    return _one_line(" / ".join(said[-2:]), 200) or "Wants to talk to the team"


def _customer_text(acc: WaAccount, conv: WaConversation, mtype: str | None) -> str:
    first = (conv.name or "").split(" ")[0].strip() or "there"
    text = settings(acc)["message"].replace("{name}", first)
    if mtype in FILE_WORD:
        text = f"Got your {FILE_WORD[mtype]} 👍 " + text
    return text


def hand_off(db: Session, acc: WaAccount, conv: WaConversation, reason: str, *, purpose: str | None = None,
             tell_customer: bool = True, mtype: str | None = None, already_flagged: bool = False) -> WaHandoff | None:
    """Stop the bot on this chat and bring in a person. Does nothing if a person already has it
    (unless `already_flagged`: the caller set needs_human itself a moment ago to stop the bot at once)."""
    if conv.needs_human and not already_flagged:
        return None
    conv.needs_human = True
    db.commit()
    if not acc.assistant_enabled:  # nobody was talking to the customer: the team already works this inbox by hand
        return None
    if tell_customer and not conv.opted_out:
        from app.whatsapp import service as svc

        try:
            svc.send_text(db, acc, conv, _customer_text(acc, conv, mtype), sender="assistant")
        except svc.SendError as e:
            log.warning("hand-off message failed for conv %s: %s", conv.id, e.message)
    return notify(db, acc, conv, reason, purpose)


def notify(db: Session, acc: WaAccount, conv: WaConversation, reason: str, purpose: str | None = None, *,
           to: User | None = None) -> WaHandoff:
    """Send the WhatsApp alert to the rep / owner and record it. `to` = a fixed person (the "send a test" button)."""
    lead = db.get(Lead, conv.lead_id) if conv.lead_id else None
    who = to or recipient(db, conv, lead)
    h = WaHandoff(org_id=conv.org_id, conversation_id=conv.id, lead_id=lead.id if lead else None, user_id=who.id if who else None,
                  reason=reason, purpose=purpose_of(db, conv, lead, purpose), token=secrets.token_urlsafe(24),
                  expires_at=utcnow() + timedelta(days=LINK_DAYS))
    db.add(h)
    from app.whatsapp.service import wa_digits

    phone = wa_digits(who.phone) if who and who.phone else None
    tpl = alert_template(db, conv.org_id)
    if not settings(acc)["alerts"] and to is None:
        h.status, h.error = "off", "WhatsApp alerts are switched off in Assistant settings."
    elif not tpl or tpl.status != "APPROVED":
        h.status = "no_template"
        h.error = ("Create the lead alert template in WhatsApp → Assistant." if not tpl
                   else f"The lead alert template is {tpl.status.lower()} by Meta, not approved yet.")
    elif not who:
        h.status, h.error = "no_phone", "Nobody to alert: add an admin or manager to the team."
    elif not phone:
        h.status, h.error = "no_phone", f"{who.name} has no mobile number. Add it in Team so they get WhatsApp alerts."
    elif phone == wa_digits(acc.display_phone or ""):
        h.status, h.error = "no_phone", f"{who.name}'s number is the business number itself. Use their personal WhatsApp number."
    else:
        name = _one_line(conv.name or (lead.name if lead else "") or "Customer", 60)
        try:
            h.wamid = MetaClient(acc).send_template(phone, tpl.name, tpl.language, [name, nice_phone(conv.wa_id), h.purpose],
                                                    tpl.buttons, url_params=[h.token, str(conv.id)])
            h.status = "sent"
        except MetaError as e:
            h.status, h.error = "failed", e.message[:500]
    if lead and to is None:
        who_txt = who.name if who else "the team"
        note = f"WhatsApp bot handed this chat to {who_txt} ({REASONS.get(reason, reason)})."
        note += " Alert sent on WhatsApp." if h.status == "sent" else (f" Alert not sent: {h.error}" if h.error else "")
        if h.purpose:
            note += f"\nPurpose: {h.purpose}"
        db.add(Activity(org_id=lead.org_id, lead_id=lead.id, type=ActivityType.system, content=note))
    db.commit()
    if h.status != "sent":
        log.info("hand-off alert for conv %s not sent: %s", conv.id, h.error)
    return h


def run(conv_id: int, reason: str, mtype: str | None = None) -> None:
    """Background job for a hand-off decided while storing a webhook message (keyword, photo)."""
    with SessionLocal() as db:
        conv = db.get(WaConversation, conv_id)
        if not conv:
            return
        from app.whatsapp.service import get_account

        hand_off(db, get_account(db, conv.org_id), conv, reason, mtype=mtype, already_flagged=True)


def latest(db: Session, conv_id: int) -> WaHandoff | None:
    return db.scalar(select(WaHandoff).where(WaHandoff.conversation_id == conv_id).order_by(WaHandoff.id.desc()).limit(1))
