/* Which parts of Qorvex this company may use. The platform owner switches them on or off per company (owner portal).
   Mirrors backend/app/modules.py: the server blocks a switched-off module too; this file hides it and skips its calls. */

export type ModuleKey = "leads" | "calling" | "whatsapp" | "email" | "reports" | "money" | "hr" | "recruit" | "accounts";

export const MODULE_LABEL: Record<ModuleKey, string> = {
  leads: "Leads & Pipeline",
  calling: "AI Calling & Coach",
  whatsapp: "WhatsApp & AI Support",
  email: "Email",
  reports: "Reports & Forecast",
  money: "Billing & Contracts",
  hr: "Attendance & Leave",
  recruit: "AI Recruitment",
  accounts: "AI Accounts",
};

const ALL = Object.keys(MODULE_LABEL) as ModuleKey[];
let enabled = new Set<ModuleKey>(ALL);

/** Called by the auth provider with the signed-in company's modules (null = signed out: nothing is blocked). */
export function setEnabledModules(keys: string[] | null | undefined) {
  enabled = new Set((keys ?? ALL) as ModuleKey[]);
}

export function hasModule(key: ModuleKey | null | undefined) {
  return !key || enabled.has(key);
}

const first = (rules: [RegExp, ModuleKey][], path: string) => rules.find(([rx]) => rx.test(path))?.[1] ?? null;

// Pages. First match wins.
const PAGES: [RegExp, ModuleKey][] = [
  [/^\/(queue|dont-lose|ai-sales|calls|phone-calls|copilot|lost-deals)(\/|$)/, "calling"],
  [/^\/(leads|pipeline|followups|silent-leads|health|duplicates|research|import|integrations|recovery|settings\/lead-fields)(\/|$)/, "leads"],
  [/^\/(whatsapp|ai-support)(\/|$)/, "whatsapp"],
  [/^\/email(\/|$)/, "email"],
  [/^\/(daily-report|forecast|simulator)(\/|$)/, "reports"],
  [/^\/(invoices|sla)(\/|$)/, "money"],
  [/^\/(attendance|leaves|departments|monitoring)(\/|$)/, "hr"],
  [/^\/hiring(\/|$)/, "recruit"],
  [/^\/ai-accounts(\/|$)/, "accounts"],
];

// API calls (same order as the backend table).
const APIS: [RegExp, ModuleKey][] = [
  [/^\/api\/leads\/\d+\/(calls|live|brief)(\/|$|\?)/, "calling"],
  [/^\/api\/(queue|calls|copilot|phone-calls|telephony)(\/|$|\?)/, "calling"],
  [/^\/api\/ai\/status/, "calling"],
  [/^\/api\/reports\/lost-deals/, "calling"],
  [/^\/api\/(leads|tasks|silent-leads|duplicates|recovery|integrations|relationship-health|research)(\/|$|\?)/, "leads"],
  [/^\/api\/(whatsapp|ai-support)(\/|$|\?)/, "whatsapp"],
  [/^\/api\/email(\/|$|\?)/, "email"],
  [/^\/api\/(reports|planning)(\/|$|\?)/, "reports"],
  [/^\/api\/(invoices|billing|agreements|sla)(\/|$|\?)/, "money"],
  [/^\/api\/hr\/(attendance|monitoring|departments|leaves|holidays|late-requests|policies|exemptions|summary|board|settings)(\/|$|\?)/, "hr"],
  [/^\/api\/hiring(\/|$|\?)/, "recruit"],
  [/^\/api\/accounts(\/|$|\?)/, "accounts"],
];

export const moduleForPage = (path: string) => first(PAGES, path);
export const moduleForApi = (url: string) => first(APIS, url);
