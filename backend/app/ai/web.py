"""Safe website fetcher for lead research.

Security: users supply the URL, so every hop (including redirects) is checked to resolve only to
public internet addresses. This blocks requests to localhost, the office LAN, cloud metadata, etc.
"""

from __future__ import annotations

import ipaddress
import re
import socket
from dataclasses import dataclass
from html.parser import HTMLParser
from urllib.parse import urljoin, urlparse

import httpx

from app.ai.llm import AIError

MAX_BYTES = 2 * 1024 * 1024
MAX_TEXT = 12_000
MAX_REDIRECTS = 4
FREE_EMAIL_DOMAINS = {
    "gmail.com", "googlemail.com", "yahoo.com", "yahoo.co.in", "outlook.com", "hotmail.com", "live.com",
    "rediffmail.com", "icloud.com", "ymail.com", "protonmail.com", "proton.me", "aol.com", "zoho.com",
}


@dataclass
class Page:
    url: str
    title: str | None
    description: str | None
    text: str


def website_from_email(email: str | None) -> str | None:
    if not email or "@" not in email:
        return None
    domain = email.rsplit("@", 1)[1].strip().lower()
    return None if domain in FREE_EMAIL_DOMAINS or "." not in domain else f"https://{domain}"


def normalize_url(raw: str) -> str:
    url = raw.strip()
    scheme = re.match(r"^([a-z][a-z0-9+.-]*)://", url, re.I)
    if scheme and scheme.group(1).lower() not in ("http", "https"):
        raise AIError("Only http:// and https:// websites can be researched.", retryable=False)
    if not scheme:
        url = "https://" + url
    p = urlparse(url)
    if p.scheme.lower() not in ("http", "https") or not p.hostname:
        raise AIError("Enter a valid website address, e.g. example.com", retryable=False)
    if p.port not in (None, 80, 443):
        raise AIError("Only standard web ports (80/443) are allowed.", retryable=False)
    return url


def _assert_public(host: str) -> None:
    try:
        infos = socket.getaddrinfo(host, None)
    except socket.gaierror as e:
        raise AIError(f"Website '{host}' could not be found. Check the address.", retryable=False) from e
    for info in infos:
        ip = ipaddress.ip_address(info[4][0])
        if not ip.is_global:
            raise AIError("That address points to a private/internal network and can't be researched.", retryable=False)


class _TextExtractor(HTMLParser):
    SKIP = {"script", "style", "noscript", "svg", "template", "iframe"}

    def __init__(self) -> None:
        super().__init__(convert_charrefs=True)
        self.parts: list[str] = []
        self.title: str | None = None
        self.description: str | None = None
        self._skip = 0
        self._in_title = False

    def handle_starttag(self, tag, attrs):
        if tag in self.SKIP:
            self._skip += 1
        elif tag == "title":
            self._in_title = True
        elif tag == "meta":
            a = {k.lower(): (v or "") for k, v in attrs}
            if a.get("name", "").lower() in ("description", "og:description") or a.get("property", "").lower() == "og:description":
                self.description = self.description or a.get("content", "").strip()[:500] or None

    def handle_endtag(self, tag):
        if tag in self.SKIP and self._skip:
            self._skip -= 1
        elif tag == "title":
            self._in_title = False

    def handle_data(self, data):
        if self._skip:
            return
        text = data.strip()
        if not text:
            return
        if self._in_title:
            self.title = (self.title or "") + text
        else:
            self.parts.append(text)


def fetch_page(raw_url: str) -> Page:
    url = normalize_url(raw_url)
    headers = {"User-Agent": "Mozilla/5.0 (compatible; QorvexResearch/1.0)", "Accept": "text/html,application/xhtml+xml"}
    with httpx.Client(timeout=12.0, follow_redirects=False, headers=headers) as client:
        for _ in range(MAX_REDIRECTS + 1):
            host = urlparse(url).hostname or ""
            _assert_public(host)
            try:
                with client.stream("GET", url) as resp:
                    if resp.is_redirect and resp.headers.get("location"):
                        url = normalize_url(urljoin(url, resp.headers["location"]))
                        continue
                    if resp.status_code >= 400:
                        raise AIError(f"The website returned an error ({resp.status_code}).", retryable=False)
                    ctype = resp.headers.get("content-type", "").lower()
                    if "html" not in ctype and "text" not in ctype:
                        raise AIError("That address is not a web page.", retryable=False)
                    body = b""
                    for chunk in resp.iter_bytes():
                        body += chunk
                        if len(body) > MAX_BYTES:
                            break
                    html = body.decode(resp.encoding or "utf-8", errors="replace")
                    break
            except httpx.TimeoutException as e:
                raise AIError("The website took too long to respond.", retryable=False) from e
            except httpx.HTTPError as e:
                raise AIError(f"Could not open the website ({type(e).__name__}).", retryable=False) from e
        else:
            raise AIError("The website redirected too many times.", retryable=False)

    ex = _TextExtractor()
    try:
        ex.feed(html)
    except Exception:  # malformed HTML: keep whatever was parsed
        pass
    text = re.sub(r"\s+", " ", " ".join(ex.parts)).strip()[:MAX_TEXT]
    if len(text) < 40 and not ex.description:
        raise AIError("The website has too little readable text to research (it may need JavaScript).", retryable=False)
    return Page(url=url, title=(ex.title or "").strip()[:200] or None, description=ex.description, text=text)
