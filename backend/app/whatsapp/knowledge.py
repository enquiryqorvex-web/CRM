"""AI Support knowledge: what the WhatsApp assistant may answer from.

A company adds its price list (PDF / text file), FAQ answers, pasted text and web pages. For every reply only the
pieces that match the customer's question go to the AI (keyword search, no extra AI call), so a long price list
doesn't make each reply expensive. Questions the AI couldn't answer are collected (AiQuestion); the owner answers
them once and each answer becomes an FAQ entry.
"""

from __future__ import annotations

import html
import io
import ipaddress
import math
import re
import socket
from html.parser import HTMLParser
from urllib.parse import urljoin, urlparse

import httpx
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.database import utcnow
from app.wa_models import AiKnowledge, AiQuestion

MAX_ITEM_CHARS = 200_000  # one document
MAX_ORG_CHARS = 1_000_000  # everything a company has
MAX_FILE_BYTES = 10 * 1024 * 1024
MAX_PAGE_BYTES = 3 * 1024 * 1024
CONTEXT_CHARS = 5_000  # knowledge sent with each reply
CHUNK_CHARS = 800

STOP = set("""
a an the is are was were be to of in on at for and or but with from by as it this that these those i you we they he she
me my your our their what which who how when where why do does did can could would should will shall may please pls
sir madam mam hi hello hai ok okay yes no not any some about tell know want need get give have has had there here
enna enaku enakku evlo evvalavu iruka irukka irukku irukkaa venum vendum la le ku ah aa da di na nu thaan dhaan pa ma
sollunga solunga sollu solla kudunga konjam unga ungalukku naan nanga neenga eppo epo enga yaaru yen epdi eppadi
""".split())

WORD = re.compile(r"[a-z0-9஀-௿]+")


# ------------------------------------------------------------------ reading files and pages
class ReadError(Exception):
    pass


def text_from_pdf(data: bytes) -> str:
    from pypdf import PdfReader

    try:
        reader = PdfReader(io.BytesIO(data))
        if reader.is_encrypted:
            raise ReadError("This PDF is password protected. Upload one without a password.")
        pages = [(p.extract_text() or "") for p in reader.pages[:300]]
    except ReadError:
        raise
    except Exception as e:
        raise ReadError("Couldn't read this PDF. Try saving it again, or upload it as a text file.") from e
    text = clean("\n\n".join(pages))
    if len(text) < 20:
        raise ReadError("No text found in this PDF (it may be a scanned image). Type the prices in as text instead.")
    return text


def text_from_file(name: str, mime: str | None, data: bytes) -> str:
    low = (name or "").lower()
    if low.endswith(".pdf") or (mime or "").endswith("/pdf"):
        return text_from_pdf(data)
    if low.endswith((".txt", ".csv", ".md", ".tsv")) or (mime or "").startswith("text/"):
        text = clean(data.decode("utf-8-sig", errors="replace"))
        if not text:
            raise ReadError("The file is empty.")
        return text
    raise ReadError("Upload a PDF, or a .txt / .csv file.")


class _Text(HTMLParser):
    SKIP = {"script", "style", "noscript", "svg", "head", "template", "iframe"}
    BLOCK = {"p", "div", "br", "li", "tr", "h1", "h2", "h3", "h4", "h5", "h6", "section", "article", "table", "ul", "ol"}

    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.out: list[str] = []
        self.skip = 0
        self.title = ""
        self._in_title = False

    def handle_starttag(self, tag, attrs):
        if tag in self.SKIP:
            self.skip += 1
        if tag == "title":
            self._in_title = True
        if tag in self.BLOCK:
            self.out.append("\n")

    def handle_endtag(self, tag):
        if tag in self.SKIP and self.skip:
            self.skip -= 1
        if tag == "title":
            self._in_title = False
        if tag in self.BLOCK:
            self.out.append("\n")

    def handle_data(self, data):
        if self._in_title:
            self.title += data
        elif not self.skip:
            self.out.append(data)


def _public_host(host: str) -> bool:
    """Only fetch pages on the public internet (never the server's own network)."""
    try:
        infos = socket.getaddrinfo(host, None)
    except OSError:
        return False
    for info in infos:
        ip = ipaddress.ip_address(info[4][0])
        if ip.is_private or ip.is_loopback or ip.is_link_local or ip.is_reserved or ip.is_multicast or ip.is_unspecified:
            return False
    return bool(infos)


def text_from_url(url: str) -> tuple[str, str]:
    """(title, text) of a public web page. Follows up to 3 redirects, checking each address."""
    for _ in range(4):
        u = urlparse(url)
        if u.scheme not in ("http", "https") or not u.hostname:
            raise ReadError("Enter a full web address starting with https://")
        if not _public_host(u.hostname):
            raise ReadError("That address can't be reached from here. Use a public website.")
        try:
            r = httpx.get(url, timeout=15, follow_redirects=False, headers={"User-Agent": "Mozilla/5.0 (compatible; CRM knowledge reader)"})
        except httpx.HTTPError as e:
            raise ReadError(f"Couldn't open the page ({e.__class__.__name__}).") from e
        if r.status_code in (301, 302, 303, 307, 308) and r.headers.get("location"):
            url = urljoin(url, r.headers["location"])
            continue
        break
    else:
        raise ReadError("The page redirects too many times.")
    if r.status_code >= 400:
        raise ReadError(f"The page returned an error (HTTP {r.status_code}).")
    if "html" not in r.headers.get("content-type", "text/html") and "text" not in r.headers.get("content-type", ""):
        raise ReadError("That address isn't a web page. Upload files with Upload file instead.")
    body = r.content[:MAX_PAGE_BYTES].decode(r.encoding or "utf-8", errors="replace")
    p = _Text()
    p.feed(body)
    text = clean("".join(p.out))
    if len(text) < 30:
        raise ReadError("No readable text on that page (it may need JavaScript). Paste the text instead.")
    return html.unescape(p.title).strip()[:200], text


def clean(text: str) -> str:
    text = text.replace("\r", "").replace("\t", " ").replace("\xa0", " ")
    text = re.sub(r"[ ​]+", " ", text)
    text = re.sub(r" *\n *", "\n", text)
    text = re.sub(r"\n{3,}", "\n\n", text)
    return text.strip()[:MAX_ITEM_CHARS]


def org_chars(db: Session, org_id: int, exclude: int | None = None) -> int:
    rows = db.scalars(select(AiKnowledge).where(AiKnowledge.org_id == org_id)).all()
    return sum(len(k.content) for k in rows if k.id != exclude)


# ------------------------------------------------------------------ search
def words(text: str) -> list[str]:
    return [w for w in WORD.findall((text or "").lower()) if len(w) > 1 and w not in STOP]


def chunks(item: AiKnowledge) -> list[str]:
    """Split a document into pieces of about CHUNK_CHARS at paragraph / line breaks. An FAQ stays one piece."""
    head = f"[{item.title}]\n"
    if item.kind == "faq" or len(item.content) <= CHUNK_CHARS:
        return [head + item.content]
    out, cur = [], ""
    for para in re.split(r"\n\s*\n|\n", item.content):
        para = para.strip()
        if not para:
            continue
        while len(para) > CHUNK_CHARS:  # a very long line
            out.append(para[:CHUNK_CHARS])
            para = para[CHUNK_CHARS:]
        if len(cur) + len(para) + 1 > CHUNK_CHARS and cur:
            out.append(cur)
            cur = ""
        cur = f"{cur}\n{para}" if cur else para
    if cur:
        out.append(cur)
    return [head + c for c in out]


def _match(q: str, have: set[str]) -> bool:
    if q in have:
        return True
    if len(q) >= 4:  # price ~ prices, booking ~ book
        return any(h.startswith(q[:4]) and abs(len(h) - len(q)) <= 3 for h in have)
    return False


def context(db: Session, org_id: int, query: str, limit: int = CONTEXT_CHARS) -> str:
    """The knowledge to send with one reply: everything when it's short, else the best-matching pieces."""
    items = db.scalars(select(AiKnowledge).where(AiKnowledge.org_id == org_id, AiKnowledge.enabled.is_(True))
                       .order_by(AiKnowledge.kind != "faq", AiKnowledge.id)).all()
    if not items:
        return ""
    pieces = [c for it in items for c in chunks(it)]
    if sum(len(p) for p in pieces) <= limit:
        return "\n\n".join(pieces)
    q = list(dict.fromkeys(words(query)))
    if not q:
        return ""
    sets = [set(words(p)) for p in pieces]
    n = len(pieces)
    idf = {w: math.log(1 + n / (1 + sum(1 for s in sets if _match(w, s)))) for w in q}
    scored = sorted(((sum(idf[w] for w in q if _match(w, s)), i) for i, s in enumerate(sets)), key=lambda x: (-x[0], x[1]))
    picked, used = [], 0
    for score, i in scored:
        if score <= 0:
            break
        if used + len(pieces[i]) > limit:
            continue
        picked.append(i)
        used += len(pieces[i])
    return "\n\n".join(pieces[i] for i in sorted(picked))


# ------------------------------------------------------------------ questions the AI couldn't answer
def question_key(text: str) -> str:
    return " ".join(sorted(set(words(text))))[:200] or (text or "").strip().lower()[:200]


def record_question(db: Session, org_id: int, conv_id: int | None, text: str) -> AiQuestion | None:
    text = re.sub(r"\s+", " ", text or "").strip()[:500]
    if len(text) < 4:
        return None
    key = question_key(text)
    q = db.scalar(select(AiQuestion).where(AiQuestion.org_id == org_id, AiQuestion.key == key))
    if q:
        q.asked += 1
        q.last_asked_at = utcnow()
        q.conversation_id = conv_id or q.conversation_id
        if q.status == "answered" and not (q.knowledge_id and db.get(AiKnowledge, q.knowledge_id)):
            q.status = "open"  # its answer was deleted from the knowledge
    else:
        q = AiQuestion(org_id=org_id, key=key, question=text, conversation_id=conv_id)
        db.add(q)
    return q
