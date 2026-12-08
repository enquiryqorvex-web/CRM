"""Flow Templates: rule-based chatbot flows for WhatsApp.

A flow is a small graph of nodes (stored as JSON on WaFlow.nodes):
  start     the trigger node: first message, sent when a customer's message matches a trigger keyword
  message   text + up to 10 reply options, each leading to another node (no options: continues to `next`)
  question  text; the customer's next reply is saved into a lead field (`save_to`), then goes to `next`
  handoff   text; the chat is flagged for a person and the flow ends
  end       text; the flow ends
  fallback  text sent when a reply matches none of the options (the options are shown again)

The engine here is pure (no database), so the editor's "Test flow" and the live inbox use the same rules.
"""

import re
import secrets
from dataclasses import dataclass, field

NODE_TYPES = ("start", "message", "question", "handoff", "end", "fallback")
MAX_NODES = 60
MAX_OPTIONS = 10
MAX_CHAIN = 12  # message -> next -> next … without waiting; stops accidental loops
DEFAULT_FALLBACK = "Sorry, I didn't get that. Please choose one of the options."


@dataclass
class Reply:
    text: str
    options: list[str] = field(default_factory=list)


@dataclass
class Outcome:
    replies: list[Reply] = field(default_factory=list)
    node_id: str | None = None  # waiting here for the customer's reply; None = flow ended
    saves: dict[str, str] = field(default_factory=dict)  # lead field -> value
    handoff: bool = False
    effects: list[str] = field(default_factory=list)

    @property
    def ended(self) -> bool:
        return self.node_id is None


def new_id(prefix: str = "n") -> str:
    return f"{prefix}_{secrets.token_hex(4)}"


def clean_nodes(raw: list[dict]) -> list[dict]:
    """Normalise nodes from the editor / AI: known types, unique ids, valid links, one start and one fallback."""
    nodes, seen = [], set()
    for n in (raw or [])[:MAX_NODES]:
        t = n.get("type") if n.get("type") in NODE_TYPES else "message"
        nid = str(n.get("id") or "")[:40] or new_id()
        while nid in seen:
            nid = new_id()
        seen.add(nid)
        opts = []
        if t in ("start", "message"):
            for o in (n.get("options") or [])[:MAX_OPTIONS]:
                label = str(o.get("label") or "").strip()[:24]
                if label:
                    opts.append({"id": str(o.get("id") or new_id("o"))[:40], "label": label, "next": o.get("next") or None})
        nodes.append({
            "id": nid, "type": t, "title": str(n.get("title") or "").strip()[:80], "text": str(n.get("text") or "")[:1024],
            "options": opts, "next": (n.get("next") or None) if t in ("start", "message", "question") else None,
            "save_to": (str(n.get("save_to") or "")[:60] or None) if t == "question" else None,
            "x": _num(n.get("x")), "y": _num(n.get("y")),
        })
    starts = [n for n in nodes if n["type"] == "start"]
    if not starts:
        nodes.insert(0, {"id": new_id(), "type": "start", "title": "Welcome", "text": "", "options": [], "next": None, "save_to": None, "x": 40, "y": 60})
    for extra in starts[1:]:
        extra["type"] = "message"
    fb = [n for n in nodes if n["type"] == "fallback"]
    if not fb:
        nodes.append({"id": new_id(), "type": "fallback", "title": "Fallback", "text": DEFAULT_FALLBACK, "options": [], "next": None,
                      "save_to": None, "x": 40, "y": 460})
    for extra in fb[1:]:
        extra["type"] = "message"
    ids = {n["id"] for n in nodes}
    fallback_id = next(n["id"] for n in nodes if n["type"] == "fallback")
    for n in nodes:  # links may point at any real node except the fallback ("back to menu" -> start is fine)
        bad = lambda x: x not in ids or x == fallback_id  # noqa: E731
        if n["next"] and bad(n["next"]):
            n["next"] = None
        for o in n["options"]:
            if o["next"] and bad(o["next"]):
                o["next"] = None
    return nodes


def _num(v) -> float:
    try:
        return round(float(v), 1)
    except (TypeError, ValueError):
        return 0.0


def start_of(nodes: list[dict]) -> dict:
    return next(n for n in nodes if n["type"] == "start")


def _by_id(nodes: list[dict]) -> dict[str, dict]:
    return {n["id"]: n for n in nodes}


def issues(nodes: list[dict], keywords: list[str]) -> list[str]:
    """Problems that stop a flow from going live."""
    out = []
    if not any(k.strip() for k in keywords or []):
        out.append("Add at least one trigger keyword")
    by = _by_id(nodes)
    st = start_of(nodes)
    if not st["text"].strip():
        out.append("The trigger node's welcome message is empty")
    for n in nodes:
        if n["type"] != "start" and n["type"] != "fallback" and not n["text"].strip():
            out.append(f"'{n['title'] or n['type']}' has no message")
        if n["type"] == "question" and not n["save_to"]:
            out.append(f"'{n['title'] or 'Question'}' doesn't say which lead field to save the answer in")
    # reachable from start
    seen, todo = set(), [st["id"]]
    while todo:
        cur = by.get(todo.pop())
        if not cur or cur["id"] in seen:
            continue
        seen.add(cur["id"])
        todo += [o["next"] for o in cur["options"] if o["next"]] + ([cur["next"]] if cur["next"] else [])
    lost = [n for n in nodes if n["id"] not in seen and n["type"] != "fallback"]
    if lost:
        out.append(f"{len(lost)} node(s) can't be reached from the trigger node")
    return out


def norm(s: str) -> str:
    return re.sub(r"\s+", " ", re.sub(r"[^\w\s]", " ", (s or "").lower())).strip()


def matches_keyword(text: str, keywords: list[str]) -> bool:
    t = f" {norm(text)} "
    return any((k := norm(kw)) and f" {k} " in t for kw in keywords or [])


def _match_option(node: dict, reply: str) -> dict | None:
    r = norm(reply)
    if not r:
        return None
    opts = node["options"]
    if r.isdigit() and 1 <= int(r) <= len(opts):
        return opts[int(r) - 1]
    for o in opts:  # exact, or the 20-char button title WhatsApp sends back
        lab = norm(o["label"])
        if r == lab or r == norm(o["label"][:20]) or r == norm(o["label"][:24]):
            return o
    for o in opts:  # "yes please" for option "Yes"
        lab = norm(o["label"])
        if lab and (r.startswith(lab + " ") or f" {lab} " in f" {r} "):
            return o
    return None


def _enter(nodes: list[dict], node_id: str | None, out: Outcome) -> Outcome:
    by = _by_id(nodes)
    cur = by.get(node_id) if node_id else None
    for _ in range(MAX_CHAIN):
        if not cur:
            out.node_id = None
            out.effects.append("Flow ended")
            return out
        text = cur["text"].strip()
        if cur["type"] in ("handoff", "end"):
            if text:
                out.replies.append(Reply(text))
            out.node_id = None
            if cur["type"] == "handoff":
                out.handoff = True
                out.effects.append("Handed over to the team")
            out.effects.append("Flow ended")
            return out
        opts = [o["label"] for o in cur["options"]] if cur["type"] in ("start", "message") else []
        if text or opts:
            out.replies.append(Reply(text or "Please choose:", opts))
        if cur["type"] == "question" or opts:
            out.node_id = cur["id"]
            return out
        cur = by.get(cur["next"]) if cur["next"] else None
    out.node_id = None
    out.effects.append("Flow stopped: too many messages in a row without a reply")
    return out


def begin(nodes: list[dict]) -> Outcome:
    """Customer sent a trigger keyword: send the start node (and whatever follows it)."""
    return _enter(nodes, start_of(nodes)["id"], Outcome())


def step(nodes: list[dict], node_id: str, reply: str) -> Outcome:
    """Customer replied while the flow waits at node_id."""
    by = _by_id(nodes)
    cur = by.get(node_id)
    out = Outcome()
    if not cur:
        out.effects.append("Flow ended")
        return out
    if cur["type"] == "question":
        val = (reply or "").strip()[:500]
        if not val:
            out.replies.append(Reply(cur["text"]))
            out.node_id = cur["id"]
            return out
        if cur["save_to"]:
            out.saves[cur["save_to"]] = val
            out.effects.append(f"Saved {cur['save_to']} = {val}")
        return _enter(nodes, cur["next"], out)
    opt = _match_option(cur, reply)
    if opt:
        return _enter(nodes, opt["next"], out)
    fb = next((n for n in nodes if n["type"] == "fallback"), None)
    out.replies.append(Reply((fb["text"] if fb else "").strip() or DEFAULT_FALLBACK, [o["label"] for o in cur["options"]]))
    out.node_id = cur["id"]
    out.effects.append("Reply didn't match an option: fallback sent")
    return out


def as_text(r: Reply) -> str:
    """How a reply with options looks in plain text (and in the CRM's copy of the chat)."""
    if not r.options:
        return r.text
    return (r.text + "\n\n" if r.text else "") + "\n".join(f"{i}. {o}" for i, o in enumerate(r.options, 1))


def layout(nodes: list[dict]) -> list[dict]:
    """Left-to-right columns by distance from the trigger node; fallback under the trigger. Used for AI drafts and starters."""
    by = _by_id(nodes)
    st = start_of(nodes)
    level = {st["id"]: 0}
    order = [st["id"]]
    for nid in order:
        n = by[nid]
        for nx in [o["next"] for o in n["options"]] + [n["next"]]:
            if nx and nx in by and nx not in level:
                level[nx] = level[nid] + 1
                order.append(nx)
    col_y: dict[int, float] = {}
    for n in nodes:
        if n["type"] == "fallback":
            continue
        lv = level.get(n["id"], max(level.values(), default=0) + 1)
        y = col_y.get(lv, 60)
        n["x"], n["y"] = 40 + lv * 380, y
        col_y[lv] = y + est_height(n) + 60
    fb = next((n for n in nodes if n["type"] == "fallback"), None)
    if fb:  # under the trigger node's column
        fb["x"], fb["y"] = 40, col_y.get(0, 60)
    return nodes


def est_height(n: dict) -> int:
    """Rough card height in the editor, so auto-laid-out nodes don't overlap."""
    if n["type"] in ("start", "message"):
        return 330 + 40 * len(n["options"])
    if n["type"] == "question":
        return 360
    return 260


# ------------------------------------------------------------------ JSON import / export
def _s(v) -> str:
    return str(v).strip() if v is not None else ""


def from_json(d: dict) -> dict:
    """A flow from pasted JSON. Accepts the CRM's own export ({name, keywords, nodes:[{id, type, text, options:[{label, next}], next, save_to}]})
    and common hand-written shapes: key/next_key, message/body for text, options as plain strings or {title|text, goto}."""
    if isinstance(d, list):
        d = {"nodes": d}
    if not isinstance(d, dict):
        raise ValueError("The JSON must be an object with a \"nodes\" list")
    raw_nodes = d.get("nodes") or d.get("steps") or []
    if not isinstance(raw_nodes, list) or not raw_nodes:
        raise ValueError("Add a \"nodes\" list with at least one node")
    raw = []
    for i, n in enumerate(raw_nodes[:MAX_NODES]):
        if not isinstance(n, dict):
            raise ValueError(f"Node {i + 1} must be an object")
        opts = []
        for o in (n.get("options") or n.get("buttons") or [])[:MAX_OPTIONS]:
            if isinstance(o, dict):
                opts.append({"id": o.get("id"), "label": _s(o.get("label") or o.get("title") or o.get("text")),
                             "next": _s(o.get("next") or o.get("next_key") or o.get("goto")) or None})
            else:
                opts.append({"label": _s(o), "next": None})
        t = _s(n.get("type")).lower() or "message"
        t = {"trigger": "start", "welcome": "start", "ask": "question", "input": "question", "human": "handoff", "agent": "handoff"}.get(t, t)
        raw.append({"id": _s(n.get("id") or n.get("key"))[:40] or None, "type": t, "title": _s(n.get("title") or n.get("name")),
                    "text": _s(n.get("text") or n.get("message") or n.get("body")), "options": opts,
                    "next": _s(n.get("next") or n.get("next_key") or n.get("goto")) or None,
                    "save_to": _s(n.get("save_to") or n.get("field") or n.get("save_as")) or None, "x": n.get("x"), "y": n.get("y")})
    if not any(r["type"] == "start" for r in raw):
        raw[0]["type"] = "start"  # first node is the trigger
    if d.get("fallback") and not any(r["type"] == "fallback" for r in raw):
        raw.append({"type": "fallback", "title": "Fallback", "text": _s(d["fallback"])})
    ids_given = [r.get("id") for r in raw if r.get("id")]
    nodes = clean_nodes(raw)
    if len(set(ids_given)) != len(ids_given):
        raise ValueError("Two nodes have the same id")
    if all(not n["x"] and not n["y"] for n in nodes):
        layout(nodes)
    kw = d.get("keywords") or d.get("triggers") or d.get("trigger_keywords") or []
    if isinstance(kw, str):
        kw = [k for k in re.split(r"[,\n]", kw)]
    return {"name": _s(d.get("name"))[:120] or "Imported flow", "description": _s(d.get("description"))[:1000] or None,
            "category": _s(d.get("category")) or "Other", "status": "standby",
            "keywords": [_s(k).lower()[:40] for k in kw if _s(k)][:30], "nodes": nodes}
