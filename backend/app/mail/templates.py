"""Built-in email templates and the merge tags they can use.

Write bodies as plain text: a blank line starts a new paragraph. Simple HTML also works.
Tags look like {{lead.name}}; an unknown or empty tag becomes blank.
"""

CATEGORIES = {
    "lead": "Leads & follow-up",
    "meeting": "Meetings & site visits",
    "invoice": "Invoices & payments",
    "agreement": "Agreements (SLA)",
    "hiring": "Hiring & interviews",
    "general": "General",
}

# Tags every template can use. Feature-specific ones (invoice.*, agreement.*) are added per category.
COMMON_VARS = [
    ("lead.name", "Lead name"),
    ("lead.first_name", "First name"),
    ("lead.phone", "Phone"),
    ("lead.email", "Email"),
    ("lead.company", "Company"),
    ("lead.city", "City"),
    ("lead.requirement", "Requirement"),
    ("lead.budget", "Budget"),
    ("owner.name", "Lead owner"),
    ("owner.phone", "Owner phone"),
    ("owner.email", "Owner email"),
    ("company.name", "Your company"),
    ("today", "Today's date"),
]
CATEGORY_VARS = {
    "invoice": [
        ("invoice.number", "Invoice number"),
        ("invoice.type", "Invoice type"),
        ("invoice.total", "Invoice total"),
        ("invoice.balance", "Balance due"),
        ("invoice.due_date", "Due date"),
        ("payment.amount", "Payment received"),
    ],
    "agreement": [
        ("agreement.number", "Agreement number"),
        ("agreement.total", "Agreement value"),
        ("agreement.sign_url", "Sign link"),
        ("agreement.expires", "Link expires"),
    ],
    "hiring": [
        ("candidate.name", "Candidate name"),
        ("candidate.first_name", "Candidate first name"),
        ("job.title", "Job title"),
        ("interview.round", "Interview round"),
        ("interview.when", "Date and time"),
        ("interview.mode", "In person / video / phone"),
        ("interview.where", "Place or meeting link"),
        ("interview.panel", "Interviewers"),
        ("booking.url", "Pick-your-time link"),
        ("screening.url", "Screening questions link"),
        ("reminder.when", "Reminder: tomorrow / 2 hours"),
    ],
}

DEFAULTS: dict[str, dict] = {
    "lead_welcome": {
        "name": "Welcome a new enquiry",
        "category": "lead",
        "subject": "Thanks for your enquiry, {{lead.first_name}}",
        "body": "Hi {{lead.first_name}},\n\nThank you for reaching out to {{company.name}}. "
        "I'm {{owner.name}} and I'll be helping you with your requirement.\n\n"
        "I'll call you shortly. If you'd like to talk sooner, reach me on {{owner.phone}}.\n\n"
        "Regards,\n{{owner.name}}\n{{company.name}}",
    },
    "no_answer": {
        "name": "Tried calling, no answer",
        "category": "lead",
        "subject": "Tried reaching you, {{lead.first_name}}",
        "body": "Hi {{lead.first_name}},\n\nI tried calling you today about your enquiry but couldn't get through. "
        "Please let me know a good time to call, or call me back on {{owner.phone}}.\n\n"
        "Regards,\n{{owner.name}}\n{{company.name}}",
    },
    "post_call": {
        "name": "After a call",
        "category": "lead",
        "subject": "Great speaking with you, {{lead.first_name}}",
        "body": "Hi {{lead.first_name}},\n\nThank you for your time on the call today. As discussed, "
        "here's a quick summary of your requirement: {{lead.requirement}}.\n\n"
        "I'll get back to you with the details. Feel free to reply to this email with any questions.\n\n"
        "Regards,\n{{owner.name}}\n{{company.name}}",
    },
    "follow_up": {
        "name": "Follow-up",
        "category": "lead",
        "subject": "Following up on your enquiry",
        "body": "Hi {{lead.first_name}},\n\nJust following up on our last conversation. "
        "Is there anything else you'd like to know before we take the next step?\n\n"
        "Regards,\n{{owner.name}}\n{{company.name}}",
    },
    "meeting_confirm": {
        "name": "Meeting / site visit confirmation",
        "category": "meeting",
        "subject": "Your visit with {{company.name}} is confirmed",
        "body": "Hi {{lead.first_name}},\n\nThis is to confirm your visit with {{company.name}}. "
        "{{owner.name}} will be there to meet you. If you need to reschedule, call {{owner.phone}}.\n\n"
        "See you soon,\n{{company.name}}",
    },
    "invoice_send": {
        "name": "Send invoice",
        "category": "invoice",
        "subject": "Invoice {{invoice.number}} from {{company.name}}",
        "body": "Hi {{lead.first_name}},\n\nPlease find attached invoice {{invoice.number}} for {{invoice.total}}, "
        "due by {{invoice.due_date}}.\n\nThank you for your business.\n\nRegards,\n{{company.name}}",
    },
    "payment_received": {
        "name": "Payment received",
        "category": "invoice",
        "subject": "Payment received for {{invoice.number}}",
        "body": "Hi {{lead.first_name}},\n\nWe've received your payment of {{payment.amount}} for invoice {{invoice.number}}. "
        "Balance due: {{invoice.balance}}.\n\nThank you,\n{{company.name}}",
    },
    "payment_reminder": {
        "name": "Payment reminder",
        "category": "invoice",
        "subject": "Reminder: invoice {{invoice.number}} is due",
        "body": "Hi {{lead.first_name}},\n\nA friendly reminder that {{invoice.balance}} is due on invoice {{invoice.number}} "
        "(due {{invoice.due_date}}). Please ignore this if you've already paid.\n\nRegards,\n{{company.name}}",
    },
    "agreement_sign_request": {
        "name": "Agreement: please sign",
        "category": "agreement",
        "subject": "Please sign agreement {{agreement.number}}",
        "body": "Hi {{lead.first_name}},\n\nPlease review and sign the service agreement {{agreement.number}} "
        "for {{agreement.total}} using this link:\n\n{{agreement.sign_url}}\n\n"
        "The link is valid until {{agreement.expires}}.\n\nRegards,\n{{owner.name}}\n{{company.name}}",
    },
    "agreement_signed": {
        "name": "Agreement signed",
        "category": "agreement",
        "subject": "Agreement {{agreement.number}} signed",
        "body": "Hi {{lead.first_name}},\n\nThank you for signing agreement {{agreement.number}}. "
        "A copy is attached for your records.\n\nRegards,\n{{company.name}}",
    },
    "interview_invite": {
        "name": "Interview: invite candidate",
        "category": "hiring",
        "subject": "Interview for {{job.title}} at {{company.name}}",
        "body": "Hi {{candidate.first_name}},\n\nThank you for applying for {{job.title}}. We'd like to invite you to the {{interview.round}}.\n\n"
        "When: {{interview.when}}\nHow: {{interview.mode}}\nWhere: {{interview.where}}\n\n"
        "A calendar invite is attached. If this time doesn't work, just reply to this email.\n\nRegards,\n{{owner.name}}\n{{company.name}}",
    },
    "interview_rescheduled": {
        "name": "Interview: new time",
        "category": "hiring",
        "subject": "New time for your {{job.title}} interview",
        "body": "Hi {{candidate.first_name}},\n\nYour {{interview.round}} for {{job.title}} has moved to a new time.\n\n"
        "When: {{interview.when}}\nHow: {{interview.mode}}\nWhere: {{interview.where}}\n\n"
        "The updated calendar invite is attached.\n\nRegards,\n{{owner.name}}\n{{company.name}}",
    },
    "interview_cancelled": {
        "name": "Interview: cancelled",
        "category": "hiring",
        "subject": "Your {{job.title}} interview is cancelled",
        "body": "Hi {{candidate.first_name}},\n\nWe're sorry, the {{interview.round}} planned for {{interview.when}} is cancelled. "
        "We'll be in touch about next steps.\n\nRegards,\n{{owner.name}}\n{{company.name}}",
    },
    "application_received": {
        "name": "Application received (from your website)",
        "category": "hiring",
        "subject": "We got your application for {{job.title}}",
        "body": "Hi {{candidate.first_name}},\n\nThank you for applying for {{job.title}} at {{company.name}}. "
        "Our team will look at your profile and get back to you soon.\n\nRegards,\n{{company.name}}",
    },
    "interview_booking": {
        "name": "Interview: pick your time",
        "category": "hiring",
        "subject": "Pick a time for your {{job.title}} interview",
        "body": "Hi {{candidate.first_name}},\n\nThank you for applying for {{job.title}} at {{company.name}}. "
        "We'd like to talk to you. Please pick a time that suits you here:\n\n{{booking.url}}\n\n"
        "You'll get a calendar invite as soon as you book.\n\nRegards,\n{{owner.name}}\n{{company.name}}",
    },
    "screening_invite": {
        "name": "AI Recruitment: screening questions",
        "category": "hiring",
        "subject": "A few quick questions about your {{job.title}} application",
        "body": "Hi {{candidate.first_name}},\n\nThank you for applying for {{job.title}} at {{company.name}}. "
        "To move ahead quickly, please answer a few short questions (about 2 minutes, works on your phone):\n\n{{screening.url}}\n\n"
        "Regards,\n{{owner.name}}\n{{company.name}}",
    },
    "interview_reminder": {
        "name": "AI Recruitment: interview reminder",
        "category": "hiring",
        "subject": "Reminder: your {{job.title}} interview {{reminder.when}}",
        "body": "Hi {{candidate.first_name}},\n\nA quick reminder about your {{interview.round}} for {{job.title}}.\n\n"
        "When: {{interview.when}}\nHow: {{interview.mode}}\nWhere: {{interview.where}}\n\n"
        "If you can't make it, please reply to this email so we can find another time.\n\nRegards,\n{{owner.name}}\n{{company.name}}",
    },
    "interview_missed": {
        "name": "AI Recruitment: missed interview",
        "category": "hiring",
        "subject": "We missed you at your {{job.title}} interview",
        "body": "Hi {{candidate.first_name}},\n\nWe were expecting you for the {{interview.round}} ({{interview.when}}) but couldn't connect. "
        "No problem, it happens. If you're still interested, please pick a new time here:\n\n{{booking.url}}\n\n"
        "Regards,\n{{owner.name}}\n{{company.name}}",
    },
    "interview_panel": {
        "name": "Interview: tell the interviewers",
        "category": "hiring",
        "subject": "Interview: {{candidate.name}} for {{job.title}} ({{interview.round}})",
        "body": "Hi,\n\nYou're on the panel for {{candidate.name}} ({{job.title}}, {{interview.round}}).\n\n"
        "When: {{interview.when}}\nHow: {{interview.mode}}\nWhere: {{interview.where}}\nPanel: {{interview.panel}}\n\n"
        "Please add your scorecard in Qorvex (Hiring → My interviews) right after the interview.\n\n{{company.name}}",
    },
}


def variables_for(category: str) -> list[tuple[str, str]]:
    return COMMON_VARS + CATEGORY_VARS.get(category, [])
