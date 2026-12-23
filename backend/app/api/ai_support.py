"""AI Support: the company's knowledge the WhatsApp AI answers from, the questions it couldn't answer (the owner
answers once, the AI learns), and the overview dashboard (chats the AI handled, time and money saved)."""

from collections import Counter, defaultdict
from datetime import datetime, timedelta
from typing import Literal

from fastapi import APIRouter, File, HTTPException, Query, UploadFile
from pydantic import BaseModel, Field
from sqlalchemy import func, select

from app.core.database import utcnow
from app.deps import DB, CurrentUser, Manager
from app.models import Organization, User
from app.services import org_tz
from app.wa_models import AiKnowledge, AiQuestion, WaHandoff, WaMessage
from app.whatsapp import handoff
from app.whatsapp import knowledge as kb
from app.whatsapp import service as svc

router = APIRouter(prefix="/api/ai-support", tags=["ai support"])


# ================================================================== knowledge
class KnowledgeOut(BaseModel):
    id: int
    kind: str
    title: str
    content: str
    source: str | None
    enabled: bool
    chars: int
    created_by_name: str | None
    updated_at: datetime


class KnowledgeList(BaseModel):
    items: list[KnowledgeOut]
    total_chars: int
    max_chars: int


def _out(k: AiKnowledge, db) -> KnowledgeOut:
    u = db.get(User, k.created_by) if k.created_by else None
    return KnowledgeOut(id=k.id, kind=k.kind, title=k.title, content=k.content, source=k.source, enabled=k.enabled, chars=len(k.content),
                        created_by_name=u.name if u else None, updated_at=k.updated_at)


def _room(db, org_id: int, adding: int, exclude: int | None = None):
    if kb.org_chars(db, org_id, exclude) + adding > kb.MAX_ORG_CHARS:
        raise HTTPException(413, f"Knowledge is full ({kb.MAX_ORG_CHARS:,} characters). Remove old documents first.")


def _get(db, user: User, kid: int) -> AiKnowledge:
    k = db.scalar(select(AiKnowledge).where(AiKnowledge.id == kid, AiKnowledge.org_id == user.org_id))
    if not k:
        raise HTTPException(404, "Not found")
    return k


@router.get("/knowledge", response_model=KnowledgeList)
def list_knowledge(db: DB, user: CurrentUser):
    rows = db.scalars(select(AiKnowledge).where(AiKnowledge.org_id == user.org_id).order_by(AiKnowledge.updated_at.desc())).all()
    return KnowledgeList(items=[_out(k, db) for k in rows], total_chars=sum(len(k.content) for k in rows), max_chars=kb.MAX_ORG_CHARS)


class KnowledgeIn(BaseModel):
    kind: Literal["text", "faq"] = "text"
    title: str = Field(min_length=1, max_length=200)
    content: str = Field(min_length=1, max_length=kb.MAX_ITEM_CHARS)


@router.post("/knowledge", response_model=KnowledgeOut, status_code=201)
def add_knowledge(body: KnowledgeIn, db: DB, user: Manager):
    content = kb.clean(body.content)
    if not content:
        raise HTTPException(422, "Write some text")
    _room(db, user.org_id, len(content))
    k = AiKnowledge(org_id=user.org_id, kind=body.kind, title=body.title.strip(), content=content, created_by=user.id)
    db.add(k)
    db.commit()
    return _out(k, db)


@router.post("/knowledge/upload", response_model=KnowledgeOut, status_code=201)
async def upload_knowledge(db: DB, user: Manager, file: UploadFile = File(...)):
    """A price list, catalogue, FAQ or policy document: PDF, or a .txt / .csv file."""
    data = await file.read(kb.MAX_FILE_BYTES + 1)
    if not data:
        raise HTTPException(422, "The file is empty")
    if len(data) > kb.MAX_FILE_BYTES:
        raise HTTPException(413, "Files can be at most 10 MB")
    try:
        text = kb.text_from_file(file.filename or "", file.content_type, data)
    except kb.ReadError as e:
        raise HTTPException(422, str(e)) from e
    _room(db, user.org_id, len(text))
    name = (file.filename or "Document").rsplit("/", 1)[-1][:200]
    k = AiKnowledge(org_id=user.org_id, kind="file", title=name.rsplit(".", 1)[0] or name, content=text, source=name, created_by=user.id)
    db.add(k)
    db.commit()
    return _out(k, db)


class WebsiteIn(BaseModel):
    url: str = Field(min_length=4, max_length=500)


@router.post("/knowledge/website", response_model=KnowledgeOut, status_code=201)
def add_website(body: WebsiteIn, db: DB, user: Manager):
    url = body.url.strip()
    if "://" not in url:
        url = "https://" + url
    try:
        title, text = kb.text_from_url(url)
    except kb.ReadError as e:
        raise HTTPException(422, str(e)) from e
    _room(db, user.org_id, len(text))
    k = AiKnowledge(org_id=user.org_id, kind="website", title=title or url, content=text, source=url, created_by=user.id)
    db.add(k)
    db.commit()
    return _out(k, db)


class KnowledgePatch(BaseModel):
    title: str | None = Field(default=None, min_length=1, max_length=200)
    content: str | None = Field(default=None, min_length=1, max_length=kb.MAX_ITEM_CHARS)
    enabled: bool | None = None


@router.patch("/knowledge/{kid}", response_model=KnowledgeOut)
def edit_knowledge(kid: int, body: KnowledgePatch, db: DB, user: Manager):
    k = _get(db, user, kid)
    if body.title is not None:
        k.title = body.title.strip()
    if body.content is not None:
        content = kb.clean(body.content)
        _room(db, user.org_id, len(content), exclude=k.id)
        k.content = content
    if body.enabled is not None:
        k.enabled = body.enabled
    db.commit()
    return _out(k, db)


@router.delete("/knowledge/{kid}", status_code=204)
def delete_knowledge(kid: int, db: DB, user: Manager):
    k = _get(db, user, kid)
    for q in db.scalars(select(AiQuestion).where(AiQuestion.knowledge_id == k.id)):
        q.status, q.knowledge_id = "open", None  # its answer is gone: ask again
    db.delete(k)
    db.commit()


class SearchOut(BaseModel):
    context: str


@router.get("/knowledge/search", response_model=SearchOut)
def search_knowledge(db: DB, user: CurrentUser, q: str = Query(min_length=1, max_length=500)):
    """What the AI would be given for this question (for checking what it knows)."""
    return SearchOut(context=kb.context(db, user.org_id, q))


# ================================================================== questions the AI couldn't answer
class QuestionOut(BaseModel):
    id: int
    question: str
    asked: int
    status: str
    answer: str | None
    conversation_id: int | None
    last_asked_at: datetime


class QuestionList(BaseModel):
    items: list[QuestionOut]
    counts: dict[str, int]


def _q_out(q: AiQuestion) -> QuestionOut:
    return QuestionOut(id=q.id, question=q.question, asked=q.asked, status=q.status, answer=q.answer, conversation_id=q.conversation_id,
                       last_asked_at=q.last_asked_at)


@router.get("/questions", response_model=QuestionList)
def list_questions(db: DB, user: CurrentUser, status: Literal["open", "answered", "ignored"] = "open"):
    rows = db.scalars(select(AiQuestion).where(AiQuestion.org_id == user.org_id, AiQuestion.status == status)
                      .order_by(AiQuestion.asked.desc(), AiQuestion.last_asked_at.desc()).limit(300)).all()
    counts = dict(db.execute(select(AiQuestion.status, func.count()).where(AiQuestion.org_id == user.org_id).group_by(AiQuestion.status)).all())
    return QuestionList(items=[_q_out(q) for q in rows], counts={s: counts.get(s, 0) for s in ("open", "answered", "ignored")})


def _question(db, user: User, qid: int) -> AiQuestion:
    q = db.scalar(select(AiQuestion).where(AiQuestion.id == qid, AiQuestion.org_id == user.org_id))
    if not q:
        raise HTTPException(404, "Question not found")
    return q


class AnswerIn(BaseModel):
    answer: str = Field(min_length=1, max_length=4000)
    question: str | None = Field(default=None, max_length=500)  # reworded question (optional)


@router.post("/questions/{qid}/answer", response_model=QuestionOut)
def answer_question(qid: int, body: AnswerIn, db: DB, user: Manager):
    """Teach the AI: the answer is saved as an FAQ in the knowledge and used from the next chat."""
    q = _question(db, user, qid)
    question = (body.question or "").strip() or q.question
    content = f"Q: {question}\nA: {body.answer.strip()}"
    k = db.get(AiKnowledge, q.knowledge_id) if q.knowledge_id else None
    if k and k.org_id == user.org_id:
        _room(db, user.org_id, len(content), exclude=k.id)
        k.title, k.content = question[:200], content
    else:
        _room(db, user.org_id, len(content))
        k = AiKnowledge(org_id=user.org_id, kind="faq", title=question[:200], content=content, created_by=user.id)
        db.add(k)
        db.flush()
    q.question, q.answer, q.status, q.knowledge_id = question, body.answer.strip(), "answered", k.id
    db.commit()
    return _q_out(q)


class StatusIn(BaseModel):
    status: Literal["open", "ignored"]


@router.post("/questions/{qid}/status", response_model=QuestionOut)
def set_question_status(qid: int, body: StatusIn, db: DB, user: Manager):
    q = _question(db, user, qid)
    q.status = body.status
    db.commit()
    return _q_out(q)


# ================================================================== overview dashboard
class Day(BaseModel):
    date: str
    ai_replies: int
    staff_replies: int
    handoffs: int


class OverviewOut(BaseModel):
    days: int
    assistant_enabled: bool
    approve_mode: bool
    chats: int
    ai_only_chats: int
    handed_chats: int
    ai_replies: int
    staff_replies: int
    after_hours_replies: int
    avg_ai_reply_seconds: float | None
    handoffs: int
    handoff_reasons: dict[str, int]
    hours_saved: float
    money_saved: int
    minutes_per_reply: int
    staff_hourly_cost: int
    open_questions: int
    knowledge_items: int
    pending_drafts: int
    daily: list[Day]


@router.get("/overview", response_model=OverviewOut)
def overview(db: DB, user: CurrentUser, days: int = Query(30, ge=1, le=365)):
    org_id = user.org_id
    acc = svc.get_account(db, org_id)
    org = db.get(Organization, org_id)
    tz = org_tz(org.timezone if org else None)
    since = utcnow() - timedelta(days=days)
    msgs = db.execute(
        select(WaMessage.conversation_id, WaMessage.direction, WaMessage.sender, WaMessage.status, WaMessage.created_at)
        .where(WaMessage.org_id == org_id, WaMessage.created_at >= since).order_by(WaMessage.conversation_id, WaMessage.created_at, WaMessage.id)
        .limit(200_000)
    ).all()
    hands = db.execute(select(WaHandoff.conversation_id, WaHandoff.reason, WaHandoff.created_at)
                       .where(WaHandoff.org_id == org_id, WaHandoff.created_at >= since, WaHandoff.reason != "test")).all()

    chats, ai_convs, staff_convs = set(), set(), set()
    ai = staff = after = 0
    waits: list[float] = []
    last_in: dict[int, datetime] = {}
    daily: dict[str, Counter] = defaultdict(Counter)
    for cid, direction, sender, status, at in msgs:
        if status == "draft":
            continue
        local = at.astimezone(tz)
        day = local.date().isoformat()
        if direction == "in":
            chats.add(cid)
            last_in[cid] = at
            continue
        if status == "failed":
            continue
        if sender == "assistant":
            ai += 1
            ai_convs.add(cid)
            daily[day]["ai"] += 1
            if local.weekday() == 6 or not (9 <= local.hour < 19):
                after += 1
            if cid in last_in:
                waits.append((at - last_in.pop(cid)).total_seconds())
        elif sender == "user":
            staff += 1
            staff_convs.add(cid)
            daily[day]["staff"] += 1
            last_in.pop(cid, None)
    handed = {h.conversation_id for h in hands}
    for h in hands:
        daily[h.created_at.astimezone(tz).date().isoformat()]["hand"] += 1
    mins = acc.minutes_per_reply if acc.minutes_per_reply is not None else 2
    cost = acc.staff_hourly_cost if acc.staff_hourly_cost is not None else 150
    hours = round(ai * mins / 60, 1)
    today = utcnow().astimezone(tz).date()
    series = [(today - timedelta(days=i)).isoformat() for i in range(min(days, 90) - 1, -1, -1)]
    good_waits = [w for w in waits if 0 <= w < 3600]
    return OverviewOut(
        days=days, assistant_enabled=bool(acc.assistant_enabled), approve_mode=bool(acc.approve_mode),
        chats=len(chats), ai_only_chats=len((ai_convs & chats) - handed - staff_convs), handed_chats=len(handed),
        ai_replies=ai, staff_replies=staff, after_hours_replies=after,
        avg_ai_reply_seconds=round(sum(good_waits) / len(good_waits), 1) if good_waits else None,
        handoffs=len(hands), handoff_reasons={handoff.REASONS.get(r, r): n for r, n in Counter(h.reason for h in hands).most_common()},
        hours_saved=hours, money_saved=round(hours * cost), minutes_per_reply=mins, staff_hourly_cost=cost,
        open_questions=db.scalar(select(func.count()).select_from(AiQuestion).where(AiQuestion.org_id == org_id, AiQuestion.status == "open")) or 0,
        knowledge_items=db.scalar(select(func.count()).select_from(AiKnowledge).where(AiKnowledge.org_id == org_id)) or 0,
        pending_drafts=db.scalar(select(func.count()).select_from(WaMessage).where(WaMessage.org_id == org_id, WaMessage.status == "draft")) or 0,
        daily=[Day(date=d, ai_replies=daily[d]["ai"], staff_replies=daily[d]["staff"], handoffs=daily[d]["hand"]) for d in series],
    )

