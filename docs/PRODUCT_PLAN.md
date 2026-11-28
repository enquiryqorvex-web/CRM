# QORVEX — Sales Intelligence OS

> **Let humans sell. Let AI handle the sales work.**
> The AI operating system for human sales teams. No voice bots, no replacing people.
> We give back the hours that telecallers and sales reps lose to notes, data entry,
> lead research and reporting.

---

## 1. Analysis of the idea

### What is strong
| Strength | Why it matters |
|---|---|
| "Assist humans, don't replace them" | Indian SMB owners trust their own team more than a bot. A voice bot needs a big change in how they work; an assistant doesn't. Faster to sell. |
| Pain is daily and visible | 20 telecallers × 100 calls means 2,000 manual note entries a day. Managers already feel this cost. |
| Clear buyer | 10–100 seat sales teams in real estate, insurance, education, recruitment and agencies. The owner signs the cheque, the manager feels the pain. |
| SaaS-friendly | Per-seat monthly pricing, plus usage pricing for AI minutes. |

### Risks, and how we handle them
| Risk | Reality | Our answer |
|---|---|---|
| **Getting the call audio** | Most Indian telecallers call from their mobile SIM. A web app can't hear that call. | 3 inputs, in this order: (1) upload a recording, since Android saves call recordings; (2) **cloud telephony webhooks** (Exotel, Knowlarity, Ozonetel, MCube, Twilio) that send the recording URL after every call; (3) a browser softphone later. |
| **Tamil/Hindi/English mixed speech** | Normal STT does badly on Tanglish. | The STT provider is pluggable and tested on real code-mixed calls (Sarvam, Deepgram multilingual, Google Chirp, Whisper large-v3). **This is our moat:** global CRMs don't handle it well. |
| **AI writes wrong data into the CRM** | One bad auto-update and managers stop trusting us. | **"AI suggests → rep approves in 1 tap."** Every AI change shows a diff and a confidence score. Auto-apply is per-org, only for high confidence. |
| **Live copilot is hard** | Real-time audio streaming plus low-latency LLM, on a mobile SIM call. | Ship a non-audio **Objection Handler** first: the rep taps "Price too high" and gets 3 tested replies instantly. Live listening comes in Phase 5 with telephony. |
| **Privacy / legal** | India's **DPDP Act 2023** covers this; recording needs consent. | A consent flag on every call, a configurable consent script, retention policy (auto-delete audio after N days, keep the transcript), PII masking in logs, data per organization (multi-tenant isolation). |
| **"Just another CRM"** | Buyers already have Excel, Zoho or LeadSquared. | Excel import with **AI column mapping** in under 2 minutes, plus webhooks and CSV export. We sit on top of their process instead of asking them to migrate. |

### Validation before heavy AI spend
Talk to **10–15 sales managers** (2–3 per target industry) before Phase 2:
1. How many hours a day does a rep spend on notes, updates and reports?
2. How do calls happen today: mobile SIM, cloud telephony, or a dialer app?
3. What do you do with call recordings today?
4. Why do deals get lost, and do you track it?
5. Would you pay ₹X per seat per month if notes and updates were automatic?

Show them the Phase 1 demo during these talks. A working product gets much more honest feedback than slides.

---

## 2. Feature set

### Core AI features (from the original idea)
1. **AI Call Intelligence**: recording or transcript in; requirements, budget, interest level, competitors, objections and next follow-up out.
2. **Automatic CRM Updater**: call summary, status change, next action and follow-up reminder, approved by the rep in one tap.
3. **AI Lead Research Engine**: dedupe, invalid number/email detection, company and website research, fit score, priority shortlist.
4. **AI Sales Copilot**: objection handling and next-best-question suggestions.
5. **Lost Deal Intelligence**: classifies the reason for every lost lead, with a monthly "why we lose" report for the owner.

### Extra features we add (high value, low cost)
| # | Feature | Why it sells |
|---|---|---|
| E1 | **Today's Call Queue (Power Dialer mode)** | Reps open the app and see "who to call now", ranked by AI score and overdue follow-ups. Click-to-call, then log the outcome in 2 taps, then the next lead. This alone boosts calls per day. |
| E2 | **Auto Daily Report** | The doc lists "daily reports" as a pain. A manager report (calls, talk time, conversions, hot leads) is generated automatically every evening and sent on WhatsApp/email. |
| E3 | **WhatsApp follow-up drafts** | After a call, AI drafts a WhatsApp message in the customer's language (Tamil/Hindi/English) and the rep sends it with one tap. In India follow-up happens on WhatsApp. |
| E4 | **Leads Going Cold alert** | Detects interested leads with no touch in N days and nudges the owner. Saves revenue that is silently leaking. |
| E5 | **AI Call Scorecard / Coaching** | Each call is scored: did the rep ask about budget, handle objections, set a next step? The manager sees coaching points per rep. |
| E6 | **Ask Qorvex** | Ask questions in plain language: "How many hot leads from Chennai this week?" "Who has the most overdue follow-ups?" |
| E7 | **Smart Excel Import** | Upload any messy Excel. AI maps the columns, normalises phone numbers (+91) and flags duplicates before import. |
| E8 | **Lead Source ROI** | Which source (Facebook ads, 99acres, walk-in, referral) actually converts. Marketing spend decisions follow. |
| E9 | **Mobile-first PWA** | Field and telecaller teams work on phones. Installable, fast, usable one-handed. |

---

## 3. Architecture

```
┌──────────────────────┐      ┌────────────────────────────────────────┐
│  React web app (PWA) │ ───▶ │  FastAPI  (REST, JWT auth, multi-tenant)│
│  Vite + TS + Tailwind│      │  ├─ CRM core: leads, activities, tasks │
└──────────────────────┘      │  ├─ AI services (provider-agnostic)    │
                              │  │   ├─ STT  (Sarvam/Deepgram/Whisper)  │
   Telephony webhooks ──────▶ │  │   └─ LLM  (Claude, pluggable)        │
   (Exotel/Knowlarity)        │  └─ Background jobs (calls, research)   │
                              └──────────────┬─────────────────────────┘
   n8n  ◀──── webhooks / API ───────────────┤
   (WhatsApp, email, Sheets)                 ▼
                                   PostgreSQL (SQLite in local dev)
                                   Object storage for recordings (S3/R2)
```

- **Multi-tenant from day one**: every row carries `org_id`; every query is scoped.
- **Roles**: `admin` (owner), `manager`, `rep`. Reps see their own leads, managers see the team.
- **AI behind interfaces**: `LLMProvider` and `STTProvider`, so we can switch vendors on cost and quality.
- **n8n for integrations**, so the core stays clean. WhatsApp and email go through n8n workflows triggered by our webhooks.

---

## 4. Roadmap

| Phase | Scope | Outcome |
|---|---|---|
| **0. Foundation** ✅ | Repo, FastAPI, React, auth, orgs, roles, design system | Team can build in parallel |
| **1. Core CRM** ✅ | Leads, pipeline (Kanban), activities timeline, follow-up tasks, dashboard, call queue, Excel import | **Client demo ready** |
| **2. Call Intelligence + Auto Updater** ✅ (local Whisper + Gemini free tier) | Upload recording or paste transcript, STT, LLM extraction, approve-diff UI, scorecard | The "wow" demo |
| **3. Lead Research Engine** ✅ | Dedupe, validation, website research, fit score, smart import | Better call queue |
| **4. Lost Deal + Reports** ✅ | Lost reason AI, monthly report, auto daily report, source ROI, cold-lead alerts | Owner-level value |
| **5. Copilot + Integrations** ✅ Copilot · ⏭ telephony, n8n | Objection handler, WhatsApp drafts, telephony webhooks, n8n, Ask Qorvex | Stickiness |
| **6. SaaS** | Signup and onboarding, Razorpay subscriptions, usage metering, audit log, PostgreSQL + Alembic in prod | Sellable product |

### Team split (4 members)
| Member | Owns |
|---|---|
| 1 | `frontend/`: UI, dashboard, call queue, PWA |
| 2 | `backend/app/api`, `models`: CRM core, auth, multi-tenancy, DB migrations |
| 3 | `backend/app/ai`: call intelligence, STT, lead research |
| 4 | Copilot, telephony and n8n integrations, testing and CI |

---

## 5. Pricing hypothesis (validate with customers)
| Plan | Price (per seat / month) | Includes |
|---|---|---|
| Starter | ₹499 | CRM, call queue, daily report |
| Growth | ₹1,299 | + Call Intelligence (500 min/seat), Lead Research |
| Scale | ₹2,499 | + Copilot, coaching, integrations, priority support |

AI minutes over the limit are billed per minute. Target gross margin above 70%.
