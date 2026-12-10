"""Built-in email templates and the merge tags they can use.

Write bodies as plain text: a blank line starts a new paragraph. Simple HTML also works.
Tags look like {{lead.name}}; an unknown or empty tag becomes blank.
"""

CATEGORIES = {
    "lead": "Leads & follow-up",
    "meeting": "Meetings & site visits",
    "invoice": "Invoices & payments",
    "agreement": "Agreements (SLA)",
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
}


def variables_for(category: str) -> list[tuple[str, str]]:
    return COMMON_VARS + CATEGORY_VARS.get(category, [])
