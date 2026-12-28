"""Which parts of Qorvex a company may use. The platform owner switches modules on or off per company (owner portal).

A company with `modules` = NULL has everything (every company made before this existed). Login, the home page, Team
(managing logins) and the Support Desk are always available. The frontend keeps the same table in src/lib/modules.ts.
"""

import re

MODULES: list[dict] = [
    {"key": "leads", "label": "Leads & Pipeline", "hint": "Leads, deal board, follow-ups, import, lead sources, recovery"},
    {"key": "calling", "label": "AI Calling & Coach", "hint": "Next Calls, Call button, live coach, call review, objection coach, lost deals",
     "requires": ["leads"]},
    {"key": "whatsapp", "label": "WhatsApp & AI Support", "hint": "Inbox, contacts, AI assistant, knowledge base, flows, broadcasts"},
    {"key": "email", "label": "Email", "hint": "Email templates, broadcasts and mailbox"},
    {"key": "reports", "label": "Reports & Forecast", "hint": "Daily report, revenue forecast, what-if simulator"},
    {"key": "money", "label": "Billing & Contracts", "hint": "Invoices, payments, e-sign agreements, response-time SLA"},
    {"key": "hr", "label": "Attendance & Leave", "hint": "Check-in, attendance, leave, departments, activity monitor"},
    {"key": "recruit", "label": "AI Recruitment", "hint": "Jobs, AI resume screening, interviews"},
    {"key": "accounts", "label": "AI Accounts", "hint": "Dealer orders to Tally entries"},
]
KEYS = [m["key"] for m in MODULES]
LABEL = {m["key"]: m["label"] for m in MODULES}

# API path -> module. First match wins, so the specific lead sub-paths (calls, live coach, brief) come before /api/leads.
_RULES: list[tuple[re.Pattern, str]] = [(re.compile(p), k) for p, k in [
    (r"^/api/leads/\d+/(calls|live|brief)(/|$)", "calling"),
    (r"^/api/(queue|calls|copilot|phone-calls|telephony)(/|$)", "calling"),
    (r"^/api/ai/status$", "calling"),
    (r"^/api/reports/lost-deals", "calling"),
    (r"^/api/(leads|tasks|silent-leads|duplicates|recovery|integrations|relationship-health)(/|$)", "leads"),
    (r"^/api/research(/|$)", "leads"),
    (r"^/api/(whatsapp|ai-support)(/|$)", "whatsapp"),
    (r"^/api/email(/|$)", "email"),
    (r"^/api/(reports|planning)(/|$)", "reports"),
    (r"^/api/(invoices|billing|agreements|sla)(/|$)", "money"),
    (r"^/api/hr/(attendance|monitoring|departments|leaves|holidays|late-requests|policies|exemptions|summary|board|settings)(/|$)", "hr"),
    (r"^/api/hiring(/|$)", "recruit"),
    (r"^/api/accounts(/|$)", "accounts"),
]]


def module_for(path: str) -> str | None:
    for rx, key in _RULES:
        if rx.search(path):
            return key
    return None


def clean(keys: list[str] | None) -> list[str] | None:
    """Known keys only, in catalog order, with what they need (AI Calling needs Leads). None = everything."""
    if keys is None:
        return None
    want = set(keys) & set(KEYS)
    for m in MODULES:
        if m["key"] in want:
            want.update(m.get("requires", []))
    return [k for k in KEYS if k in want]


def enabled(org) -> list[str]:
    return list(KEYS) if org.modules is None else [k for k in KEYS if k in org.modules]


def allowed(org, path: str) -> bool:
    key = module_for(path)
    return key is None or org.modules is None or key in org.modules
