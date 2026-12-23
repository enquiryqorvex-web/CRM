"""AI Accounts × WhatsApp: a dealer's order on WhatsApp lands in the Approve Inbox by itself, and once someone approves
it the dealer gets the confirmed bill back on the same chat.

- Only known dealers count: the sender's number must match a customer in AI Accounts. Everyone else stays a normal chat.
- Only orders count: a quick, free check (no AI) looks for at least one line with a quantity and an item from the
  item master. "Hi anna", "payment done" and the like stay normal chat messages.
- Dealers often send one order as a few messages. Messages from the same dealer within ORDER_MERGE join the order
  that is still waiting, as long as nobody has started working on it.
- Voice notes work too: once transcribed, the transcript goes through the same check.
- Nothing reaches Tally without a person approving it (step 2 rules). The confirmation goes out only after approval.
"""

from __future__ import annotations

import logging
import re
from datetime import timedelta

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app import accounts as A
from app.accounts_models import OPEN_DRAFT, AcctAudit, AcctDraft, AcctItem, AcctParty
from app.ai.billing import NoCredits
from app.core.database import SessionLocal, utcnow
from app.models import Organization
from app.wa_models import WaConversation, WaMessage, WaTemplate

log = logging.getLogger("qorvex.accounts")

ORDER_MERGE = timedelta(minutes=10)
VOICE_PREFIX = "[voice note]"


def dealer_for(db: Session, org_id: int, wa_id: str | None) -> AcctParty | None:
    """The customer in AI Accounts with this WhatsApp number (we keep the last 10 digits)."""
    tail = re.sub(r"\D", "", wa_id or "")[-10:]
    if len(tail) < 10:
        return None
    return db.scalar(select(AcctParty).where(AcctParty.org_id == org_id, AcctParty.phone == tail, AcctParty.active.is_(True),
                                             AcctParty.kind == "customer").limit(1))


def is_order(db: Session, org: Organization, party: AcctParty, text: str) -> bool:
    """Free check, no AI: some line has a quantity and reads like one of our items."""
    if not A.settings_for(org).wa_orders or not text.strip():
        return False
    read = A.read_basic(text)
    if not read.lines:
        return False
    if not db.scalar(select(func.count()).select_from(AcctItem).where(AcctItem.org_id == org.id, AcctItem.active.is_(True))):
        return False
    cat = A.Catalog(db, org.id, party.id)
    for ln in read.lines:
        if ln.qty:
            ranked, _ = cat.match(ln.text)
            if ranked and ranked[0][1] >= 0.5:
                return True
    return False


def order_text(m: WaMessage) -> str:
    body = (m.body or "").strip()
    return body[len(VOICE_PREFIX):].strip() if body.startswith(VOICE_PREFIX) else body


def _open_order(db: Session, org_id: int, party_id: int, wa_id: str) -> AcctDraft | None:
    """This dealer's order from the last few minutes that nobody has touched yet."""
    d = db.scalar(select(AcctDraft).where(AcctDraft.org_id == org_id, AcctDraft.party_id == party_id, AcctDraft.source == "whatsapp",
                                          AcctDraft.sender == wa_id, AcctDraft.status.in_(OPEN_DRAFT),
                                          AcctDraft.created_at >= utcnow() - ORDER_MERGE).order_by(AcctDraft.id.desc()).limit(1))
    if d and db.scalar(select(AcctAudit.id).where(AcctAudit.draft_id == d.id, AcctAudit.user_id.is_not(None)).limit(1)):
        return None  # someone is already working on it: a new message starts a new order
    return d


def _seen(db: Session, org_id: int, ref: str) -> bool:
    if db.scalar(select(AcctDraft.id).where(AcctDraft.org_id == org_id, AcctDraft.source_ref == ref).limit(1)):
        return True
    return any((a or {}).get("message") == ref for a in db.scalars(
        select(AcctAudit.detail).where(AcctAudit.org_id == org_id, AcctAudit.action == "added_message",
                                       AcctAudit.created_at >= utcnow() - timedelta(days=2))))


def capture(msg_id: int) -> int | None:
    """Background job for a dealer's WhatsApp message: a new order, or more lines for the one still waiting.
    Returns the order's id, or None when the message isn't an order. Never raises."""
    try:
        return _capture(msg_id)
    except Exception:
        log.exception("WhatsApp order capture failed for message %s", msg_id)
        return None


def _capture(msg_id: int) -> int | None:
    from app.whatsapp import service as svc

    with SessionLocal() as db:
        m = db.get(WaMessage, msg_id)
        if not m or m.direction != "in":
            return None
        conv = db.get(WaConversation, m.conversation_id)
        org = db.get(Organization, m.org_id)
        party = dealer_for(db, m.org_id, conv.wa_id if conv else None)
        text = order_text(m)
        if not conv or not party or not is_order(db, org, party, text):
            return None
        ref = f"wa:{m.id}"
        if _seen(db, org.id, ref):
            return None
        d = _open_order(db, org.id, party.id, conv.wa_id)
        if d:  # one order, several messages
            try:
                read, _ = A.read_order(org.id, text, None)
            except NoCredits:
                read, _ = A.read_order(org.id, text, None, basic=True)
            cat = A.Catalog(db, org.id, party.id)
            d.lines = [*(d.lines or []), *(A.make_line(cat, ln.text, ln.qty, ln.unit) for ln in read.lines)]
            d.raw_text = (d.raw_text + "\n" + text)[:20000]
            A.recompute(db, org, d)
            A.audit(db, org.id, None, "added_message", d, message=ref, lines=len(read.lines))
            db.commit()
            return d.id
        try:
            d = A.build_draft(db, org, text, user=None, source="whatsapp", party_id=party.id, sender=conv.wa_id, source_ref=ref)
        except NoCredits:  # no AI credits left: the rules reader still takes the order
            db.rollback()
            d = A.build_draft(db, org, text, user=None, source="whatsapp", party_id=party.id, sender=conv.wa_id, source_ref=ref, basic=True)
        db.commit()
        if A.settings_for(org).wa_ack:
            acc = svc.get_account(db, org.id)
            try:
                svc.send_text(db, acc, conv, f"Got it 👍 Order {d_code(d)} received. We'll confirm soon.", sender="assistant")
            except svc.SendError as e:
                log.info("order ack not sent for %s: %s", d_code(d), e.message)
        return d.id


def d_code(d: AcctDraft) -> str:
    return f"ORD-{d.number:04d}"


def _inr(x: float) -> str:
    """₹1,23,456.50 (Indian grouping)."""
    neg, x = x < 0, abs(round(x, 2))
    whole, frac = f"{x:.2f}".split(".")
    head, tail = whole[:-3], whole[-3:]
    while len(head) > 2:
        tail = head[-2:] + "," + tail
        head = head[:-2]
    s = (head + "," + tail if head else tail) + ("" if frac == "00" else "." + frac)
    return ("-₹" if neg else "₹") + s


def confirmation_text(org: Organization, d: AcctDraft) -> str:
    rows = [f"✅ Order {d_code(d)} confirmed"]
    for ln in d.lines or []:
        if ln.get("item_name"):
            rows.append(f"• {ln['item_name']} × {ln.get('qty') or 0:g} {ln.get('unit') or ''} = {_inr((ln.get('amount') or 0) + (ln.get('tax') or 0))}".replace("  ", " "))
    rows.append(f"Total: {_inr(d.total)} (incl. GST)")
    rows.append(f"Thank you! – {org.name}")
    return "\n".join(rows)


def dealer_chat(db: Session, d: AcctDraft) -> WaConversation | None:
    """The WhatsApp chat with this order's dealer, if one exists."""
    if d.source == "whatsapp" and d.sender:
        conv = db.scalar(select(WaConversation).where(WaConversation.org_id == d.org_id, WaConversation.wa_id == d.sender))
        if conv:
            return conv
    party = db.get(AcctParty, d.party_id) if d.party_id else None
    if not party or not party.phone:
        return None
    for conv in db.scalars(select(WaConversation).where(WaConversation.org_id == d.org_id, WaConversation.wa_id.like(f"%{party.phone}"))):
        return conv
    return None


def confirm(draft_id: int, force: bool = False) -> str | None:
    """Send the approved bill to the dealer on WhatsApp. Returns the outcome stored on the order. Never raises."""
    from app.whatsapp import service as svc

    try:
        with SessionLocal() as db:
            d = db.get(AcctDraft, draft_id)
            if not d or d.status not in ("approved", "posting", "posted"):
                return None
            org = db.get(Organization, d.org_id)
            if not A.settings_for(org).confirm_to_dealer and not force:
                return None
            if d.confirm_status == "sent":
                return "sent"
            conv = dealer_chat(db, d)
            if not conv:
                d.confirm_status = "no_chat"
                db.commit()
                return d.confirm_status
            acc = svc.get_account(db, d.org_id)
            name = A.settings_for(org).confirm_template.strip()
            tpl = db.scalar(select(WaTemplate).where(WaTemplate.org_id == d.org_id, WaTemplate.name == name).limit(1)) if name else None
            try:
                if svc.window_open(conv) or not tpl:
                    svc.send_text(db, acc, conv, confirmation_text(org, d), sender="assistant")
                else:  # Meta's 24-hour window is closed: only an approved template may go out
                    svc.send_template(db, acc, conv, tpl, [d_code(d), _inr(d.total)], sender="assistant")
                d.confirm_status = "sent"
                A.audit(db, d.org_id, None, "confirm_sent", d, template=tpl.name if tpl and not svc.window_open(conv) else None)
            except svc.SendError as e:
                d.confirm_status = f"failed: {e.message}"[:200]
                A.audit(db, d.org_id, None, "confirm_failed", d, error=e.message)
            db.commit()
            return d.confirm_status
    except Exception:
        log.exception("order confirmation failed for draft %s", draft_id)
        return None
