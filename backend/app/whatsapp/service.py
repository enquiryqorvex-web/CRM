"""WhatsApp core: conversations, sending (with Meta's 24-hour rule), webhooks, the AI assistant and campaigns."""

import json
import logging
import re
import secrets
import threading
import time
from dataclasses import dataclass, field
from datetime import datetime, timedelta

from sqlalchemy import func, or_, select
from sqlalchemy.orm import Session

from app.ai import billing
from app.ai.llm import AIError, get_llm
from app.core.config import get_settings
from app.core.database import SessionLocal, utcnow
from app.lead_fields import fields_for
from app.models import Activity, ActivityType, Lead, Organization, Stage
from app.services import compute_score, normalize_phone
from app.wa_models import WaAccount, WaCampaign, WaConversation, WaFlow, WaMessage, WaRecipient, WaTemplate
from app.whatsapp import ai as wai
from app.whatsapp import flows as fl
from app.whatsapp import handoff
from app.whatsapp import knowledge as kb
from app.whatsapp.meta import MetaClient, MetaError, render, var_count

log = logging.getLogger("qorvex.whatsapp")

WINDOW = timedelta(hours=24)
OPT_OUT = {"stop", "unsubscribe", "stop all", "opt out", "optout"}
OPT_IN = {"start", "subscribe", "unstop"}
STATUS_RANK = {"queued": 0, "sent": 1, "delivered": 2, "read": 3, "replied": 4, "failed": 5}


class SendError(Exception):
    def __init__(self, message: str, status: int = 400):
        super().__init__(message)
        self.message = message
        self.status = status


# ------------------------------------------------------------------ helpers
def wa_digits(raw: object) -> str | None:
    """Any phone format -> WhatsApp id (country code + number, digits only)."""
    s = str(raw or "").strip()
    p = normalize_phone(s) or normalize_phone("+" + re.sub(r"\D", "", s))
    return p.lstrip("+") if p else None


def get_account(db: Session, org_id: int) -> WaAccount:
    acc = db.scalar(select(WaAccount).where(WaAccount.org_id == org_id))
    if not acc:
        acc = WaAccount(org_id=org_id, verify_token=secrets.token_urlsafe(24), handoff_keywords=["human", "agent", "call me", "manager", "complaint"])
        db.add(acc)
        db.commit()
        db.refresh(acc)
    return acc


def window_open(conv: WaConversation, now: datetime | None = None) -> bool:
    return bool(conv.last_inbound_at and (now or utcnow()) - conv.last_inbound_at < WINDOW)


def find_lead(db: Session, org_id: int, wa_id: str) -> Lead | None:
    return db.scalar(select(Lead).where(Lead.org_id == org_id, Lead.phone == "+" + wa_id).limit(1))


def conversation_for(db: Session, org_id: int, wa_id: str, name: str | None = None) -> WaConversation:
    conv = db.scalar(select(WaConversation).where(WaConversation.org_id == org_id, WaConversation.wa_id == wa_id))
    if not conv:
        lead = find_lead(db, org_id, wa_id)
        conv = WaConversation(org_id=org_id, wa_id=wa_id, name=name or (lead.name if lead else None), lead_id=lead.id if lead else None,
                              assigned_to=lead.owner_id if lead else None)
        db.add(conv)
        db.flush()
    elif name and not conv.name:
        conv.name = name
    return conv


def _add(db: Session, conv: WaConversation, **kw) -> WaMessage:
    m = WaMessage(org_id=conv.org_id, conversation_id=conv.id, **kw)
    db.add(m)
    now = kw.get("created_at") or utcnow()
    conv.last_message_at = now
    conv.last_preview = ((kw.get("body") or f"[{kw.get('type', 'message')}]")[:190])
    if kw.get("direction") == "in":
        conv.last_inbound_at = now
        conv.unread = (conv.unread or 0) + 1
        conv.status = "open"
    db.flush()
    return m


def create_lead_from_conv(db: Session, conv: WaConversation, user_id: int | None = None) -> Lead:
    lead = Lead(org_id=conv.org_id, owner_id=conv.assigned_to, name=conv.name or "+" + conv.wa_id, phone="+" + conv.wa_id,
                source="WhatsApp", stage=Stage.new, tags=[], deal_value=0)
    lead.score = compute_score(lead)
    db.add(lead)
    db.flush()
    db.add(Activity(org_id=conv.org_id, lead_id=lead.id, user_id=user_id, type=ActivityType.system, content="Lead created from WhatsApp chat"))
    conv.lead_id = lead.id
    return lead


def apply_fields(lead: Lead, values: dict[str, str], org: Organization, only_empty: bool = True) -> list[str]:
    """Write extracted details onto a lead. Returns labels that changed. By default never overwrites."""
    changed = []
    std = {"email": "email", "city": "city", "company": "company", "requirement": "requirement", "budget": "budget", "name": "name"}
    custom_keys = {f["key"]: f["label"] for f in fields_for(org)}
    custom = dict(lead.custom_fields or {})
    for k, v in values.items():
        v = (v or "").strip()[:1000]
        if not v:
            continue
        if k in std:
            cur = getattr(lead, std[k])
            if k == "name" and cur and not cur.startswith("+") and only_empty:
                continue  # keep a real name unless told to overwrite (e.g. the customer typed their name in a flow)
            if k == "email" and "@" not in v:
                continue
            if only_empty and cur and not (k == "name" and cur.startswith("+")):
                continue
            setattr(lead, std[k], v.lower() if k == "email" else v)
            changed.append(wai.STANDARD_KEYS.get(k, k))
        elif k in custom_keys:
            if only_empty and custom.get(k):
                continue
            custom[k] = v
            changed.append(custom_keys[k])
    if custom != (lead.custom_fields or {}):
        lead.custom_fields = custom
    if changed:
        lead.updated_at = utcnow()
    return changed


# ------------------------------------------------------------------ sending
def send_text(db: Session, acc: WaAccount, conv: WaConversation, text: str, *, sender: str = "user", user_id: int | None = None) -> WaMessage:
    if conv.opted_out:
        raise SendError("This customer opted out of WhatsApp messages (sent STOP).")
    if not window_open(conv):
        raise SendError("The 24-hour reply window is closed. Meta only allows an approved template now.", 409)
    try:
        wamid = MetaClient(acc).send_text(conv.wa_id, text)
    except MetaError as e:
        _add(db, conv, direction="out", type="text", body=text, status="failed", error=e.message, sender=sender, user_id=user_id)
        db.commit()
        raise SendError(e.message, 502) from e
    m = _add(db, conv, direction="out", type="text", body=text, wamid=wamid, status="sent", sender=sender, user_id=user_id)
    conv.unread = 0
    db.commit()
    return m


def send_template(db: Session, acc: WaAccount, conv: WaConversation, tpl: WaTemplate, params: list[str], *, sender: str = "user",
                  user_id: int | None = None, campaign_id: int | None = None, commit: bool = True) -> WaMessage:
    if conv.opted_out:
        raise SendError("This customer opted out of WhatsApp messages (sent STOP).")
    if tpl.status != "APPROVED":
        raise SendError(f"Template '{tpl.name}' is {tpl.status.lower()}, not approved yet.")
    n = var_count(tpl.body)
    params = [(p or "").strip() for p in params][:n] + [""] * max(0, n - len(params))
    if any(not p for p in params):
        raise SendError(f"Template '{tpl.name}' needs {n} value(s) for {{{{1}}}}…; some are empty.")
    body = "\n".join(x for x in [tpl.header, render(tpl.body, params), tpl.footer] if x)
    try:
        wamid = MetaClient(acc).send_template(conv.wa_id, tpl.name, tpl.language, params, tpl.buttons)
    except MetaError as e:
        _add(db, conv, direction="out", type="template", body=body, template_name=tpl.name, status="failed", error=e.message,
             sender=sender, user_id=user_id, campaign_id=campaign_id)
        if commit:
            db.commit()
        raise SendError(e.message, 502) from e
    m = _add(db, conv, direction="out", type="template", body=body, template_name=tpl.name, wamid=wamid, status="sent",
             sender=sender, user_id=user_id, campaign_id=campaign_id)
    if commit:
        db.commit()
    return m


# ------------------------------------------------------------------ inbound
def _text_of(msg: dict) -> tuple[str, str]:
    t = msg.get("type", "text")
    if t == "text":
        return "text", msg.get("text", {}).get("body", "")
    if t == "button":
        return "text", msg.get("button", {}).get("text", "")
    if t == "interactive":
        i = msg.get("interactive", {})
        if i.get("type") == "nfm_reply":  # a WhatsApp Flow (form) the customer submitted
            try:
                data = json.loads((i.get("nfm_reply") or {}).get("response_json") or "{}")
            except ValueError:
                data = {}
            parts = [f"{k.replace('_', ' ')}: {v}" for k, v in data.items() if k != "flow_token" and v not in (None, "")]
            return "text", "[form] " + ("; ".join(parts) or "submitted")
        r = i.get("button_reply") or i.get("list_reply") or {}
        return "text", r.get("title", "")
    if t == "audio":  # replaced by "[voice note] <transcript>" once Voice Note Intelligence has run
        return t, "[voice note]"
    if t in ("image", "video", "document", "sticker"):
        part = msg.get(t, {})
        cap = part.get("caption") or part.get("filename") or ""
        return t, f"[{t}] {cap}".strip()
    if t == "location":
        loc = msg.get("location", {})
        return "location", f"[location] {loc.get('name') or ''} {loc.get('address') or ''} ({loc.get('latitude')}, {loc.get('longitude')})".strip()
    if t == "contacts":
        c = (msg.get("contacts") or [{}])[0]
        phones = ", ".join(p.get("phone", "") for p in c.get("phones", []))
        return "contacts", f"[contact] {c.get('name', {}).get('formatted_name', '')} {phones}".strip()
    return t, f"[{t}]"


def ingest_inbound(db: Session, acc: WaAccount, wa_id: str, name: str | None, text: str, *, mtype: str = "text",
                   wamid: str | None = None, at: datetime | None = None, media_id: str | None = None,
                   media_mime: str | None = None, voice_jobs: list[tuple[int, bool]] | None = None,
                   order_jobs: list[int] | None = None,
                   handoffs: list[tuple[int, str, str | None]] | None = None) -> tuple[WaConversation, bool]:
    """Store a customer message. Returns (conversation, should_auto_reply).

    A dealer's order (their number is a customer in AI Accounts, and the message reads like an order) goes to AI Accounts
    instead of the bots: its message id is added to `order_jobs` (or read right away when no list is given).

    A voice note (type audio) never asks for an immediate reply: it is queued in `voice_jobs` as
    (message id, reply afterwards) so it is transcribed first and the bots answer what the customer said.
    A hand-off to the team decided here (hand-off keyword, or a photo/file the bot can't read) stops the bot at once
    and is queued in `handoffs` as (conversation id, reason, message type) for handoff.run."""
    if wamid and db.scalar(select(WaMessage.id).where(WaMessage.org_id == acc.org_id, WaMessage.wamid == wamid)):
        return db.scalar(select(WaConversation).where(WaConversation.org_id == acc.org_id, WaConversation.wa_id == wa_id)), False  # Meta retry
    conv = conversation_for(db, acc.org_id, wa_id, name)
    voice = {"status": "processing"} if mtype == "audio" else None
    msg = _add(db, conv, direction="in", type=mtype, body=text, wamid=wamid, status="received", sender="customer", created_at=at or utcnow(),
               media_id=media_id, media_mime=media_mime, voice=voice)
    words = text.strip().lower()
    if words in OPT_OUT:
        conv.opted_out = True
        db.commit()
        return conv, False
    if words in OPT_IN and conv.opted_out:
        conv.opted_out = False
    # Campaign reply tracking
    rec = db.scalar(
        select(WaRecipient).join(WaCampaign, WaCampaign.id == WaRecipient.campaign_id)
        .where(WaCampaign.org_id == acc.org_id, WaRecipient.wa_id == wa_id, WaRecipient.status.in_(["sent", "delivered", "read"]),
               WaRecipient.sent_at >= utcnow() - timedelta(days=7))
        .order_by(WaRecipient.sent_at.desc()).limit(1)
    )
    if rec:
        rec.status = "replied"
    from app import accounts_wa

    dealer = accounts_wa.dealer_for(db, acc.org_id, wa_id)
    order = bool(dealer and mtype == "text" and accounts_wa.is_order(db, db.get(Organization, acc.org_id), dealer, text))
    # Lead link / auto-create (dealers are customers already, not leads)
    if not conv.lead_id and acc.auto_create_leads and not dealer:
        create_lead_from_conv(db, conv)
    if conv.lead_id:
        lead = db.get(Lead, conv.lead_id)
        if lead:
            lead.last_contacted_at = utcnow()
    was_human = conv.needs_human
    if any(k.strip() and k.strip().lower() in words for k in (acc.handoff_keywords or [])):
        conv.needs_human, why = True, "keyword"
    elif mtype in ("image", "video", "document") and acc.assistant_enabled and not conv.bot_paused:
        conv.needs_human, why = True, "photo"  # the bot can't see it: a person checks it
    if conv.needs_human and not was_human and handoffs is not None:
        handoffs.append((conv.id, why, mtype))
    db.commit()
    MetaClient(acc).mark_read(wamid or "")
    if order:
        if order_jobs is not None:
            order_jobs.append(msg.id)
        else:
            accounts_wa.capture(msg.id)
        return conv, False
    bots = acc.assistant_enabled or conv.flow_id or _has_live_flows(db, acc.org_id) or button_action(db, conv, text) is not None
    reply = bool(bots and not conv.bot_paused and not conv.needs_human and mtype != "reaction")
    if voice is not None:
        if voice_jobs is not None:
            voice_jobs.append((msg.id, reply))
        return conv, False
    return conv, reply


def _has_live_flows(db: Session, org_id: int) -> bool:
    return db.scalar(select(WaFlow.id).where(WaFlow.org_id == org_id, WaFlow.status == "live").limit(1)) is not None


BUTTON_TAP_WINDOW = timedelta(days=30)


def button_action(db: Session, conv: WaConversation, text: str | None) -> dict | None:
    """The CRM action set on a template quick-reply button ("Start a flow" / "AI reply") that this message taps.
    Meta delivers a tap as the button's text, so it is matched against the last template sent in this chat."""
    said = (text or "").strip().casefold()
    if not said:
        return None
    sent = db.scalar(
        select(WaMessage.template_name)
        .where(WaMessage.conversation_id == conv.id, WaMessage.direction == "out", WaMessage.type == "template",
               WaMessage.created_at >= utcnow() - BUTTON_TAP_WINDOW)
        .order_by(WaMessage.created_at.desc(), WaMessage.id.desc()).limit(1)
    )
    if not sent:
        return None
    for tpl in db.scalars(select(WaTemplate).where(WaTemplate.org_id == conv.org_id, WaTemplate.name == sent)):
        for b in tpl.buttons or []:
            if b.get("type") == "QUICK_REPLY" and b.get("action") in ("flow", "ai") and (b.get("text") or "").strip().casefold() == said:
                return b
    return None


def handle_webhook(db: Session, payload: dict, voice_jobs: list[tuple[int, bool]] | None = None,
                   order_jobs: list[int] | None = None, handoffs: list[tuple[int, str, str | None]] | None = None) -> list[int]:
    """Process a Meta webhook body. Returns conversation ids the assistant should answer.
    Voice notes to transcribe are added to `voice_jobs` as (message id, reply afterwards); dealers' orders to `order_jobs`;
    hand-offs to `handoffs`."""
    to_answer: list[int] = []
    for entry in payload.get("entry", []):
        for change in entry.get("changes", []):
            v = change.get("value", {})
            pnid = (v.get("metadata") or {}).get("phone_number_id")
            acc = db.scalar(select(WaAccount).where(WaAccount.phone_number_id == pnid, WaAccount.mode == "live")) if pnid else None
            if not acc:
                continue
            acc.last_webhook_at = utcnow()
            names = {c.get("wa_id"): (c.get("profile") or {}).get("name") for c in v.get("contacts", [])}
            for msg in v.get("messages", []):
                if msg.get("type") in ("reaction", "system", "unsupported", "ephemeral"):
                    continue
                mtype, text = _text_of(msg)
                wa_id = msg.get("from", "")
                ts = datetime.fromtimestamp(int(msg.get("timestamp", time.time())), tz=utcnow().tzinfo)
                media = msg.get(mtype) if mtype in ("image", "video", "document", "audio", "sticker") else None
                conv, reply = ingest_inbound(db, acc, wa_id, names.get(wa_id), text, mtype=mtype, wamid=msg.get("id"), at=ts,
                                             media_id=(media or {}).get("id"), media_mime=(media or {}).get("mime_type"),
                                             voice_jobs=voice_jobs, order_jobs=order_jobs, handoffs=handoffs)
                if reply and conv:
                    to_answer.append(conv.id)
            for st in v.get("statuses", []):
                apply_status(db, acc.org_id, st.get("id"), st.get("status"), (st.get("errors") or [{}])[0])
            db.commit()
    return to_answer


def apply_status(db: Session, org_id: int, wamid: str | None, status: str | None, err: dict | None = None) -> None:
    if not wamid or status not in STATUS_RANK:
        return
    detail = None
    if status == "failed" and err:
        from app.whatsapp.meta import FRIENDLY

        detail = FRIENDLY.get(err.get("code"), (err.get("error_data") or {}).get("details") or err.get("title") or err.get("message"))
    m = db.scalar(select(WaMessage).where(WaMessage.org_id == org_id, WaMessage.wamid == wamid))
    if m and (status == "failed" or STATUS_RANK[status] > STATUS_RANK.get(m.status, 0)):
        m.status, m.error = status, detail or m.error
    r = db.scalar(select(WaRecipient).where(WaRecipient.wamid == wamid))
    if r and r.status != "replied" and (status == "failed" or STATUS_RANK[status] > STATUS_RANK.get(r.status, 0)):
        r.status, r.error = status, detail or r.error


# ------------------------------------------------------------------ assistant
def history_of(db: Session, conv_id: int, limit: int = 30) -> list[tuple[str, str]]:
    msgs = db.scalars(select(WaMessage).where(WaMessage.conversation_id == conv_id, WaMessage.status != "draft")
                      .order_by(WaMessage.created_at.desc(), WaMessage.id.desc()).limit(limit))
    return [("customer" if m.direction == "in" else "business", m.body or "") for m in reversed(list(msgs))]


def lead_block(lead: Lead | None) -> str:
    if not lead:
        return "<lead>New contact, nothing known yet.</lead>"
    from app.lead_fields import lead_details

    return (f"<lead>Name: {lead.name} | stage: {lead.stage} | city: {lead.city or '?'} | requirement: {lead.requirement or '?'} | "
            f"budget: {lead.budget or '?'}. {lead_details(lead)}</lead>")


def knowledge_for(db: Session, org_id: int, history: list[tuple[str, str]]) -> str:
    """The company's knowledge that matches what the customer has been asking (their last few messages)."""
    asked = " ".join(t for w, t in history[-6:] if w == "customer")
    return kb.context(db, org_id, asked)


def run_assistant(acc: WaAccount, org: Organization, history: list[tuple[str, str]], lead: Lead | None,
                  knowledge: str = "") -> wai.AssistantReply:
    llm = get_llm()
    if llm is None:
        raise AIError("AI is not configured (GEMINI_API_KEY).", retryable=False)
    prompt = f"{lead_block(lead)}\n{wai.chat_block(history)}\n\nWrite the next Business message. Return the JSON."
    out = llm.generate_structured(system=wai.assistant_system(acc, org, knowledge), prompt=prompt, schema=wai.AssistantReply)
    out.reply = out.reply.strip()[:1500]
    return out


# ------------------------------------------------------------------ chatbot flows
FLOW_TIMEOUT = timedelta(hours=24)


def send_flow_reply(db: Session, acc: WaAccount, conv: WaConversation, r: fl.Reply) -> None:
    """One flow message: WhatsApp buttons/list when it has options, plain text otherwise."""
    if conv.opted_out:
        return
    body = fl.as_text(r)
    try:
        wamid = MetaClient(acc).send_interactive(conv.wa_id, r.text, r.options) if r.options else MetaClient(acc).send_text(conv.wa_id, r.text)
    except MetaError as e:
        _add(db, conv, direction="out", type="text", body=body, status="failed", error=e.message, sender="flow")
        return
    _add(db, conv, direction="out", type="interactive" if r.options else "text", body=body, wamid=wamid, status="sent", sender="flow")
    conv.unread = 0


def run_flows(db: Session, acc: WaAccount, conv: WaConversation, text: str) -> bool:
    """Continue the customer's current flow, or start one whose trigger keyword they sent. True if a flow replied."""
    if conv.flow_id and conv.flow_at and conv.flow_at < utcnow() - FLOW_TIMEOUT:
        conv.flow_id = conv.flow_node = None  # abandoned long ago
    live = list(db.scalars(select(WaFlow).where(WaFlow.org_id == acc.org_id, WaFlow.status == "live").order_by(WaFlow.updated_at.desc())))
    trigger = next((f for f in live if fl.matches_keyword(text, f.keywords)), None)
    current = db.get(WaFlow, conv.flow_id) if conv.flow_id else None
    if current and current.status != "live" and not conv.flow_by_button:
        current = None  # switched off mid-chat (a flow a template button started runs on while in standby)
    if trigger and (not current or trigger.id != current.id or not conv.flow_node):
        flow, out = trigger, fl.begin(trigger.nodes)  # a trigger word always (re)starts its flow
        flow.runs = (flow.runs or 0) + 1
        conv.flow_by_button = False
    elif current and conv.flow_node:
        flow, out = current, fl.step(current.nodes, conv.flow_node, text)
    else:
        conv.flow_id = conv.flow_node = None
        return False
    _apply_flow(db, acc, conv, flow, out)
    return True


def start_flow(db: Session, acc: WaAccount, conv: WaConversation, flow_id: object) -> bool:
    """A template button set to "Start a flow" was tapped: run that flow from its start, live or standby."""
    flow = db.get(WaFlow, flow_id) if isinstance(flow_id, int) else None
    if not flow or flow.org_id != conv.org_id or not flow.nodes:
        return False
    flow.runs = (flow.runs or 0) + 1
    conv.flow_by_button = True
    _apply_flow(db, acc, conv, flow, fl.begin(flow.nodes))
    return True


def _apply_flow(db: Session, acc: WaAccount, conv: WaConversation, flow: WaFlow, out: fl.Outcome) -> None:
    """Send a flow step's messages, save its answers into the lead and move the chat to the next node."""
    for r in out.replies:
        send_flow_reply(db, acc, conv, r)
    if out.saves:
        org = db.get(Organization, conv.org_id)
        lead = db.get(Lead, conv.lead_id) if conv.lead_id else create_lead_from_conv(db, conv)
        changed = apply_fields(lead, out.saves, org, only_empty=False)
        if changed:
            db.add(Activity(org_id=lead.org_id, lead_id=lead.id, type=ActivityType.system,
                            content=f"WhatsApp flow '{flow.name}' saved: " + ", ".join(changed)))
            lead.score = compute_score(lead)
    if out.ended:
        flow.completed = (flow.completed or 0) + 1
        conv.flow_id = conv.flow_node = None
        conv.flow_by_button = False
    else:
        conv.flow_id, conv.flow_node = flow.id, out.node_id
    conv.flow_at = utcnow()
    db.commit()
    if out.handoff:  # the flow's own step already told the customer
        handoff.hand_off(db, acc, conv, "flow", tell_customer=False)


def assistant_reply(conv_id: int) -> None:
    """Background job after an inbound message: a chatbot flow answers if one applies, otherwise the AI assistant
    answers, captures details and hands off when needed."""
    with SessionLocal() as db:
        conv = db.get(WaConversation, conv_id)
        if not conv:
            return
        acc = get_account(db, conv.org_id)
        if conv.bot_paused or conv.opted_out or conv.needs_human:
            return
        last = db.scalar(select(WaMessage).where(WaMessage.conversation_id == conv.id).order_by(WaMessage.created_at.desc(), WaMessage.id.desc()).limit(1))
        inbound = (last.body or "") if last and last.direction == "in" else None
        tap = button_action(db, conv, inbound) if inbound is not None else None
        if tap and tap.get("action") == "flow" and start_flow(db, acc, conv, tap.get("start_flow")):
            return
        force_ai = bool(tap and tap.get("action") == "ai")  # the button asks for the assistant, even when it is switched off
        if force_ai:
            conv.flow_id = conv.flow_node = None
            conv.flow_by_button = False
        elif inbound is not None and run_flows(db, acc, conv, inbound):
            return
        if not (acc.assistant_enabled or force_ai) or conv.bot_paused or conv.needs_human or conv.opted_out:
            db.commit()
            return
        org = db.get(Organization, conv.org_id)
        lead = db.get(Lead, conv.lead_id) if conv.lead_id else None
        limit = handoff.settings(acc)["after"]
        if limit and bot_replies_since_person(db, conv.id) >= limit:  # many questions: a person answers now (no AI call)
            handoff.hand_off(db, acc, conv, "limit")
            return
        hist = history_of(db, conv.id)
        first_contact = sum(1 for w, _ in hist if w == "business") == 0
        try:
            with billing.metered(conv.org_id, "wa_auto_reply", ref=f"conv:{conv.id}"):
                out = run_assistant(acc, org, hist, lead, knowledge_for(db, conv.org_id, hist))
        except billing.NoCredits as e:  # wallet empty: a person takes over instead of the bot going silent
            log.warning("assistant skipped for conv %s: %s", conv_id, e.message)
            handoff.hand_off(db, acc, conv, "no_credits")
            return
        except AIError as e:
            log.warning("assistant failed for conv %s: %s", conv_id, e.message)
            handoff.hand_off(db, acc, conv, "ai_error")
            return
        text = out.reply
        if first_contact and acc.welcome_message and acc.welcome_message.strip():
            text = acc.welcome_message.strip() + "\n\n" + text
        if lead and acc.auto_fill_leads and out.captured:
            changed = apply_fields(lead, {c.field: c.value for c in out.captured}, org)
            if changed:
                db.add(Activity(org_id=lead.org_id, lead_id=lead.id, type=ActivityType.system,
                                content="WhatsApp assistant filled: " + ", ".join(changed)))
        if lead and out.interest == "hot" and "whatsapp-hot" not in (lead.tags or []):
            lead.tags = [*(lead.tags or []), "whatsapp-hot"]
        if out.unanswered.strip():  # AI Support learns: the owner answers it once in Knowledge
            kb.record_question(db, conv.org_id, conv.id, out.unanswered)
        if out.complaint and acc.auto_ticket is not False:
            open_complaint_ticket(db, conv, lead, hist)
        db.commit()
        if text and acc.approve_mode:  # staff check every AI reply before it goes out
            save_draft(db, conv, text)
        elif text:
            try:
                send_text(db, acc, conv, text, sender="assistant")
            except SendError as e:
                log.warning("assistant send failed for conv %s: %s", conv_id, e.message)
        if out.needs_human:  # the AI's reply already says a person will help
            handoff.hand_off(db, acc, conv, "ai", purpose=out.purpose, tell_customer=False)
        elif out.interest == "hot" and handoff.settings(acc)["on_hot"]:
            handoff.hand_off(db, acc, conv, "hot", purpose=out.purpose)


def bot_replies_since_person(db: Session, conv_id: int) -> int:
    """How many messages the assistant has sent since a team member last wrote in this chat."""
    rows = db.scalars(select(WaMessage.sender).where(WaMessage.conversation_id == conv_id, WaMessage.direction == "out", WaMessage.status != "draft")
                      .order_by(WaMessage.created_at.desc(), WaMessage.id.desc()).limit(200)).all()
    n = 0
    for s in rows:
        if s == "user":
            break
        n += s == "assistant"
    return n


def save_draft(db: Session, conv: WaConversation, text: str) -> WaMessage:
    """Approve mode: keep the AI's reply as a draft in the chat (not sent). Only the newest draft is kept."""
    for old in db.scalars(select(WaMessage).where(WaMessage.conversation_id == conv.id, WaMessage.status == "draft")):
        db.delete(old)
    m = WaMessage(org_id=conv.org_id, conversation_id=conv.id, direction="out", type="text", body=text, status="draft", sender="assistant")
    db.add(m)
    db.commit()
    return m


def drop_drafts(db: Session, conv_id: int) -> None:
    for old in db.scalars(select(WaMessage).where(WaMessage.conversation_id == conv_id, WaMessage.status == "draft")):
        db.delete(old)


def open_complaint_ticket(db: Session, conv: WaConversation, lead: Lead | None, hist: list[tuple[str, str]]):
    """A customer complained on WhatsApp: open a Support Desk ticket (one open ticket per chat)."""
    from sqlalchemy.exc import IntegrityError

    from app.ticket_models import ACTIVE_STATUSES, Ticket, TicketPriority, TicketType, due_for

    if conv.complaint_ticket_id:
        old = db.get(Ticket, conv.complaint_ticket_id)
        if old and old.status in ACTIVE_STATUSES:
            return old
    said = [x for w, x in hist[-8:] if w == "customer"]
    who = conv.name or (lead.name if lead else "") or "Customer"
    desc = (f"Complaint from {who} (+{conv.wa_id}) on WhatsApp. Open the chat: /whatsapp?c={conv.id}\n\n"
            "What the customer said:\n" + "\n".join(f"- {x[:500]}" for x in said))
    assignee = conv.assigned_to or (lead.owner_id if lead else None)
    now = utcnow()
    for attempt in range(3):
        number = (db.scalar(select(func.max(Ticket.number)).where(Ticket.org_id == conv.org_id)) or 0) + 1
        t = Ticket(org_id=conv.org_id, number=number, type=TicketType.support, category="customer_complaint",
                   subject=f"WhatsApp complaint: {who}"[:200], description=desc[:5000], priority=TicketPriority.high,
                   assignee_id=assignee, lead_id=lead.id if lead else None, due_at=due_for(TicketPriority.high, now),
                   created_at=now, updated_at=now)
        try:
            with db.begin_nested():  # a savepoint: a clash on the number doesn't undo the rest of this reply's changes
                db.add(t)
            break
        except IntegrityError:
            if attempt == 2:
                return None
    conv.complaint_ticket_id = t.id
    if lead:
        db.add(Activity(org_id=lead.org_id, lead_id=lead.id, type=ActivityType.system, content=f"Complaint ticket #{t.number} opened from WhatsApp."))
    return t


# ------------------------------------------------------------------ campaigns
def audience_leads(db: Session, org_id: int, aud: dict):
    q = select(Lead).where(Lead.org_id == org_id, Lead.phone.is_not(None))
    if aud.get("lead_ids"):
        q = q.where(Lead.id.in_(aud["lead_ids"]))
    if aud.get("stages"):
        q = q.where(Lead.stage.in_(aud["stages"]))
    if aud.get("sources"):
        q = q.where(Lead.source.in_(aud["sources"]))
    if aud.get("owner_ids"):
        q = q.where(Lead.owner_id.in_(aud["owner_ids"]))
    if aud.get("cities"):
        q = q.where(or_(*[Lead.city.ilike(c) for c in aud["cities"]]))
    return db.scalars(q.order_by(Lead.id)).all()


@dataclass
class Target:
    """One campaign recipient: a CRM lead, or a number typed / uploaded from Excel (maybe matching a lead)."""
    name: str | None
    phone: str
    lead: Lead | None = None
    extra: dict = field(default_factory=dict)


def audience_targets(db: Session, org_id: int, aud: dict) -> list[Target]:
    if aud.get("mode") != "contacts":
        return [Target(lead.name, lead.phone, lead) for lead in audience_leads(db, org_id, aud)]
    rows = aud.get("contacts") or []
    phones = {"+" + w for r in rows if (w := wa_digits(r.get("phone")))}
    known = {}
    if phones:
        for lead in db.scalars(select(Lead).where(Lead.org_id == org_id, Lead.phone.in_(phones))):
            known.setdefault(lead.phone, lead)
    out = []
    for r in rows:
        w = wa_digits(r.get("phone"))
        lead = known.get("+" + w) if w else None
        name = (r.get("name") or "").strip() or (lead.name if lead else None)
        out.append(Target(name, str(r.get("phone") or ""), lead, dict(r.get("extra") or {})))
    return out


STD_FIELDS = ("name", "city", "company", "requirement", "budget", "source")


def resolve_params(variables: list[dict], who, org: Organization) -> list[str]:
    """Values for {{1}}, {{2}}… for one recipient (a Lead or a Target)."""
    if isinstance(who, Lead):
        who = Target(who.name, who.phone, who)
    lead = who.lead
    extra = {str(k).strip().lower(): str(v) for k, v in (who.extra or {}).items() if v not in (None, "")}
    name = (who.name or "").strip()
    out = []
    for v in variables:
        if v.get("source") == "text":
            out.append(str(v.get("value") or ""))
            continue
        key = v.get("value") or ""
        if key.lower() in extra:
            val = extra[key.lower()]
        elif key == "first_name":
            val = name.split()[0] if name and not name.startswith("+") else ""
        elif key == "name":
            val = name if not name.startswith("+") else ""
        elif key == "company_name":
            val = org.name
        elif lead is not None and key in STD_FIELDS:
            val = getattr(lead, key) or ""
        elif lead is not None:
            val = (lead.custom_fields or {}).get(key, "")
        else:
            val = ""
        out.append(str(val or v.get("fallback") or "").strip())
    return out


def audience_summary(db: Session, org_id: int, aud: dict, variables: list[dict] | None = None) -> dict:
    org = db.get(Organization, org_id)
    targets = audience_targets(db, org_id, aud)
    opted = set(db.scalars(select(WaConversation.wa_id).where(WaConversation.org_id == org_id, WaConversation.opted_out.is_(True))))
    seen, ok, bad_phone, out_ct, missing = set(), [], 0, 0, 0
    for t in targets:
        w = wa_digits(t.phone)
        if not w:
            bad_phone += 1
            continue
        if w in opted:
            out_ct += 1
            continue
        if w in seen:
            continue
        seen.add(w)
        if variables and any(not p for p in resolve_params(variables, t, org)):
            missing += 1
            continue
        ok.append(t)
    return {"leads": ok, "matched": len(targets), "opted_out": out_ct, "invalid_phone": bad_phone, "missing_values": missing}


def launch(db: Session, camp: WaCampaign, when: datetime | None) -> None:
    summary = audience_summary(db, camp.org_id, camp.audience or {}, camp.variables)
    org = db.get(Organization, camp.org_id)
    for t in summary["leads"]:
        db.add(WaRecipient(campaign_id=camp.id, lead_id=t.lead.id if t.lead else None, wa_id=wa_digits(t.phone), name=t.name,
                           params=resolve_params(camp.variables or [], t, org)))
    camp.scheduled_at = when
    camp.status = "scheduled" if when and when > utcnow() else "running"
    if camp.status == "running":
        camp.started_at = utcnow()
    db.commit()


_lock = threading.Lock()


def process_campaign(campaign_id: int, *, sleep: bool = True) -> None:
    """Send pending messages for one running campaign, rate-limited. Safe to call repeatedly."""
    with _lock, SessionLocal() as db:
        camp = db.get(WaCampaign, campaign_id)
        if not camp or camp.status != "running":
            return
        acc = get_account(db, camp.org_id)
        tpl = db.get(WaTemplate, camp.template_id) if camp.template_id else None
        gap = 0 if acc.mode != "live" or not sleep else 1 / max(0.5, get_settings().wa_campaign_rate)
        pending = db.scalars(select(WaRecipient).where(WaRecipient.campaign_id == camp.id, WaRecipient.status == "pending").order_by(WaRecipient.id)).all()
        for i, r in enumerate(pending):
            db.refresh(camp)
            if camp.status != "running":
                return  # cancelled mid-way
            if not tpl:
                r.status, r.error = "failed", "Template was deleted"
                continue
            conv = conversation_for(db, camp.org_id, r.wa_id, r.name)
            if not conv.lead_id and r.lead_id:
                conv.lead_id = r.lead_id
            try:
                m = send_template(db, acc, conv, tpl, r.params, sender="campaign", campaign_id=camp.id, commit=False)
                r.status, r.wamid, r.sent_at = "sent", m.wamid, utcnow()
            except SendError as e:
                r.status, r.error, r.sent_at = "failed", e.message, utcnow()
                if "token" in e.message.lower():  # every send would fail the same way
                    db.commit()
                    break
            if i % 20 == 0:
                db.commit()
            if gap:
                time.sleep(gap)
        db.commit()
        left = db.scalar(select(WaRecipient.id).where(WaRecipient.campaign_id == camp.id, WaRecipient.status == "pending").limit(1))
        if not left and camp.status == "running":
            camp.status, camp.finished_at = "done", utcnow()
            db.commit()


def process_due() -> None:
    """Start scheduled campaigns that are due, and resume running ones (e.g. after a restart)."""
    with SessionLocal() as db:
        now = utcnow()
        for c in db.scalars(select(WaCampaign).where(WaCampaign.status == "scheduled", WaCampaign.scheduled_at <= now)):
            c.status, c.started_at = "running", now
        db.commit()
        ids = list(db.scalars(select(WaCampaign.id).where(WaCampaign.status == "running")))
    for cid in ids:
        try:
            process_campaign(cid)
        except Exception:  # keep the worker alive
            log.exception("campaign %s failed", cid)


def start_worker(stop: threading.Event) -> threading.Thread:
    def loop():
        while not stop.wait(get_settings().wa_worker_idle_seconds):
            try:
                process_due()
            except Exception:
                log.exception("whatsapp worker")

    t = threading.Thread(target=loop, name="wa-campaigns", daemon=True)
    t.start()
    return t
