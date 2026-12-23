"""WhatsApp Business (Meta Cloud API) data: the connected number, chats, templates and campaigns.

Every row carries org_id like the rest of the CRM. Secrets (access token, app secret) are stored
encrypted; see app/whatsapp/crypto.py.
"""

from datetime import datetime

from sqlalchemy import JSON, Boolean, ForeignKey, Integer, String, Text, UniqueConstraint
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.core.database import Base, UTCDateTime, utcnow


class WaAccount(Base):
    """One WhatsApp Business number per company, plus its AI assistant settings."""

    __tablename__ = "wa_accounts"

    id: Mapped[int] = mapped_column(primary_key=True)
    org_id: Mapped[int] = mapped_column(ForeignKey("organizations.id", ondelete="CASCADE"), unique=True, index=True)
    # test = nothing leaves the CRM (try every feature without Meta); live = real WhatsApp via Meta.
    mode: Mapped[str] = mapped_column(String(10), default="test")
    phone_number_id: Mapped[str | None] = mapped_column(String(40), index=True)
    waba_id: Mapped[str | None] = mapped_column(String(40))
    access_token_enc: Mapped[str | None] = mapped_column(Text)
    app_secret_enc: Mapped[str | None] = mapped_column(Text)
    verify_token: Mapped[str] = mapped_column(String(64), index=True)
    display_phone: Mapped[str | None] = mapped_column(String(30))
    verified_name: Mapped[str | None] = mapped_column(String(200))
    quality_rating: Mapped[str | None] = mapped_column(String(20))
    status: Mapped[str] = mapped_column(String(20), default="not_connected")  # not_connected | connected | error
    status_detail: Mapped[str | None] = mapped_column(String(500))
    last_webhook_at: Mapped[datetime | None] = mapped_column(UTCDateTime)
    api_key_hash: Mapped[str | None] = mapped_column(String(128), index=True)
    api_key_hint: Mapped[str | None] = mapped_column(String(20))

    # AI assistant
    assistant_enabled: Mapped[bool] = mapped_column(Boolean, default=False)
    assistant_name: Mapped[str] = mapped_column(String(60), default="Assistant")
    business_info: Mapped[str | None] = mapped_column(Text)  # what the bot may say: products, prices, timings, address
    assistant_language: Mapped[str] = mapped_column(String(20), default="auto")  # auto | english | tanglish | tamil | hindi
    handoff_keywords: Mapped[list[str]] = mapped_column(JSON, default=list)
    welcome_message: Mapped[str | None] = mapped_column(Text)
    system_prompt: Mapped[str | None] = mapped_column(Text)  # the company's own instructions for the assistant
    auto_create_leads: Mapped[bool] = mapped_column(Boolean, default=True)
    auto_fill_leads: Mapped[bool] = mapped_column(Boolean, default=True)
    # Hand-off to the team (see app/whatsapp/handoff.py). NULL on older rows = the defaults in handoff.settings().
    handoff_alerts: Mapped[bool | None] = mapped_column(Boolean, default=True)  # WhatsApp alert to the rep / owner
    handoff_after: Mapped[int | None] = mapped_column(Integer, default=8)  # bot replies before a person takes over (0 = no limit)
    handoff_on_hot: Mapped[bool | None] = mapped_column(Boolean, default=True)  # hand a hot lead over straight away
    handoff_message: Mapped[str | None] = mapped_column(Text)  # what the bot tells the customer; {name} = first name
    # AI Support (see app/whatsapp/knowledge.py and app/api/ai_support.py). NULL on older rows = defaults.
    approve_mode: Mapped[bool | None] = mapped_column(Boolean, default=False)  # AI writes drafts, staff approve before sending
    auto_ticket: Mapped[bool | None] = mapped_column(Boolean, default=True)  # a complaint opens a Support Desk ticket
    minutes_per_reply: Mapped[int | None] = mapped_column(Integer, default=2)  # staff time one AI reply saves (dashboard)
    staff_hourly_cost: Mapped[int | None] = mapped_column(Integer, default=150)  # ₹ per staff hour (dashboard)
    created_at: Mapped[datetime] = mapped_column(UTCDateTime, default=utcnow)
    updated_at: Mapped[datetime] = mapped_column(UTCDateTime, default=utcnow, onupdate=utcnow)


class WaConversation(Base):
    """One chat per customer number."""

    __tablename__ = "wa_conversations"
    __table_args__ = (UniqueConstraint("org_id", "wa_id"),)

    id: Mapped[int] = mapped_column(primary_key=True)
    org_id: Mapped[int] = mapped_column(ForeignKey("organizations.id", ondelete="CASCADE"), index=True)
    wa_id: Mapped[str] = mapped_column(String(20))  # digits only, e.g. 919840011111
    name: Mapped[str | None] = mapped_column(String(200))
    lead_id: Mapped[int | None] = mapped_column(ForeignKey("leads.id", ondelete="SET NULL"), index=True)
    assigned_to: Mapped[int | None] = mapped_column(ForeignKey("users.id"), index=True)
    status: Mapped[str] = mapped_column(String(12), default="open")  # open | closed
    needs_human: Mapped[bool] = mapped_column(Boolean, default=False)
    bot_paused: Mapped[bool] = mapped_column(Boolean, default=False)
    opted_out: Mapped[bool] = mapped_column(Boolean, default=False)
    unread: Mapped[int] = mapped_column(Integer, default=0)
    last_message_at: Mapped[datetime | None] = mapped_column(UTCDateTime, index=True)
    last_inbound_at: Mapped[datetime | None] = mapped_column(UTCDateTime)
    last_preview: Mapped[str | None] = mapped_column(String(200))
    # Chatbot flow the customer is inside right now (Flow Templates), and the node waiting for their reply
    flow_id: Mapped[int | None] = mapped_column(ForeignKey("wa_flows.id", ondelete="SET NULL"))
    flow_node: Mapped[str | None] = mapped_column(String(40))
    flow_at: Mapped[datetime | None] = mapped_column(UTCDateTime)
    # True when a template button started that flow: it then runs to the end even if the flow is in standby
    flow_by_button: Mapped[bool | None] = mapped_column(Boolean, default=False)
    # Support Desk ticket the AI opened for a complaint in this chat (one open ticket per chat)
    complaint_ticket_id: Mapped[int | None] = mapped_column(ForeignKey("tickets.id", ondelete="SET NULL"))
    # Contact details (WhatsApp → Contacts). Every number you message or that messages you is a contact.
    email: Mapped[str | None] = mapped_column(String(200))
    tags: Mapped[list[str] | None] = mapped_column(JSON)
    notes: Mapped[str | None] = mapped_column(Text)
    created_at: Mapped[datetime] = mapped_column(UTCDateTime, default=utcnow)

    lead = relationship("Lead")
    assignee = relationship("User")


class WaMessage(Base):
    __tablename__ = "wa_messages"

    id: Mapped[int] = mapped_column(primary_key=True)
    org_id: Mapped[int] = mapped_column(ForeignKey("organizations.id", ondelete="CASCADE"), index=True)
    conversation_id: Mapped[int] = mapped_column(ForeignKey("wa_conversations.id", ondelete="CASCADE"), index=True)
    direction: Mapped[str] = mapped_column(String(3))  # in | out
    type: Mapped[str] = mapped_column(String(20), default="text")  # text | template | image | document | audio | ...
    body: Mapped[str | None] = mapped_column(Text)
    template_name: Mapped[str | None] = mapped_column(String(120))
    wamid: Mapped[str | None] = mapped_column(String(160), index=True)
    status: Mapped[str] = mapped_column(String(12), default="sent")  # received | queued | sent | delivered | read | failed
    error: Mapped[str | None] = mapped_column(String(500))
    sender: Mapped[str] = mapped_column(String(12), default="customer")  # customer | user | assistant | campaign | api
    user_id: Mapped[int | None] = mapped_column(ForeignKey("users.id"))
    campaign_id: Mapped[int | None] = mapped_column(ForeignKey("wa_campaigns.id", ondelete="SET NULL"), index=True)
    created_at: Mapped[datetime] = mapped_column(UTCDateTime, default=utcnow, index=True)
    # Incoming media (Meta media id + MIME type); the file itself is downloaded on demand.
    media_id: Mapped[str | None] = mapped_column(String(80))
    media_mime: Mapped[str | None] = mapped_column(String(80))
    # Voice Note Intelligence result for an incoming audio message (see app/whatsapp/voice.py):
    # {status: processing|done|failed, error, file, transcript, duration, engine, summary, language, intent,
    #  interest, sentiment, captured: [{field, label, value}], applied: [labels], next_step, suggested_reply, model}
    voice: Mapped[dict | None] = mapped_column(JSON)

    user = relationship("User")


class WaTemplate(Base):
    """Message templates. Meta must approve a template before it can start a chat or go in a campaign."""

    __tablename__ = "wa_templates"
    __table_args__ = (UniqueConstraint("org_id", "name", "language"),)

    id: Mapped[int] = mapped_column(primary_key=True)
    org_id: Mapped[int] = mapped_column(ForeignKey("organizations.id", ondelete="CASCADE"), index=True)
    name: Mapped[str] = mapped_column(String(120))  # lowercase_with_underscores
    language: Mapped[str] = mapped_column(String(10), default="en")
    category: Mapped[str] = mapped_column(String(20), default="MARKETING")  # MARKETING | UTILITY
    header: Mapped[str | None] = mapped_column(String(60))
    body: Mapped[str] = mapped_column(Text)
    footer: Mapped[str | None] = mapped_column(String(60))
    # [{type: QUICK_REPLY|URL|PHONE_NUMBER|FLOW|OTP, text, url?, phone?}]. A QUICK_REPLY may also carry a CRM-only
    # action for when the customer taps it: {action: "flow", start_flow: <WaFlow id>} or {action: "ai"}. Meta never sees these.
    buttons: Mapped[list[dict]] = mapped_column(JSON, default=list)
    examples: Mapped[list[str]] = mapped_column(JSON, default=list)  # sample values for {{1}}, {{2}}… (Meta needs them)
    status: Mapped[str] = mapped_column(String(20), default="PENDING")  # PENDING | APPROVED | REJECTED | PAUSED | DISABLED
    meta_id: Mapped[str | None] = mapped_column(String(40))
    reason: Mapped[str | None] = mapped_column(String(500))
    created_at: Mapped[datetime] = mapped_column(UTCDateTime, default=utcnow)
    updated_at: Mapped[datetime] = mapped_column(UTCDateTime, default=utcnow, onupdate=utcnow)


class WaCampaign(Base):
    __tablename__ = "wa_campaigns"

    id: Mapped[int] = mapped_column(primary_key=True)
    org_id: Mapped[int] = mapped_column(ForeignKey("organizations.id", ondelete="CASCADE"), index=True)
    name: Mapped[str] = mapped_column(String(120))
    template_id: Mapped[int | None] = mapped_column(ForeignKey("wa_templates.id", ondelete="SET NULL"))
    audience: Mapped[dict] = mapped_column(JSON, default=dict)  # {stages, sources, owner_ids, cities, lead_ids}
    variables: Mapped[list[dict]] = mapped_column(JSON, default=list)  # [{source: field|text, value}] for {{1}}, {{2}}…
    status: Mapped[str] = mapped_column(String(12), default="draft")  # draft | scheduled | running | done | cancelled
    scheduled_at: Mapped[datetime | None] = mapped_column(UTCDateTime, index=True)
    started_at: Mapped[datetime | None] = mapped_column(UTCDateTime)
    finished_at: Mapped[datetime | None] = mapped_column(UTCDateTime)
    created_by: Mapped[int | None] = mapped_column(ForeignKey("users.id"))
    created_at: Mapped[datetime] = mapped_column(UTCDateTime, default=utcnow)

    template = relationship("WaTemplate")


class WaRecipient(Base):
    __tablename__ = "wa_campaign_recipients"

    id: Mapped[int] = mapped_column(primary_key=True)
    campaign_id: Mapped[int] = mapped_column(ForeignKey("wa_campaigns.id", ondelete="CASCADE"), index=True)
    lead_id: Mapped[int | None] = mapped_column(ForeignKey("leads.id", ondelete="SET NULL"))
    wa_id: Mapped[str] = mapped_column(String(20))
    name: Mapped[str | None] = mapped_column(String(200))
    params: Mapped[list[str]] = mapped_column(JSON, default=list)
    status: Mapped[str] = mapped_column(String(12), default="pending")  # pending | sent | delivered | read | replied | failed
    wamid: Mapped[str | None] = mapped_column(String(160), index=True)
    error: Mapped[str | None] = mapped_column(String(500))
    sent_at: Mapped[datetime | None] = mapped_column(UTCDateTime)


class WaFlow(Base):
    """A chatbot conversation flow (Flow Templates): trigger keywords start it, nodes send messages with reply
    options, ask questions that fill lead fields, and hand over to a person. See app/whatsapp/flows.py."""

    __tablename__ = "wa_flows"

    id: Mapped[int] = mapped_column(primary_key=True)
    org_id: Mapped[int] = mapped_column(ForeignKey("organizations.id", ondelete="CASCADE"), index=True)
    name: Mapped[str] = mapped_column(String(120))
    description: Mapped[str | None] = mapped_column(Text)
    category: Mapped[str] = mapped_column(String(40), default="Other")
    status: Mapped[str] = mapped_column(String(12), default="standby")  # live | standby
    keywords: Mapped[list[str]] = mapped_column(JSON, default=list)
    nodes: Mapped[list[dict]] = mapped_column(JSON, default=list)
    runs: Mapped[int] = mapped_column(Integer, default=0)
    completed: Mapped[int] = mapped_column(Integer, default=0)
    created_by: Mapped[int | None] = mapped_column(ForeignKey("users.id"))
    created_at: Mapped[datetime] = mapped_column(UTCDateTime, default=utcnow)
    updated_at: Mapped[datetime] = mapped_column(UTCDateTime, default=utcnow, onupdate=utcnow)


class WaHandoff(Base):
    """The bot handed a chat to a person: who was alerted on WhatsApp, and what they did from the alert's call page.
    `token` is the private key in the alert's "Call & follow up" link (/h/<token>), so that page needs no login."""

    __tablename__ = "wa_handoffs"

    id: Mapped[int] = mapped_column(primary_key=True)
    org_id: Mapped[int] = mapped_column(ForeignKey("organizations.id", ondelete="CASCADE"), index=True)
    conversation_id: Mapped[int] = mapped_column(ForeignKey("wa_conversations.id", ondelete="CASCADE"), index=True)
    lead_id: Mapped[int | None] = mapped_column(ForeignKey("leads.id", ondelete="SET NULL"))
    user_id: Mapped[int | None] = mapped_column(ForeignKey("users.id"))  # who was alerted
    reason: Mapped[str] = mapped_column(String(20))  # keyword | ai | limit | hot | photo | flow | voice | no_credits | ai_error
    purpose: Mapped[str | None] = mapped_column(String(300))
    token: Mapped[str] = mapped_column(String(48), unique=True, index=True)
    status: Mapped[str] = mapped_column(String(16), default="pending")  # sent | failed | no_phone | no_template | off
    error: Mapped[str | None] = mapped_column(String(500))
    wamid: Mapped[str | None] = mapped_column(String(160))
    outcome: Mapped[str | None] = mapped_column(String(30))  # logged from the call page
    done_at: Mapped[datetime | None] = mapped_column(UTCDateTime)
    expires_at: Mapped[datetime] = mapped_column(UTCDateTime)
    created_at: Mapped[datetime] = mapped_column(UTCDateTime, default=utcnow, index=True)

    user = relationship("User")


class AiKnowledge(Base):
    """What the AI Support assistant may answer from: a price list PDF, an FAQ answer, pasted text or a web page.
    Only the parts that match the customer's question are sent to the AI (see app/whatsapp/knowledge.py)."""

    __tablename__ = "ai_knowledge"

    id: Mapped[int] = mapped_column(primary_key=True)
    org_id: Mapped[int] = mapped_column(ForeignKey("organizations.id", ondelete="CASCADE"), index=True)
    kind: Mapped[str] = mapped_column(String(10))  # text | faq | file | website
    title: Mapped[str] = mapped_column(String(200))
    content: Mapped[str] = mapped_column(Text)
    source: Mapped[str | None] = mapped_column(String(500))  # file name or web address
    enabled: Mapped[bool] = mapped_column(Boolean, default=True)
    created_by: Mapped[int | None] = mapped_column(ForeignKey("users.id", ondelete="SET NULL"))
    created_at: Mapped[datetime] = mapped_column(UTCDateTime, default=utcnow)
    updated_at: Mapped[datetime] = mapped_column(UTCDateTime, default=utcnow, onupdate=utcnow)


class AiQuestion(Base):
    """A customer question the AI couldn't answer from the knowledge. The owner answers it once; the answer becomes an
    FAQ entry in the knowledge, so the AI answers it next time."""

    __tablename__ = "ai_questions"
    __table_args__ = (UniqueConstraint("org_id", "key"),)

    id: Mapped[int] = mapped_column(primary_key=True)
    org_id: Mapped[int] = mapped_column(ForeignKey("organizations.id", ondelete="CASCADE"), index=True)
    key: Mapped[str] = mapped_column(String(200))  # normalised question, to count repeats
    question: Mapped[str] = mapped_column(String(500))
    asked: Mapped[int] = mapped_column(Integer, default=1)
    conversation_id: Mapped[int | None] = mapped_column(ForeignKey("wa_conversations.id", ondelete="SET NULL"))
    status: Mapped[str] = mapped_column(String(10), default="open")  # open | answered | ignored
    answer: Mapped[str | None] = mapped_column(Text)
    knowledge_id: Mapped[int | None] = mapped_column(ForeignKey("ai_knowledge.id", ondelete="SET NULL"))
    last_asked_at: Mapped[datetime] = mapped_column(UTCDateTime, default=utcnow, index=True)
    created_at: Mapped[datetime] = mapped_column(UTCDateTime, default=utcnow)
