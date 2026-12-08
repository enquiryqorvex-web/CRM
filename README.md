# Qorvex — Sales Intelligence OS

> **Let humans sell. Let AI handle the sales work.**
> The AI operating system for human sales teams: telecallers and sales reps spend their time on customers, while Qorvex handles notes, CRM updates, lead research and reports.

Product analysis, feature plan and roadmap: [docs/PRODUCT_PLAN.md](docs/PRODUCT_PLAN.md)

## What works today

| Module | What it does |
|---|---|
| **Dashboard** | Calls today, follow-ups due/overdue, pipeline value, wins this month, calling trend, funnel, hottest leads, leads going cold, lost-deal reasons, team leaderboard, lead-source conversion |
| **Call Queue** | "Who do I call next?", ranked by overdue follow-ups, due today, then fresh leads by AI priority score. Click-to-call, WhatsApp, 2-tap call logging, auto-advance to the next lead |
| **Leads** | Search, stage/owner/source filters, sorting, pagination; India-aware phone validation (+91) and duplicate blocking |
| **Lead profile** | Stage stepper, activity timeline, log call/note/WhatsApp, follow-up presets, reassign owner, lost reason capture |
| **Pipeline** | Drag-and-drop Kanban with stage totals in ₹ Lakh/Crore |
| **Follow-ups** | Overdue / today / upcoming / completed, synced with each lead's next follow-up |
| **Excel import** | Auto-detects columns ("Customer Name", "Mobile No", "Location"…), normalises numbers, skips duplicates, round-robin assigns to reps. **Sample Excel** download (Leads and Import pages) with the right columns, example rows and a "How to fill" tab. Columns it doesn't know are kept as business details, never dropped |
| **Lead fields** (`/settings/lead-fields`) | Every business asks different things: BHK and location, course and qualification, model and fuel type… Each company picks its own extra lead fields (text, number, date, dropdown), starting from a ready-made set for its industry. They appear in Add/Edit lead, a "Business details" card on the lead page, the sample Excel, and the AI prompts |
| **WhatsApp Business** (Meta Cloud API) | Own sidebar section. **Inbox**: every customer chat with filters (unread, needs human, mine, unassigned), assign, close, delivery/read ticks, Meta's 24-hour rule enforced (templates after that), AI extract of lead details into the lead. **AI Assistant**: answers enquiries 24x7 from your business info in the customer's language, collects details into the lead, hands over to a person when needed, never invents prices; your own system prompt (tone, sales script) on top of built-in safety rules; playground to test it. **Templates**: Marketing, Utility and Authentication (OTP) types, created with live phone preview, submitted to Meta for approval, sync statuses. **Flow Templates**: keyword-triggered chatbot flows built on a visual node canvas (trigger, message with reply buttons, question saved into a lead field, hand-off, end, fallback), 6 master templates, AI flow builder from a plain-English description, test chat, live/standby; live flows answer before the AI assistant. **Bulk campaigns**: send to numbers uploaded from Excel/CSV (Name, Phone, extra columns as values) or typed in, or to CRM leads by owner/city; per-contact variables with fallbacks, preview, send now or schedule, sent/delivered/read/replied/failed funnel; STOP opt-outs skipped. **Data tools**: contacts from WhatsApp chat exports or pasted lists into leads, number cleaner, CSV export. **Settings & API**: connect your number (Phone number ID, WABA ID, permanent token, encrypted at rest), webhook URL + verify token, signature check, step-by-step Meta guide, API key and docs for sending messages/templates and creating leads from your website. **Test mode** tries everything without Meta, with a message simulator |
| **AI Call Intelligence** | Upload a call recording (or paste a transcript). Local Whisper transcribes it (Tamil/English/Tanglish), Gemini extracts summary, requirement, budget, timeline, competitors, objections with better replies, a call scorecard, and a WhatsApp follow-up draft in the customer's language. The rep ticks the suggested CRM changes (stage, budget, deal value, follow-up) and applies them in one click |
| **Lead Research** | Data health scan: duplicates (same phone / email / name + city) with one-click merge (manager), bad contacts, leads not contacted, missing requirement/budget, unassigned. **AI lead brief** on every lead: needs, buying signals, risks, pitch, questions to ask, fit score, plus optional company-website research (private/internal addresses are blocked) |
| **Live Call Coach** | Phone on speaker next to the laptop: the CRM listens during the call, shows a live transcript, and warns the rep the moment the lead starts slipping (price worry, competitor, "yosichu solren", family decision…) with a loss-risk meter, what to say now and what to ask next. Instant playbook tips appear in seconds; AI coaching refreshes every ~12 s. End the call and it is saved for the full Call Intelligence analysis. In the Call Queue and on every lead |
| **Sales Copilot** | Type what the customer said and get 3 honest replies (empathise / value / question) in Tanglish, Tamil, English or Hinglish, plus the next question and what to avoid. A built-in objection playbook works instantly without AI. Also embedded in the Call Queue |
| **Lost Deal AI** | Lost deals by reason, stage, source and rep, a 6-month trend, competitors and objections heard on calls, AI root-cause analysis with actions, and a win-back list with one-click reopen. Only totals go to the AI, never names or phone numbers |
| **Daily Report** | Per-rep and team numbers for any day (calls, connect rate, talk time, new leads, wins, follow-ups, AI call scores), an AI summary, **Copy for WhatsApp**, and Print / Save as PDF |
| **Sign-up** | "Create organisation" on the login page: any company can open its own private workspace and becomes its admin |
| **Owner portal** (`/owner`) | For the Qorvex platform owner: all companies with users/leads/credits, create a company with its admin login, suspend/re-activate, wallet credits add/deduct with full history, add users to any company, change roles, reset passwords, deactivate users |
| **Team & roles** | Admin / manager / rep. Reps only see their own leads; every row is scoped to the organisation (multi-tenant) |

## Tech stack

- **Frontend:** React 19, TypeScript, Vite, Tailwind CSS v4, TanStack Query, React Router, Recharts
- **Backend:** FastAPI, SQLAlchemy 2, Pydantic v2, JWT auth (bcrypt)
- **Database:** SQLite for local dev, PostgreSQL in production (just change `DATABASE_URL`)
- **AI (low-cost stack):** local **Whisper** via faster-whisper (free, offline) + **Gemini API** (free tier) behind a provider interface. Swap provider/model/key later in `backend/.env` only
- **Coming next:** n8n for WhatsApp/email automation

## Run it locally

Prerequisites: **Python 3.12+** and **Node.js 20+**.

### Going live with real data

```powershell
cd backend
.\.venv\Scripts\activate
python -m app.setup_prod     # backs up the DB, deletes ALL demo data, creates your company + admin login
```

Then log in, add your team on the **Team** page, and upload your leads on **Import**.

Owner portal login (create once; run again to reset the password):

```powershell
python -m app.create_owner --email you@example.com --name "Your Name"   # password goes to backend/OWNER_LOGIN.txt
```

Open http://localhost:5173/owner and sign in. Delete `OWNER_LOGIN.txt` after saving the password.

### 1. Backend (API on http://localhost:8000)

```powershell
cd backend
python -m venv .venv
.\.venv\Scripts\activate          # macOS/Linux: source .venv/bin/activate
pip install -r requirements.txt
python -m app.seed                 # demo data (use --reset to recreate)
uvicorn app.main:app --reload --port 8000
```

API docs: http://localhost:8000/docs

### AI Call Intelligence setup (one time)

1. Get a free Gemini key at https://aistudio.google.com/apikey
2. Copy `backend/.env.example` to `backend/.env` and set `GEMINI_API_KEY=...`
3. Restart the backend. Open any lead, then use the **AI Call Intelligence** section.

| Setting (`backend/.env`) | Default | Notes |
|---|---|---|
| `GEMINI_MODEL` | `gemini-3.5-flash-lite` | Fast, and has the most free-tier capacity. `gemini-2.5-*` models are deprecated, so don't use them |
| `GEMINI_FALLBACK_MODELS` | `gemini-3.6-flash,gemini-3.8-flash` | Tried in order when a model is busy (free-tier 503/504/429) |
| `WHISPER_MODEL` | `small` | `base` = fastest, `medium` / `large-v3-turbo` = better Tamil (slower, more RAM) |
| `WHISPER_DEVICE` | `auto` | Uses an NVIDIA GPU when CUDA works, otherwise falls back to CPU automatically |
| `WHISPER_LANGUAGE` | empty (auto-detect) | Set `ta` to force Tamil |

- The Whisper model downloads once to `backend/models/` the first time a recording is analysed (`small` is about 480 MB).
- ⚠️ **Free Gemini tier:** Google may use submitted content to improve its products. Use demo/test calls only. Move to a paid key before processing real client calls, and set `LLM_FREE_TIER=false`.
- Recordings are stored in `backend/uploads/`. That folder is git-ignored and must never be committed.
- AI never changes a lead by itself. The rep reviews and applies the suggestions.

### Tests

```powershell
cd backend
python -m tests.test_ai_features                   # Lead Research, Copilot, Lost Deal AI, Daily Report (temp DB, fake AI)
python -m tests.test_call_intelligence             # API, permissions and apply flow (temp DB, no API quota used)
python -m tests.test_whatsapp                      # WhatsApp: webhook, inbox, assistant, templates, campaigns, tools, API (Meta + AI faked)
python -m tests.test_lead_fields                   # Lead fields + import of unknown columns
python -m tests.test_call_intelligence call.wav    # also runs local Whisper on a real recording
```

### PostgreSQL (optional, instead of SQLite)

The driver is already in `requirements.txt`. Create a database in pgAdmin, then in `backend/.env`:
`DATABASE_URL=postgresql+psycopg://USER:PASSWORD@localhost:5432/qorvex`, then run `python -m app.seed`.

### 2. Frontend (app on http://localhost:5173)

```powershell
cd frontend
npm install
npm run dev
```

The Vite dev server proxies `/api` to the backend.

### Demo logins (password `Qorvex@123`)

| Role | Email |
|---|---|
| Owner / admin | admin@qorvex.demo |
| Sales manager | manager@qorvex.demo |
| Telecaller | priya@qorvex.demo |

The login page also has one-click demo buttons, handy for client demos.

## Project structure

```
backend/
  app/
    main.py          FastAPI app + routers
    models.py        Organization, User, Lead, Activity, Task
    schemas.py       Request/response models
    services.py      Scoring, phone normalisation, helpers
    deps.py          Auth + tenant scoping
    api/             auth, leads, tasks, insights (queue, dashboard), calls, research, copilot, reports
    ai/              llm.py (provider + Gemini + fallback), stt.py (Whisper), pipeline.py, schemas.py, service.py, web.py (safe fetch)
    seed.py          Realistic demo data (real-estate team in Tamil Nadu)
frontend/
  src/
    pages/           Dashboard, Queue, Leads, LeadDetail, Pipeline, Followups, Import, Calls, Research, Copilot, LostDeals, DailyReport, Team, Login
    components/      Layout, LogCallPanel, CallIntelligence, LeadFormModal, Logo, UI primitives
    lib/             API client & types, queries, auth, formatting (₹ L/Cr)
docs/
  PRODUCT_PLAN.md    Analysis, features, architecture, roadmap, pricing
```

## Roadmap

1. ✅ Foundation + Core CRM
2. ✅ **AI Call Intelligence + Automatic CRM Updater**: local Whisper + Gemini, rep-approved updates, call scorecard, WhatsApp draft
3. ✅ Lead Research: data health, duplicate merge, AI lead brief, website research
4. ✅ Lost Deal AI + Daily Report (AI summary, WhatsApp copy, PDF)
5. ✅ Sales Copilot (text-based). ⏭ Next: cloud telephony (Exotel/Knowlarity) for live calls, n8n to auto-send the daily report on WhatsApp/email
6. SaaS: signup, Razorpay billing, PostgreSQL + Alembic migrations
