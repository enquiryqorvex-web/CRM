"""Create a realistic demo org for client demos.

    python -m app.seed            # create demo data (skips if it exists)
    python -m app.seed --reset    # drop everything and recreate

Login: admin@qorvex.demo / manager@qorvex.demo / priya@qorvex.demo  — password: Qorvex@123
Super admin (local dev): superadmin@gmail.com / Superadmin@123 (also the owner portal login when INITIAL_OWNER_* is set)
"""

import random
import sys
from datetime import UTC, datetime, timedelta
from zoneinfo import ZoneInfo

from app.core.database import Base, SessionLocal, engine, utcnow
from app.core.security import hash_password
from app.models import Activity, ActivityType, Attendance, CallOutcome, Department, Lead, LeaveRequest, LeaveStatus, Organization, Role, Stage, Task, User, UserStatusLog
from app.services import compute_score

PASSWORD = "Qorvex@123"
SUPER_EMAIL, SUPER_PASSWORD = "superadmin@gmail.com", "Superadmin@123"  # local dev super admin
FIRST = ["Arun", "Karthik", "Priya", "Divya", "Suresh", "Lakshmi", "Vignesh", "Meena", "Rajesh", "Anitha", "Senthil",
         "Kavya", "Prakash", "Revathi", "Ganesh", "Deepa", "Murali", "Sangeetha", "Harish", "Nithya", "Bala", "Swathi",
         "Ramesh", "Janani", "Dinesh", "Keerthana", "Saravanan", "Pooja", "Manoj", "Sowmya", "Ashwin", "Gayathri",
         "Rahul", "Sneha", "Vikram", "Aishwarya", "Naveen", "Shalini", "Sathish", "Bhavani", "Imran", "Fathima",
         "Joseph", "Mary", "Arjun", "Nandhini", "Kumar", "Varsha"]
LAST = ["Kumar", "Raman", "Subramanian", "Krishnan", "Iyer", "Natarajan", "Pillai", "Reddy", "Shankar", "Mohan",
        "Venkatesh", "Rajan", "Sundaram", "Balaji", "Ganesan", "Murugan", "Nair", "Sharma", "Khan", "Thomas"]
CITIES = ["Chennai", "Chennai", "Chennai", "Coimbatore", "Coimbatore", "Madurai", "Trichy", "Bengaluru", "Salem", "Tiruppur"]
AREAS = {"Chennai": ["OMR", "Velachery", "Tambaram", "Porur", "Anna Nagar", "ECR", "Perungudi"],
         "Coimbatore": ["Saravanampatti", "Peelamedu", "RS Puram"], "Bengaluru": ["Whitefield", "Electronic City"]}
SOURCES = [("Facebook Ads", 26), ("99acres", 18), ("MagicBricks", 14), ("Website", 12), ("Google Ads", 12),
           ("Walk-in", 6), ("Referral", 8), ("Housing.com", 4)]
REQS = ["2 BHK apartment, ready to move", "3 BHK villa with car parking", "Plot 1200 sq.ft for own house",
        "2 BHK for investment, rental income", "3 BHK near IT corridor", "Independent house, gated community",
        "1 BHK for parents, near hospital", "Commercial shop space", "Farm land 1 acre", "Duplex villa, east facing"]
BUDGETS = ["40-50 L", "50-65 L", "65-80 L", "80 L - 1 Cr", "1-1.5 Cr", "1.5-2 Cr", "25-40 L"]
LOST_REASONS = [("Price too high", 9), ("Chose competitor", 6), ("Loan not approved", 4), ("Location not suitable", 4),
                ("No requirement now", 3), ("Not reachable", 5), ("Postponed purchase", 3)]
CALL_NOTES = {
    CallOutcome.connected: ["Discussed requirement, wants brochure on WhatsApp", "Asked for price breakup and EMI options",
                            "Interested, wants site visit this weekend", "Comparing with 2 other projects, follow up",
                            "Spouse needs to see the property first", "Asked about loan tie-ups with SBI/HDFC",
                            "Shared floor plan, liked east-facing unit", "Negotiating on car parking cost"],
    CallOutcome.no_answer: ["No answer", "Ringing, no response"],
    CallOutcome.busy: ["Line busy", "Cut the call"],
    CallOutcome.callback: ["Asked to call back in the evening", "In a meeting, call tomorrow morning"],
}
STAGE_FLOW = [Stage.new, Stage.contacted, Stage.interested, Stage.demo, Stage.negotiation]
STAGE_LABEL = {"new": "New", "contacted": "Contacted", "interested": "Interested", "demo": "Site visit / Demo",
               "negotiation": "Negotiation", "won": "Won", "lost": "Lost"}


def wchoice(pairs):
    return random.choices([p[0] for p in pairs], weights=[p[1] for p in pairs])[0]


IST = ZoneInfo("Asia/Kolkata")


def biz_time(dt: datetime, now: datetime | None = None) -> datetime:
    """Snap a timestamp into IST working hours (10:00-19:00), never past `now` when given."""
    local = dt.astimezone(IST)
    if not 10 <= local.hour < 19:
        local = local.replace(hour=random.randint(10, 18), minute=random.choice([0, 15, 30, 45]))
    out = local.astimezone(UTC)
    if now and out > now:
        out = now - timedelta(minutes=random.randint(5, 90))
    return out


def seed(reset: bool = False) -> None:
    if reset:
        Base.metadata.drop_all(engine)
    Base.metadata.create_all(engine)
    db = SessionLocal()
    if db.query(Organization).first():
        print("Demo data already exists. Use --reset to recreate.")
        return

    random.seed(42)
    now = utcnow()
    org = Organization(name="Qorvex Solution", industry="Real Estate", timezone="Asia/Kolkata")
    db.add(org)
    db.flush()

    pw = hash_password(PASSWORD)
    admin = User(org_id=org.id, name="Vignesh P", email="admin@qorvex.demo", role=Role.admin, password_hash=pw)
    manager = User(org_id=org.id, name="Sathya Narayanan", email="manager@qorvex.demo", role=Role.manager, password_hash=pw)
    reps = [
        User(org_id=org.id, name="Priya Raman", email="priya@qorvex.demo", role=Role.rep, password_hash=pw),
        User(org_id=org.id, name="Karthik S", email="karthik@qorvex.demo", role=Role.rep, password_hash=pw),
        User(org_id=org.id, name="Divya M", email="divya@qorvex.demo", role=Role.rep, password_hash=pw),
        User(org_id=org.id, name="Arun Kumar", email="arun@qorvex.demo", role=Role.rep, password_hash=pw),
    ]
    db.add_all([admin, manager, *reps])
    db.flush()
    rep_skill = {reps[0].id: 1.25, reps[1].id: 1.0, reps[2].id: 0.9, reps[3].id: 0.7}

    used_phones: set[str] = set()

    def phone() -> str:
        while True:
            p = "+91" + random.choice("6789") + "".join(random.choices("0123456789", k=9))
            if p not in used_phones:
                used_phones.add(p)
                return p

    def add_call(lead: Lead, rep: User, when, outcome: CallOutcome | None = None):
        outcome = outcome or random.choices(
            [CallOutcome.connected, CallOutcome.no_answer, CallOutcome.busy, CallOutcome.callback], weights=[55, 25, 10, 10]
        )[0]
        dur = random.randint(90, 720) if outcome == CallOutcome.connected else random.randint(0, 25)
        when = biz_time(when, now)
        db.add(Activity(org_id=org.id, lead_id=lead.id, user_id=rep.id, type=ActivityType.call, outcome=outcome,
                        duration_sec=dur, content=random.choice(CALL_NOTES[outcome]), created_at=when))
        lead.last_contacted_at = max(lead.last_contacted_at or when, when)

    def add_stage(lead: Lead, rep: User, old: Stage, new: Stage, when):
        text = f"Stage: {STAGE_LABEL[old]} → {STAGE_LABEL[new]}"
        if new == Stage.lost:
            text += f" (reason: {lead.lost_reason})"
        when = biz_time(when, now)
        db.add(Activity(org_id=org.id, lead_id=lead.id, user_id=rep.id, type=ActivityType.stage_change, content=text, created_at=when))

    n_leads = 180
    for i in range(n_leads):
        rep = random.choice(reps)
        first, last = random.choice(FIRST), random.choice(LAST)
        city = random.choice(CITIES)
        age_days = random.random() ** 1.6 * 50  # skew toward recent
        created = now - timedelta(days=age_days, minutes=random.randint(0, 600))
        value = random.choice([42, 48, 55, 62, 68, 75, 85, 95, 110, 125, 150, 180]) * 100_000
        lead = Lead(
            org_id=org.id, owner_id=rep.id, name=f"{first} {last}", phone=phone(),
            email=f"{first.lower()}.{last.lower()}{random.randint(1, 99)}@gmail.com" if random.random() < 0.6 else None,
            city=city, source=wchoice(SOURCES), requirement=random.choice(REQS), budget=random.choice(BUDGETS),
            deal_value=value, created_at=created, updated_at=created, stage=Stage.new, tags=[],
        )
        if city in AREAS:
            lead.requirement += f" — prefers {random.choice(AREAS[city])}"
        db.add(lead)
        db.flush()
        db.add(Activity(org_id=org.id, lead_id=lead.id, user_id=None, type=ActivityType.system,
                        content=f"Lead captured from {lead.source}", created_at=created))

        # Decide how far this lead progressed. Fresh leads haven't had time to move.
        skill = rep_skill[rep.id]
        if age_days < 1.5 and random.random() < 0.6:
            target = Stage.new
        else:
            r = random.random() / skill
            target = (Stage.won if r < 0.10 else Stage.negotiation if r < 0.18 else Stage.demo if r < 0.28
                      else Stage.interested if r < 0.45 else Stage.contacted if r < 0.62 else Stage.lost if r < 0.85 else Stage.new)
        if target == Stage.new and age_days > 3 and random.random() < 0.5:
            target = Stage.contacted
        # Deals need time to mature: young leads can't already be in late stages.
        if age_days < 3 and target in (Stage.demo, Stage.negotiation, Stage.won):
            target = Stage.interested
        elif age_days < 8 and target in (Stage.negotiation, Stage.won):
            target = Stage.demo

        t = created + timedelta(minutes=random.randint(10, 240))
        current = Stage.new
        path = STAGE_FLOW[1:STAGE_FLOW.index(target) + 1] if target in STAGE_FLOW else []
        if target in (Stage.won, Stage.lost):
            depth = len(STAGE_FLOW) - 1 if target == Stage.won else random.randint(1, 3)
            path = STAGE_FLOW[1:depth + 1] + [target]
        span = max((now - t).total_seconds(), 3600)
        for step_i, st in enumerate(path):
            for _ in range(random.randint(1, 3) if st not in (Stage.won, Stage.lost) else 1):
                if t >= now:
                    break
                add_call(lead, rep, t, CallOutcome.connected if st != Stage.lost else None)
                t += timedelta(seconds=span / (len(path) * 2.5 + 1) * random.uniform(0.6, 1.2))
            when = min(t, now - timedelta(minutes=random.randint(5, 120)))
            if st == Stage.lost:
                lead.lost_reason = wchoice(LOST_REASONS)
            # Make a good share of wins land in the current month for a lively dashboard.
            if st == Stage.won and now.day > 1 and random.random() < 0.6:
                when = max(when, now - timedelta(days=random.uniform(0.2, min(now.day - 1, 20))))
            add_stage(lead, rep, current, st, when)
            current = st
        lead.stage = current

        if current in (Stage.contacted, Stage.interested, Stage.demo, Stage.negotiation):
            roll = random.random()
            if roll < 0.25:
                fu = biz_time(now - timedelta(hours=random.randint(2, 72)), now)  # overdue
            elif roll < 0.55:
                fu = now + timedelta(hours=random.uniform(0.5, 3))  # later today
            else:
                fu = biz_time(now + timedelta(days=random.randint(1, 7)))
            lead.next_followup_at = fu
            db.add(Task(org_id=org.id, lead_id=lead.id, assignee_id=rep.id, title=f"Follow-up call: {lead.name}", due_at=fu,
                        created_at=lead.last_contacted_at or created))
            if current in (Stage.interested, Stage.demo) and random.random() < 0.15:
                lead.last_contacted_at = now - timedelta(days=random.randint(6, 12))  # going cold
        if current in (Stage.demo, Stage.negotiation) and random.random() < 0.5:
            lead.tags = ["hot"]
        if "hot" in lead.tags:
            lead.temperature = "hot"
        elif current in (Stage.interested, Stage.demo, Stage.negotiation):
            lead.temperature = "warm"
        elif current == Stage.contacted:
            lead.temperature = "cold"
        lead.updated_at = lead.last_contacted_at or created
        lead.score = compute_score(lead, now)

    # Steady daily calling over the last 2 weeks (today partially done) so trends look real.
    db.flush()
    open_leads = db.query(Lead).filter(Lead.stage.in_([Stage.contacted, Stage.interested, Stage.demo, Stage.negotiation])).all()
    for rep in reps:
        mine = [l for l in open_leads if l.owner_id == rep.id]
        if not mine:
            continue
        for day in range(14):
            day_end = now - timedelta(days=day)
            if (day_end + timedelta(hours=5.5)).weekday() == 6:  # Sunday off (IST)
                continue
            hours = 6 if day == 0 else 9
            for _ in range(int(random.randint(7, 14) * rep_skill[rep.id] * (0.6 if day == 0 else 1))):
                lead = random.choice(mine)
                when = day_end - timedelta(minutes=random.randint(5, hours * 60))
                if when > lead.created_at:
                    add_call(lead, rep, when)

    # A few manual tasks
    for rep in reps:
        db.add(Task(org_id=org.id, assignee_id=rep.id, title="Send weekly site-visit list to manager",
                    due_at=now + timedelta(hours=random.randint(1, 6))))
    seed_hr(db, org, admin, manager, reps, now)
    db.commit()
    print(f"Seeded org '{org.name}' with {n_leads} leads, {len(reps)} reps.")
    print(f"Logins (password {PASSWORD}): admin@qorvex.demo, manager@qorvex.demo, priya@qorvex.demo")


def seed_hr(db, org, admin, manager, reps, now) -> None:
    """Departments, HR profiles, ~3 weeks of attendance and a few leave requests.

    Uses its own random generator so the CRM demo data above stays identical.
    """
    from datetime import date, time

    rnd = random.Random(7)
    ist = ZoneInfo("Asia/Kolkata")
    today = now.astimezone(ist).date()
    office = {"lat": 12.9010, "lng": 80.2279, "radius_m": 300, "label": "Qorvex Solution, OMR"}
    org.hr_settings = {
        "work_start": "09:30", "work_end": "18:30", "grace_min": 15, "half_day_hours": 4.5, "weekly_off": [6],
        "holidays": [{"date": f"{today.year}-01-15", "name": "Pongal"}, {"date": f"{today.year}-08-15", "name": "Independence Day"},
                     {"date": f"{today.year}-10-20", "name": "Deepavali"}, {"date": f"{today.year}-12-25", "name": "Christmas"}],
        "leave_quota": {"casual": 12, "sick": 12, "earned": 15}, "require_location": True, "office": office,
    }
    mgmt = Department(org_id=org.id, name="Management", head_id=admin.id)
    sales = Department(org_id=org.id, name="Sales", head_id=manager.id)
    tele = Department(org_id=org.id, name="Telecalling", head_id=reps[0].id)
    db.add_all([mgmt, sales, tele])
    db.flush()
    profiles = [
        (admin, mgmt, "Founder & Director", None, date(2019, 4, 1)),
        (manager, sales, "Sales Manager", admin, date(2021, 6, 14)),
        (reps[0], tele, "Senior Telecaller", manager, date(2022, 2, 7)),
        (reps[1], sales, "Sales Executive", manager, date(2023, 1, 9)),
        (reps[2], tele, "Telecaller", reps[0], date(2024, 3, 18)),
        (reps[3], sales, "Field Sales Executive", manager, date(2024, 11, 4)),
    ]
    for i, (u, dep, title, boss, joined) in enumerate(profiles, 1):
        u.department_id, u.designation, u.reports_to_id, u.joining_date = dep.id, title, boss.id if boss else None, joined
        u.employee_code = f"SR{i:03d}"

    def at(d: date, h: int, m: int) -> datetime:
        return datetime.combine(d, time(h, m), ist).astimezone(UTC)

    def spot(field: bool = False) -> tuple[float, float, float]:
        far = 0.04 if field else 0.0009  # a few km away for field visits, else inside the office
        return office["lat"] + rnd.uniform(-far, far), office["lng"] + rnd.uniform(-far, far), rnd.choice([12.0, 18.0, 25.0, 40.0])

    # Leave: Karthik had 2 days off last week, Arun has approved leave next week, Divya's sick leave is waiting.
    last_week = today - timedelta(days=today.weekday() + 5)  # Wednesday of last week
    leaves = [
        LeaveRequest(org_id=org.id, user_id=reps[1].id, leave_type="casual", start_date=last_week, end_date=last_week + timedelta(days=1), days=2,
                     reason="Family function in Madurai", status=LeaveStatus.approved, decided_by_id=manager.id, decided_at=now - timedelta(days=10),
                     created_at=now - timedelta(days=12)),
        LeaveRequest(org_id=org.id, user_id=reps[3].id, leave_type="earned", start_date=today + timedelta(days=7), end_date=today + timedelta(days=9),
                     days=3, reason="Trip to Ooty", status=LeaveStatus.approved, decided_by_id=manager.id, decided_at=now - timedelta(days=1),
                     created_at=now - timedelta(days=3)),
        LeaveRequest(org_id=org.id, user_id=reps[2].id, leave_type="sick", start_date=today + timedelta(days=1), end_date=today + timedelta(days=1),
                     days=1, reason="Dentist appointment", status=LeaveStatus.pending, created_at=now - timedelta(hours=5)),
        LeaveRequest(org_id=org.id, user_id=reps[0].id, leave_type="casual", start_date=today - timedelta(days=20), end_date=today - timedelta(days=20),
                     days=1, reason="Personal work", status=LeaveStatus.rejected, decided_by_id=manager.id, decided_at=now - timedelta(days=22),
                     decision_note="Month-end closing week, please pick another day", created_at=now - timedelta(days=24)),
    ]
    for lv in leaves:  # keep `days` consistent with the weekly-off rule
        lv.days = 0.5 if lv.half_day else float(sum(1 for i in range((lv.end_date - lv.start_date).days + 1) if (lv.start_date + timedelta(days=i)).weekday() != 6))
    db.add_all(leaves)

    staff = [manager, *reps]
    for back in range(21, -1, -1):
        d = today - timedelta(days=back)
        if d.weekday() == 6:
            continue
        for u in staff:
            if any(lv.user_id == u.id and lv.status == LeaveStatus.approved and lv.start_date <= d <= lv.end_date for lv in leaves):
                continue
            if back == 0 and u is reps[0]:
                continue  # leave Priya free to try check-in in the demo
            if back > 0 and rnd.random() < 0.05:
                continue  # an occasional absence
            late = rnd.random() < (0.3 if u is reps[3] else 0.12)
            cin = at(d, 9, 0) + timedelta(minutes=rnd.randint(50, 85) if late else rnd.randint(5, 40))
            lat, lng, acc = spot()
            a = Attendance(org_id=org.id, user_id=u.id, day=d, check_in_at=cin, in_lat=lat, in_lng=lng, in_accuracy=acc)
            # a lunch break most days, shown on the status timeline
            brk = at(d, 13, 0) + timedelta(minutes=rnd.randint(0, 40))
            brk_len = rnd.randint(25, 55)
            if back > 0:
                short = rnd.random() < 0.04
                a.check_out_at = cin + timedelta(hours=rnd.uniform(3, 4)) if short else at(d, 18, 0) + timedelta(minutes=rnd.randint(15, 75))
                a.out_lat, a.out_lng, a.out_accuracy = spot(field=u is reps[3])
                hours = (a.check_out_at - a.check_in_at).total_seconds() / 3600
                a.status = "half_day" if hours < 4.5 else "present"
                if a.check_out_at > brk + timedelta(minutes=brk_len):
                    db.add_all([
                        UserStatusLog(org_id=org.id, user_id=u.id, day=d, status="online", started_at=cin, ended_at=brk),
                        UserStatusLog(org_id=org.id, user_id=u.id, day=d, status="break", started_at=brk, ended_at=brk + timedelta(minutes=brk_len)),
                        UserStatusLog(org_id=org.id, user_id=u.id, day=d, status="online", started_at=brk + timedelta(minutes=brk_len), ended_at=a.check_out_at),
                    ])
                    a.break_min = brk_len
                else:
                    db.add(UserStatusLog(org_id=org.id, user_id=u.id, day=d, status="online", started_at=cin, ended_at=a.check_out_at))
            elif cin <= now:
                db.add(UserStatusLog(org_id=org.id, user_id=u.id, day=d, status="online", started_at=cin))
                u.presence, u.last_heartbeat_at = "online", now
            else:
                continue  # too early in the day for this person to have checked in
            db.add(a)


def seed_super_admin() -> None:
    """Local dev only (CLI): an admin login in the demo org. Kept out of seed() so tests see the plain demo team."""
    with SessionLocal() as db:
        if db.query(User).filter(User.email == SUPER_EMAIL).first():
            return
        org = db.query(Organization).filter(Organization.name == "Qorvex Solution").first()
        if not org:
            return
        db.add(User(org_id=org.id, name="Super Admin", email=SUPER_EMAIL, role=Role.admin, password_hash=hash_password(SUPER_PASSWORD)))
        db.commit()
        print(f"Super admin: {SUPER_EMAIL} / {SUPER_PASSWORD}")


if __name__ == "__main__":
    seed(reset="--reset" in sys.argv)
    seed_super_admin()
