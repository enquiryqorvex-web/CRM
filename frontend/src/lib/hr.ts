/** HRMS: types, data hooks and small helpers (attendance, leave, departments, employees, monitoring). */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, type Role } from "./api";

export type LeaveType = "casual" | "sick" | "earned" | "comp_off" | "unpaid" | "wfh" | "permission";
export type LeaveStatus = "pending" | "approved" | "rejected" | "cancelled";
export type DayStatus = "present" | "late" | "pending" | "half_day" | "wfh" | "leave" | "absent" | "not_in" | "holiday" | "weekly_off" | "none";
export type Presence = "online" | "break" | "offline";

export interface Holiday {
  id: string;
  date: string;
  name: string;
  scope: "org" | "department" | "users";
  department_ids: number[];
  user_ids: number[];
}

export interface MonitoringSettings {
  enabled: boolean;
  roles: { rep: boolean; manager: boolean; admin: boolean };
  camera: boolean;
  screen: boolean;
  screen_alert_sec: number;
  idle_notice_min: number;
  idle_grace_min: number;
  min_monitored_pct: number;
  grace_sec: number;
  unmonitored_counts_as_idle: boolean;
}

export interface HRSettings {
  work_start: string;
  work_end: string;
  grace_min: number;
  half_day_hours: number;
  required_hours: number;
  weekly_off: number[]; // 0 = Mon ... 6 = Sun
  holidays: Holiday[];
  checkin_window: boolean;
  checkin_open_before_min: number;
  checkin_close_after_min: number;
  offday_close_after_min: number;
  max_break_min: number;
  late_checkin_approval: boolean;
  auto_checkout: boolean;
  auto_checkout_buffer_min: number;
  hard_checkout: string;
  comp_off_enabled: boolean;
  leave_balance_enabled: boolean;
  leave_quota: Record<"casual" | "sick" | "earned", number>;
  require_location: boolean;
  office: { lat: number; lng: number; radius_m: number; label: string | null } | null;
  monitoring: MonitoringSettings;
  leave_types: Record<LeaveType, string>;
  timezone: string;
  today: string;
  livekit_configured: boolean;
  can_edit: boolean;
}

export interface GeoPoint {
  lat: number;
  lng: number;
  accuracy: number | null;
  distance_m: number | null;
  in_office: boolean | null;
}

export interface AttendanceRecord {
  id: number;
  user_id: number;
  day: string;
  check_in_at: string;
  check_out_at: string | null;
  hours: number;
  status: "present" | "half_day" | "wfh" | "absent" | "leave";
  late: boolean;
  half_day: boolean;
  short_day: boolean;
  auto_checkout: boolean;
  edited: boolean;
  break_min: number;
  idle_min: number;
  monitored_sec: number;
  unmonitored_sec: number;
  compliance_pct: number | null;
  compliance: "compliant" | "partial" | "unverified" | null;
  comp_off_earned: number;
  in_location: GeoPoint | null;
  out_location: GeoPoint | null;
  note: string | null;
  late_min: number;
  late_reason: string | null;
  approval_status: "pending" | "approved" | "rejected" | null;
  approval_at: string | null;
  approval_note: string | null;
  approval_by_id: number | null;
}

export interface TimelineEntry {
  id: number;
  status: Presence | "idle" | "screen_off";
  started_at: string;
  ended_at: string | null;
  minutes: number;
  note: string | null;
}

export interface MyDay {
  today: string;
  now: string;
  working_day: boolean;
  holiday: string | null;
  on_leave: boolean;
  wfh: boolean;
  permission: { from_time: string; to_time: string } | null;
  work_start: string;
  work_end: string;
  required_hours: number;
  require_location: boolean;
  window: { enabled: boolean; opens_at: string; closes_at: string };
  can_check_in: boolean;
  check_in_block: string | null;
  needs_late_reason: boolean;
  late_by_min: number;
  approver: string;
  approval_pending: boolean;
  approval_by: string | null;
  past_work_end: boolean;
  presence: Presence;
  break_used_min: number;
  max_break_min: number;
  record: AttendanceRecord | null;
  timeline: TimelineEntry[];
  previous: AttendanceRecord | null;
}

export interface BoardRow {
  user_id: number;
  name: string;
  department: string | null;
  designation: string | null;
  status: DayStatus;
  presence: Presence | null;
  leave_type: LeaveType | null;
  record: AttendanceRecord | null;
}
export interface Board {
  day: string;
  working_day: boolean;
  holiday: string | null;
  counts: Partial<Record<DayStatus, number>>;
  rows: BoardRow[];
}

export interface ReportDay {
  date: string;
  status: DayStatus;
  check_in_at: string | null;
  check_out_at: string | null;
  hours: number;
  in_office: boolean | null;
  record: AttendanceRecord | null;
  leave_type: LeaveType | null;
  permission: string | null;
  holiday: string | null;
}
export interface ReportSummary {
  present: number;
  late: number;
  wfh: number;
  half_day: number;
  leave: number;
  holiday: number;
  absent: number;
  short_days: number;
  hours: number;
  break_min: number;
  idle_min: number;
  monitored_sec: number;
  unmonitored_sec: number;
  comp_off: number;
  auto_checkouts: number;
  working_days: number;
  attended: number;
  compliance_pct: number | null;
  compliance: string | null;
}
export interface ReportEmployee {
  user_id: number;
  name: string;
  department: string | null;
  designation: string | null;
  summary: ReportSummary;
  days: ReportDay[];
}
export interface AttendanceReport {
  start: string;
  end: string;
  employees: ReportEmployee[];
}

export interface Approval {
  approver_id: number;
  name: string | null;
  status: "pending" | "approved" | "rejected";
  comment: string | null;
  decided_at: string | null;
}
export interface Leave {
  id: number;
  user_id: number;
  user_name: string | null;
  leave_type: LeaveType;
  start_date: string;
  end_date: string;
  half_day: boolean;
  from_time: string | null;
  to_time: string | null;
  days: number;
  reason: string | null;
  status: LeaveStatus;
  decided_by: string | null;
  decided_at: string | null;
  decision_note: string | null;
  created_at: string;
  approvals: Approval[];
  can_decide: boolean;
  can_edit: boolean;
}
export type BalanceRow = { label: string; quota: number | null; used: number; pending: number; available: number | null };
export type LeaveBalance = Record<LeaveType, BalanceRow> & { _meta: { balance_enabled: boolean; comp_off_enabled: boolean; comp_off_earned: number } };
export interface HRSummary {
  pending_approvals: number;
  pending_late_checkins: number;
  on_leave_today: { user_id: number; name: string; leave_type: LeaveType; half_day: boolean; end_date: string }[];
  upcoming_leave: Leave[];
}
export interface Approver {
  id: number;
  name: string;
  role: Role;
  designation: string | null;
  reports_to: boolean;
}

export interface Department {
  id: number;
  name: string;
  head_id: number | null;
  head_name: string | null;
  member_count: number;
  total_count: number;
  created_at: string;
}
export interface Employee {
  id: number;
  name: string;
  email: string;
  phone: string | null;
  role: Role;
  is_active: boolean;
  department_id: number | null;
  department: string | null;
  designation: string | null;
  employee_code: string | null;
  joining_date: string | null;
  created_at: string;
  reports_to_id: number | null;
  reports_to: string | null;
  today: "in" | "out" | "leave" | null;
  today_check_in: string | null;
  presence: Presence;
  monitoring_mode: "monitored" | "exempt" | null;
}
export interface DepartmentDetail extends Department {
  members: Employee[];
}

export interface MemberReport {
  employee: Employee | null;
  start: string;
  end: string;
  kpis: {
    leads_owned: number;
    open_leads: number;
    new_leads: number;
    won: number;
    won_value: number;
    calls: number;
    connected: number;
    connect_rate: number;
    talk_min: number;
    days_present: number;
    work_hours: number;
    idle_min: number;
  };
  pipeline: Record<string, number>;
  temperature: Record<"hot" | "warm" | "cold" | "none", number>;
  score_bands: Record<"high" | "medium" | "low", number>;
  call_outcomes: Record<string, number>;
  calls_per_day: { date: string; calls: number; connected: number; talk_min: number }[];
  work_hours: { date: string; hours: number; break_min: number; idle_min: number; status: string }[];
  leave_taken: Partial<Record<LeaveType, number>>;
  leaves: Leave[];
}

// ---- monitoring
export interface Policy {
  monitored: boolean;
  camera: boolean;
  screen: boolean;
  source: "off" | "exemption" | "admin" | "override" | "role";
  exemptions?: { id: number; scope: string; reason: string; expires_at: string | null }[];
}
export interface MonitorConfig {
  livekit_configured: boolean;
  livekit_url: string | null;
  enabled: boolean;
  policy: Policy;
  checked_in: boolean;
  presence: Presence;
  should_stream: boolean;
  screen_alert_sec: number;
  idle_notice_min: number;
  grace_sec: number;
}
export type LiveStatus = "live" | "awaiting" | "exempt" | "away" | "break" | "offline" | "checked_out" | "absent" | "leave" | "off";
export interface LiveRow {
  user_id: number;
  identity: string;
  name: string;
  role: Role;
  department: string | null;
  designation: string | null;
  status: LiveStatus;
  presence: Presence;
  policy: Policy;
  check_in_at: string | null;
  check_out_at: string | null;
  last_heartbeat_at: string | null;
  heartbeat_stale: boolean;
  last_sample: { verdict: string; at: string; camera: boolean; screen: boolean } | null;
  monitored_sec: number;
  unmonitored_sec: number;
  idle_min: number;
  compliance_pct: number | null;
  compliance: string | null;
  leave_type: LeaveType | null;
}
export interface LiveRoster {
  day: string;
  holiday: string | null;
  working_day: boolean;
  enabled: boolean;
  livekit_configured: boolean;
  kpis: { total: number; present: number; logged_in: number; absent: number; on_leave: number; break_offline: number; not_monitored: number; live: number };
  rows: LiveRow[];
}
export interface Exemption {
  id: number;
  user_id: number;
  user_name: string | null;
  scope: "all" | "camera" | "screen";
  reason: string;
  expires_at: string | null;
  created_by: string | null;
  created_at: string;
  revoked_at: string | null;
  revoked_by: string | null;
  active: boolean;
}
export interface MonitoringRecord {
  policy: Policy;
  min_monitored_pct: number;
  days: { day: string; check_in_at: string; check_out_at: string | null; monitored_sec: number; unmonitored_sec: number; idle_min: number; break_min: number; compliance_pct: number | null; compliance: string | null }[];
  total: { monitored_sec: number; unmonitored_sec: number; idle_min: number; compliance_pct: number | null; compliance: string | null };
}

// ---------------------------------------------------------------- hooks
const get = async <T,>(url: string, params?: object) => (await api.get<T>(url, { params })).data;

export const useHRSettings = () => useQuery({ queryKey: ["hr", "settings"], queryFn: () => get<HRSettings>("/api/hr/settings"), staleTime: 60_000 });
export const useMyDay = () => useQuery({ queryKey: ["hr", "me"], queryFn: () => get<MyDay>("/api/hr/attendance/me"), refetchInterval: 60_000 });
export const useBoard = (day: string, enabled = true) =>
  useQuery({ queryKey: ["hr", "board", day], queryFn: () => get<Board>("/api/hr/attendance/board", { day }), enabled });
export const useAttendanceReport = (start: string, end: string, userIds?: number[] | null, enabled = true) =>
  useQuery({
    queryKey: ["hr", "report", start, end, userIds?.join(",") ?? ""],
    queryFn: () => get<AttendanceReport>("/api/hr/attendance/report", { start, end, user_ids: userIds?.length ? userIds.join(",") : undefined }),
    enabled,
  });
export const useTimeline = (day: string | null, userId?: number) =>
  useQuery({
    queryKey: ["hr", "timeline", day, userId ?? "me"],
    queryFn: () => get<{ day: string; record: AttendanceRecord | null; timeline: TimelineEntry[] }>("/api/hr/attendance/timeline", { day, user_id: userId }),
    enabled: !!day,
  });
export type LeaveQuery = { scope?: "mine" | "team" | "approvals"; status?: LeaveStatus; leave_type?: LeaveType; user_id?: number; start?: string; end?: string };
export const useLeaves = (params: LeaveQuery) => useQuery({ queryKey: ["hr", "leaves", params], queryFn: () => get<Leave[]>("/api/hr/leaves", params) });
export const useLeaveBalance = (userId?: number) =>
  useQuery({ queryKey: ["hr", "balance", userId ?? "me"], queryFn: () => get<LeaveBalance>("/api/hr/leaves/balance", { user_id: userId }) });
export const useApprovers = () => useQuery({ queryKey: ["hr", "approvers"], queryFn: () => get<Approver[]>("/api/hr/leaves/approvers"), staleTime: 300_000 });
export interface LateRequest {
  id: number;
  user_id: number;
  name: string;
  designation: string | null;
  day: string;
  check_in_at: string;
  late_min: number;
  reason: string | null;
  status: "pending" | "approved" | "rejected";
  decided_by: string | null;
  decided_at: string | null;
  note: string | null;
  team_lead: string | null;
  can_decide: boolean;
}
export type LateQuery = { scope: "approvals" | "mine" | "all"; status_: "pending" | "decided" | "any" };
export const useLateRequests = (params: LateQuery, enabled = true) =>
  useQuery({ queryKey: ["hr", "late", params], queryFn: () => get<LateRequest[]>("/api/hr/attendance/late-requests", params), enabled, refetchInterval: 60_000 });
export const useHRSummary = () => useQuery({ queryKey: ["hr", "summary"], queryFn: () => get<HRSummary>("/api/hr/summary"), refetchInterval: 120_000 });
export const useDepartments = () => useQuery({ queryKey: ["hr", "departments"], queryFn: () => get<Department[]>("/api/hr/departments") });
export const useDepartment = (id: number) => useQuery({ queryKey: ["hr", "department", id], queryFn: () => get<DepartmentDetail>(`/api/hr/departments/${id}`) });
export const useEmployees = () => useQuery({ queryKey: ["hr", "employees"], queryFn: () => get<Employee[]>("/api/hr/employees") });
export const useHolidays = (year?: number) => useQuery({ queryKey: ["hr", "holidays", year ?? "all"], queryFn: () => get<Holiday[]>("/api/hr/holidays", { year }) });
export const useMemberReport = (id: number, start: string, end: string) =>
  useQuery({ queryKey: ["hr", "member", id, start, end], queryFn: () => get<MemberReport>(`/api/hr/employees/${id}/report`, { start, end }) });

export const useMonitorConfig = (enabled = true) =>
  useQuery({ queryKey: ["hr", "monitor-config"], queryFn: () => get<MonitorConfig>("/api/hr/monitoring/config"), enabled, refetchInterval: 60_000 });
export const useLiveRoster = (day: string) =>
  useQuery({ queryKey: ["hr", "live", day], queryFn: () => get<LiveRoster>("/api/hr/monitoring/live", { day }), refetchInterval: 30_000 });
export const useExemptions = (all = false) =>
  useQuery({ queryKey: ["hr", "exemptions", all], queryFn: () => get<Exemption[]>("/api/hr/monitoring/exemptions", { include_inactive: all }) });
export const useMonitoringAudit = () =>
  useQuery({ queryKey: ["hr", "audit"], queryFn: () => get<{ id: number; actor: string; user: string | null; action: string; detail: string | null; created_at: string }[]>("/api/hr/monitoring/audit") });
export const useMonitoringRecord = (start: string, end: string, userId?: number) =>
  useQuery({ queryKey: ["hr", "mon-record", start, end, userId ?? "me"], queryFn: () => get<MonitoringRecord>("/api/hr/monitoring/me", { start, end, user_id: userId }) });

/** Any HR write: refresh every HR query (they're small) plus the plain user list. */
export function useHRMutation<I, O = unknown>(fn: (input: I) => Promise<O>) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: fn,
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["hr"] });
      qc.invalidateQueries({ queryKey: ["users"] });
    },
  });
}

/** Download a server-generated file (needs the auth header, so no plain <a href>). */
export async function downloadFile(url: string, params: object, fallbackName: string) {
  const r = await api.get(url, { params, responseType: "blob" });
  const cd: string = r.headers["content-disposition"] ?? "";
  const name = /filename="([^"]+)"/.exec(cd)?.[1] ?? fallbackName;
  const a = document.createElement("a");
  a.href = URL.createObjectURL(r.data as Blob);
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

// ---------------------------------------------------------------- helpers
export const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

export const DAY_STATUS: Record<DayStatus, { label: string; dot: string; pill: string }> = {
  present: { label: "Present", dot: "bg-emerald-500", pill: "bg-emerald-50 text-emerald-700 ring-emerald-200" },
  late: { label: "Late", dot: "bg-amber-500", pill: "bg-amber-50 text-amber-700 ring-amber-200" },
  pending: { label: "Late · awaiting OK", dot: "bg-amber-300", pill: "bg-amber-50 text-amber-800 ring-amber-300" },
  half_day: { label: "Half day", dot: "bg-orange-400", pill: "bg-orange-50 text-orange-700 ring-orange-200" },
  wfh: { label: "WFH", dot: "bg-teal-500", pill: "bg-teal-50 text-teal-700 ring-teal-200" },
  leave: { label: "On leave", dot: "bg-sky-500", pill: "bg-sky-50 text-sky-700 ring-sky-200" },
  absent: { label: "Absent", dot: "bg-rose-500", pill: "bg-rose-50 text-rose-700 ring-rose-200" },
  not_in: { label: "Not in yet", dot: "bg-stone-300", pill: "bg-stone-50 text-stone-600 ring-stone-200" },
  holiday: { label: "Holiday", dot: "bg-violet-400", pill: "bg-violet-50 text-violet-700 ring-violet-200" },
  weekly_off: { label: "Weekly off", dot: "bg-stone-200", pill: "bg-stone-50 text-stone-500 ring-stone-200" },
  none: { label: "—", dot: "bg-transparent", pill: "bg-transparent text-stone-400 ring-transparent" },
};

export const PRESENCE: Record<TimelineEntry["status"], { label: string; dot: string; bar: string }> = {
  online: { label: "Working", dot: "bg-emerald-500", bar: "bg-emerald-400" },
  break: { label: "On break", dot: "bg-amber-500", bar: "bg-amber-400" },
  offline: { label: "Stepped away", dot: "bg-stone-400", bar: "bg-stone-300" },
  idle: { label: "Idle", dot: "bg-orange-500", bar: "bg-orange-400" },
  screen_off: { label: "Not monitored", dot: "bg-rose-500", bar: "bg-rose-400" },
};

export const LEAVE_STATUS: Record<LeaveStatus, string> = {
  pending: "bg-amber-50 text-amber-700 ring-amber-200",
  approved: "bg-emerald-50 text-emerald-700 ring-emerald-200",
  rejected: "bg-rose-50 text-rose-700 ring-rose-200",
  cancelled: "bg-stone-100 text-stone-500 ring-stone-200",
};

export const LEAVE_LABEL: Record<LeaveType, string> = {
  casual: "Casual",
  sick: "Sick",
  earned: "Earned",
  comp_off: "Comp off",
  unpaid: "Unpaid",
  wfh: "WFH",
  permission: "Permission",
};

/** YYYY-MM-DD for a local Date. */
export const isoDate = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
export const parseDate = (s: string) => {
  const [y, m, d] = s.split("-").map(Number);
  return new Date(y, m - 1, d);
};
export const addDays = (s: string, n: number) => {
  const d = parseDate(s);
  d.setDate(d.getDate() + n);
  return isoDate(d);
};
export const fmtDate = (s: string, opts: Intl.DateTimeFormatOptions = { day: "numeric", month: "short" }) => parseDate(s).toLocaleDateString("en-IN", opts);
export const fmtRange = (a: string, b: string) => (a === b ? fmtDate(a, { day: "numeric", month: "short", year: "numeric" }) : `${fmtDate(a)} – ${fmtDate(b, { day: "numeric", month: "short", year: "numeric" })}`);
export const fmtTime = (iso: string | null | undefined) => (iso ? new Date(iso).toLocaleTimeString("en-IN", { hour: "numeric", minute: "2-digit" }) : "—");
export const hhmm = (iso: string | null | undefined) => (iso ? new Date(iso).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", hour12: false }) : "");
export const fmtHours = (h: number) => {
  if (!h) return "—";
  const m = Math.round(h * 60);
  return `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, "0")}m`;
};
export const fmtMin = (m: number) => (m ? (m >= 60 ? `${Math.floor(m / 60)}h ${String(Math.round(m % 60)).padStart(2, "0")}m` : `${Math.round(m)}m`) : "—");
export const fmtSec = (s: number) => fmtMin(s / 60);
export const mapsLink = (p: { lat: number; lng: number }) => `https://www.google.com/maps?q=${p.lat},${p.lng}`;
export const distanceLabel = (m: number | null | undefined) => (m == null ? "" : m < 1000 ? `${Math.round(m)} m` : `${(m / 1000).toFixed(1)} km`);
export const monthRange = (m: string) => {
  const [y, mo] = m.split("-").map(Number);
  return { start: isoDate(new Date(y, mo - 1, 1)), end: isoDate(new Date(y, mo, 0)) };
};
export const monthLabel = (m: string) => parseDate(`${m}-01`).toLocaleDateString("en-IN", { month: "long", year: "numeric" });
export const shiftMonth = (m: string, n: number) => {
  const d = parseDate(`${m}-01`);
  d.setMonth(d.getMonth() + n);
  return isoDate(d).slice(0, 7);
};

/** Browser location, as a promise. Rejects with a readable message. */
export function currentPosition(): Promise<{ lat: number; lng: number; accuracy: number }> {
  return new Promise((resolve, reject) => {
    if (!("geolocation" in navigator)) return reject(new Error("This browser can't share location."));
    navigator.geolocation.getCurrentPosition(
      (p) => resolve({ lat: p.coords.latitude, lng: p.coords.longitude, accuracy: Math.round(p.coords.accuracy) }),
      (e) =>
        reject(
          new Error(
            e.code === e.PERMISSION_DENIED
              ? "Location is blocked. Allow location for this site in the browser's address bar, then try again."
              : "Couldn't get your location. Check that location/GPS is on and try again.",
          ),
        ),
      { enableHighAccuracy: true, timeout: 15_000, maximumAge: 30_000 },
    );
  });
}
