"""HR rules shared by the attendance, leave and monitoring APIs.

A company's rules live on Organization.hr_settings (JSON). Missing keys fall back to DEFAULTS, so
older rows and partial updates keep working. Only admins can change them.
"""

from __future__ import annotations

import math
from datetime import date, datetime, time, timedelta

LEAVE_TYPES = {
    "casual": "Casual leave",
    "sick": "Sick leave",
    "earned": "Earned leave",
    "comp_off": "Comp off",  # balance = comp-off days earned by working on offs/holidays
    "unpaid": "Unpaid leave",  # no quota
    "wfh": "Work from home",  # not leave: the day counts as worked
    "permission": "Permission",  # a few hours on one day; lets you check in late
}
QUOTA_TYPES = ("casual", "sick", "earned")
NO_BALANCE_TYPES = ("unpaid", "wfh", "permission")

DEFAULTS: dict = {
    "work_start": "09:30",
    "work_end": "18:30",
    "grace_min": 15,  # check-in after work_start + grace = late
    "half_day_hours": 4.5,  # checked out with fewer hours = half day
    "required_hours": 8,  # fewer hours (but not a half day) = short day
    "weekly_off": [6],  # Python weekday numbers (Mon=0 ... Sun=6)
    # [{"id", "date": "YYYY-MM-DD", "name", "scope": org|department|users, "department_ids": [], "user_ids": []}]
    "holidays": [],
    # Check-in window: opens before work_start, closes after it. A late check-in needs an approved permission.
    "checkin_window": True,
    "checkin_open_before_min": 120,
    "checkin_close_after_min": 80,
    "offday_close_after_min": 150,  # Sundays/holidays get a longer window
    "max_break_min": 60,
    # Late check-in (after work_start + grace) needs a reason and the TL's / an admin's approval before it counts.
    "late_checkin_approval": True,
    # Forgotten check-outs: closed at the last heartbeat once work_end + buffer passes, and always by hard_checkout.
    "auto_checkout": True,
    "auto_checkout_buffer_min": 30,
    "hard_checkout": "23:30",
    "comp_off_enabled": True,
    "leave_balance_enabled": True,  # off = no quota checks at all
    "leave_quota": {"casual": 12, "sick": 12, "earned": 15},  # days per calendar year
    "require_location": True,
    "office": None,  # {"lat": .., "lng": .., "radius_m": 200, "label": "Head office"}
    "monitoring": {
        "enabled": False,
        "roles": {"rep": True, "manager": False, "admin": False},  # who is monitored by default
        "camera": True,
        "screen": True,
        "screen_alert_sec": 20,  # chime again every N seconds while a stream is off
        "idle_notice_min": 5,  # no face / no input this long = away
        "idle_grace_min": 15,  # daily away minutes that don't count as idle
        "min_monitored_pct": 90,  # compliant at or above this
        "grace_sec": 120,  # time to start streams after check-in / coming back online
        "unmonitored_counts_as_idle": False,
    },
}


def settings_for(org) -> dict:
    raw = org.hr_settings or {}
    s = {**DEFAULTS, **raw}
    s["leave_quota"] = {**DEFAULTS["leave_quota"], **(raw.get("leave_quota") or {})}
    mon = {**DEFAULTS["monitoring"], **(raw.get("monitoring") or {})}
    mon["roles"] = {**DEFAULTS["monitoring"]["roles"], **((raw.get("monitoring") or {}).get("roles") or {})}
    s["monitoring"] = mon
    s["holidays"] = [normalize_holiday(h, i) for i, h in enumerate(s.get("holidays") or []) if isinstance(h, dict)]
    return s


def normalize_holiday(h: dict, i: int = 0) -> dict:
    return {
        "id": str(h.get("id") or f"h{i}-{h.get('date', '')}"),
        "date": h.get("date"),
        "name": h.get("name") or "Holiday",
        "scope": h.get("scope") or "org",
        "department_ids": list(h.get("department_ids") or []),
        "user_ids": list(h.get("user_ids") or []),
    }


def parse_hhmm(v: str) -> time:
    h, m = v.split(":")
    return time(int(h), int(m))


def holiday_applies(h: dict, user=None) -> bool:
    scope = h.get("scope") or "org"
    if scope == "org":
        return True
    if user is None:
        return False
    if scope == "department":
        return user.department_id is not None and user.department_id in (h.get("department_ids") or [])
    return user.id in (h.get("user_ids") or [])


def holiday_map(s: dict, user=None) -> dict[date, str]:
    """Holidays that apply to `user` (company-wide ones only when no user is given)."""
    out = {}
    for h in s.get("holidays") or []:
        if not holiday_applies(h, user):
            continue
        try:
            out[date.fromisoformat(h["date"])] = h.get("name") or "Holiday"
        except (KeyError, ValueError, TypeError):
            continue
    return out


def is_working_day(d: date, s: dict, holidays: dict[date, str] | None = None) -> bool:
    holidays = holiday_map(s) if holidays is None else holidays
    return d.weekday() not in (s.get("weekly_off") or []) and d not in holidays


def leave_days(start: date, end: date, half_day: bool, s: dict, user=None) -> float:
    """Working days in [start, end]; weekly offs and holidays don't count."""
    hol = holiday_map(s, user)
    n = sum(1 for i in range((end - start).days + 1) if is_working_day(start + timedelta(days=i), s, hol))
    if half_day and n:
        return 0.5
    return float(n)


def local_at(d: date, hhmm: str, tz) -> datetime:
    return datetime.combine(d, parse_hhmm(hhmm), tz)


def is_late(check_in_local: datetime, s: dict) -> bool:
    start = local_at(check_in_local.date(), s["work_start"], check_in_local.tzinfo)
    return check_in_local > start + timedelta(minutes=int(s.get("grace_min") or 0))


def checkin_window(d: date, s: dict, working: bool, tz) -> tuple[datetime, datetime]:
    start = local_at(d, s["work_start"], tz)
    close = int(s["checkin_close_after_min"] if working else s["offday_close_after_min"])
    return start - timedelta(minutes=int(s["checkin_open_before_min"])), start + timedelta(minutes=close)


def hours_between(a: datetime, b: datetime | None) -> float:
    return round(max(0.0, ((b - a).total_seconds() if b else 0) / 3600), 2)


def worked_status(hours: float, s: dict) -> str:
    return "half_day" if hours < float(s["half_day_hours"]) else "present"


def comp_off_for(hours: float, s: dict) -> float:
    """Comp-off earned for working this many hours on an off day."""
    if not s.get("comp_off_enabled"):
        return 0.0
    if hours >= float(s["required_hours"]):
        return 1.0
    if hours >= float(s["half_day_hours"]):
        return 0.5
    return 0.0


def distance_m(lat1: float, lng1: float, lat2: float, lng2: float) -> float:
    """Great-circle distance in metres (haversine)."""
    r = 6_371_000
    p1, p2 = math.radians(lat1), math.radians(lat2)
    dp, dl = math.radians(lat2 - lat1), math.radians(lng2 - lng1)
    a = math.sin(dp / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2) ** 2
    return round(2 * r * math.asin(math.sqrt(a)))


def office_distance(lat: float | None, lng: float | None, s: dict) -> tuple[float | None, bool | None]:
    """(metres from office, inside the office radius) or (None, None) if unknown."""
    o = s.get("office")
    if lat is None or lng is None or not o or o.get("lat") is None:
        return None, None
    d = distance_m(lat, lng, float(o["lat"]), float(o["lng"]))
    return d, d <= float(o.get("radius_m") or 200)


def merge_minutes(windows: list[tuple[datetime, datetime]]) -> float:
    """Total minutes covered by possibly-overlapping windows."""
    total, cur_s, cur_e = 0.0, None, None
    for a, b in sorted(w for w in windows if w[1] > w[0]):
        if cur_e is None or a > cur_e:
            if cur_e is not None:
                total += (cur_e - cur_s).total_seconds()
            cur_s, cur_e = a, b
        else:
            cur_e = max(cur_e, b)
    if cur_e is not None:
        total += (cur_e - cur_s).total_seconds()
    return total / 60


def compliance(monitored_sec: int, unmonitored_sec: int, s: dict) -> tuple[float | None, str | None]:
    total = monitored_sec + unmonitored_sec
    if total <= 0:
        return None, None
    pct = round(100 * monitored_sec / total, 1)
    if pct >= float(s["monitoring"]["min_monitored_pct"]):
        return pct, "compliant"
    return pct, "partial" if monitored_sec > 0 else "unverified"
