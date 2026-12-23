"""Thin client for the WhatsApp Business Cloud API (graph.facebook.com).

In test mode nothing is sent to Meta: calls succeed with fake ids, so a company can try the inbox,
assistant, templates and campaigns before connecting a real number.
"""

import logging
import re
import uuid

import httpx

from app.core.config import get_settings
from app.wa_models import WaAccount
from app.whatsapp.crypto import decrypt

log = logging.getLogger("qorvex.whatsapp")

# Meta error codes worth explaining in plain words.
FRIENDLY = {
    190: "Meta access token expired or is invalid. Paste a new permanent token in WhatsApp Settings.",
    131047: "More than 24 hours since the customer's last message. Send an approved template instead.",
    131026: "Message couldn't be delivered. The number may not be on WhatsApp.",
    131030: "This number isn't in your Meta test recipients list. Add it in Meta, or use a live number.",
    131056: "Too many messages to this number in a short time. Try again later.",
    132000: "The template's variables don't match. Check the number of {{ }} values.",
    132001: "Template not found or not approved yet for this language.",
    132015: "Template is paused by Meta because of low quality.",
    131048: "Spam rate limit hit. Meta has limited this number for now.",
    100: "Meta rejected the request. Check the Phone number ID / WhatsApp Business Account ID.",
}


class MetaError(Exception):
    def __init__(self, message: str, code: int | None = None):
        super().__init__(message)
        self.message = message
        self.code = code


def _graph(path: str) -> str:
    return f"https://graph.facebook.com/{get_settings().meta_graph_version}/{path.lstrip('/')}"


class MetaClient:
    def __init__(self, acc: WaAccount):
        self.acc = acc
        self.test = acc.mode != "live"
        self.token = decrypt(acc.access_token_enc)

    # ------------------------------------------------------------ http
    def _call(self, method: str, path: str, **kw) -> dict:
        if not self.token:
            raise MetaError("WhatsApp isn't connected. Add your Meta access token in WhatsApp Settings.")
        try:
            r = httpx.request(method, _graph(path), headers={"Authorization": f"Bearer {self.token}"}, timeout=20, **kw)
        except httpx.HTTPError as e:
            raise MetaError(f"Couldn't reach Meta ({e.__class__.__name__}). Check your internet connection.") from e
        data = r.json() if r.headers.get("content-type", "").startswith(("application/json", "text/javascript")) else {}
        if r.status_code >= 400 or "error" in data:
            err = data.get("error", {})
            code = err.get("code")
            detail = (err.get("error_data") or {}).get("details") or err.get("message") or f"HTTP {r.status_code}"
            raise MetaError(FRIENDLY.get(code, detail), code)
        return data

    # ------------------------------------------------------------ account
    def phone_info(self) -> dict:
        if self.test:
            return {"display_phone_number": self.acc.display_phone or "+91 00000 00000 (test)", "verified_name": self.acc.verified_name or "Test number", "quality_rating": "GREEN"}
        if not self.acc.phone_number_id:
            raise MetaError("Add the Phone number ID from Meta first.")
        return self._call("GET", self.acc.phone_number_id, params={"fields": "display_phone_number,verified_name,quality_rating"})

    # ------------------------------------------------------------ messages
    def _send(self, payload: dict) -> str:
        if self.test:
            return f"test.{uuid.uuid4().hex}"
        data = self._call("POST", f"{self.acc.phone_number_id}/messages", json={"messaging_product": "whatsapp", **payload})
        return data["messages"][0]["id"]

    def send_text(self, to: str, body: str) -> str:
        return self._send({"recipient_type": "individual", "to": to, "type": "text", "text": {"preview_url": True, "body": body}})

    def send_interactive(self, to: str, body: str, options: list[str]) -> str:
        """Reply buttons (up to 3, 20 chars each) or a list (up to 10 rows, 24 chars) for a chatbot flow step."""
        body = (body or "Please choose:")[:1024]
        if len(options) <= 3 and all(len(o) <= 20 for o in options):
            action = {"buttons": [{"type": "reply", "reply": {"id": f"opt{i}", "title": o[:20]}} for i, o in enumerate(options)]}
            kind = "button"
        else:
            action = {"button": "Choose", "sections": [{"title": "Options", "rows": [{"id": f"opt{i}", "title": o[:24]} for i, o in enumerate(options[:10])]}]}
            kind = "list"
        return self._send({"recipient_type": "individual", "to": to, "type": "interactive",
                           "interactive": {"type": kind, "body": {"text": body}, "action": action}})

    def send_template(self, to: str, name: str, language: str, params: list[str], buttons: list[dict] | None = None,
                      url_params: list[str] | None = None) -> str:
        """`url_params` fill the {{1}} at the end of dynamic URL buttons, in button order."""
        tpl: dict = {"name": name, "language": {"code": language}}
        comps: list[dict] = []
        if params:
            comps.append({"type": "body", "parameters": [{"type": "text", "text": p or "-"} for p in params]})
        url_left = list(url_params or [])
        for i, b in enumerate(buttons or []):
            if b.get("type") == "URL" and "{{" in (b.get("url") or ""):
                comps.append({"type": "button", "sub_type": "url", "index": str(i), "parameters": [{"type": "text", "text": url_left.pop(0) if url_left else "-"}]})
            elif b.get("type") == "OTP":  # the copy-code button carries the code too
                comps.append({"type": "button", "sub_type": "url", "index": str(i), "parameters": [{"type": "text", "text": (params or ["-"])[0]}]})
            elif b.get("type") == "FLOW":
                comps.append({"type": "button", "sub_type": "flow", "index": str(i),
                              "parameters": [{"type": "action", "action": {"flow_token": f"qorvex-{uuid.uuid4().hex[:16]}"}}]})
        if comps:
            tpl["components"] = comps
        return self._send({"recipient_type": "individual", "to": to, "type": "template", "template": tpl})

    def download_media(self, media_id: str, max_bytes: int = 16 * 1024 * 1024) -> tuple[bytes, str]:
        """Fetch an incoming media file (voice note, image…). Meta gives a short-lived URL that needs the same token.
        Returns (bytes, mime_type)."""
        if self.test:
            raise MetaError("Test mode has no Meta media to download.")
        info = self._call("GET", media_id)
        url, mime = info.get("url"), info.get("mime_type") or "application/octet-stream"
        if not url:
            raise MetaError("Meta returned no download link for this media.")
        if int(info.get("file_size") or 0) > max_bytes:
            raise MetaError("This file is too large to download.")
        try:
            r = httpx.request("GET", url, headers={"Authorization": f"Bearer {self.token}"}, timeout=60, follow_redirects=True)
        except httpx.HTTPError as e:
            raise MetaError(f"Couldn't download the media from Meta ({e.__class__.__name__}).") from e
        if r.status_code >= 400:
            raise MetaError(f"Meta media download failed (HTTP {r.status_code}). The link may have expired.")
        if len(r.content) > max_bytes:
            raise MetaError("This file is too large to download.")
        return r.content, mime.split(";")[0].strip()

    def mark_read(self, wamid: str) -> None:
        if self.test or not wamid:
            return
        try:
            self._call("POST", f"{self.acc.phone_number_id}/messages", json={"messaging_product": "whatsapp", "status": "read", "message_id": wamid})
        except MetaError as e:  # blue ticks are nice-to-have
            log.info("mark_read failed: %s", e.message)

    # ------------------------------------------------------------ templates
    def create_template(self, t) -> dict:
        if self.test:
            return {"id": f"test{t.id or ''}", "status": "APPROVED"}
        if not self.acc.waba_id:
            raise MetaError("Add the WhatsApp Business Account ID in Settings to create templates.")
        return self._call("POST", f"{self.acc.waba_id}/message_templates", json=template_payload(t))

    def list_templates(self) -> list[dict]:
        if self.test:
            return []
        if not self.acc.waba_id:
            raise MetaError("Add the WhatsApp Business Account ID in Settings.")
        out, after = [], None
        for _ in range(10):  # 10 pages x 100 is plenty
            params = {"fields": "id,name,language,status,category,components,rejected_reason", "limit": 100}
            if after:
                params["after"] = after
            data = self._call("GET", f"{self.acc.waba_id}/message_templates", params=params)
            out += data.get("data", [])
            after = (data.get("paging") or {}).get("cursors", {}).get("after")
            if not (data.get("paging") or {}).get("next"):
                break
        return out

    def delete_template(self, name: str, meta_id: str | None) -> None:
        if self.test:
            return
        params = {"name": name}
        if meta_id:
            params["hsm_id"] = meta_id
        self._call("DELETE", f"{self.acc.waba_id}/message_templates", params=params)


VAR_RE = re.compile(r"\{\{(\d+)\}\}")


def var_count(text: str) -> int:
    nums = [int(n) for n in VAR_RE.findall(text or "")]
    return max(nums) if nums else 0


def _auth_payload(t) -> dict:
    otp = next((b for b in (t.buttons or []) if b.get("type") == "OTP"), {})
    comps: list[dict] = [{"type": "BODY", "add_security_recommendation": bool(otp.get("security", True))}]
    if otp.get("expiry"):
        comps.append({"type": "FOOTER", "code_expiration_minutes": int(otp["expiry"])})
    comps.append({"type": "BUTTONS", "buttons": [{"type": "OTP", "otp_type": otp.get("otp_type", "COPY_CODE"), "text": otp.get("text") or "Copy code"}]})
    return {"name": t.name, "language": t.language, "category": "AUTHENTICATION", "components": comps}


def template_payload(t) -> dict:
    if t.category == "AUTHENTICATION":
        return _auth_payload(t)
    comps: list[dict] = []
    if t.header:
        comps.append({"type": "HEADER", "format": "TEXT", "text": t.header})
    body: dict = {"type": "BODY", "text": t.body}
    n = var_count(t.body)
    if n:
        ex = (list(t.examples or []) + ["sample"] * n)[:n]
        body["example"] = {"body_text": [ex]}
    comps.append(body)
    if t.footer:
        comps.append({"type": "FOOTER", "text": t.footer})
    if t.buttons:
        btns = []
        for b in t.buttons:
            if b.get("type") == "URL":
                btns.append({"type": "URL", "text": b["text"], "url": b.get("url", ""), **({"example": [b["example"]]} if b.get("example") else {})})
            elif b.get("type") == "PHONE_NUMBER":
                btns.append({"type": "PHONE_NUMBER", "text": b["text"], "phone_number": b.get("phone", "")})
            elif b.get("type") == "FLOW":
                btns.append({"type": "FLOW", "text": b["text"], "flow_id": b.get("flow_id", ""), "flow_action": "navigate",
                             **({"navigate_screen": b["navigate_screen"]} if b.get("navigate_screen") else {})})
            else:
                btns.append({"type": "QUICK_REPLY", "text": b["text"]})
        comps.append({"type": "BUTTONS", "buttons": btns})
    return {"name": t.name, "language": t.language, "category": t.category, "components": comps}


def render(text: str, params: list[str]) -> str:
    """Fill {{1}}, {{2}}… for the CRM's own copy of a sent template."""
    return VAR_RE.sub(lambda m: params[int(m.group(1)) - 1] if 0 < int(m.group(1)) <= len(params) else m.group(0), text or "")
