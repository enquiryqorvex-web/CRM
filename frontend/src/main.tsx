import { lazy, StrictMode, Suspense, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { BrowserRouter, Navigate, Route, Routes } from "react-router";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Toaster, toast } from "sonner";
import { Layout } from "@/components/Layout";
import { PageLoader } from "@/components/ui";
import { AuthProvider, useAuth } from "@/lib/auth";
import Login from "@/pages/Login";
import "./index.css";

const AiSales = lazy(() => import("@/pages/AiSales"));
const AiAccounts = lazy(() => import("@/pages/AiAccounts"));
const Tickets = lazy(() => import("@/pages/Tickets"));
const EmailPage = lazy(() => import("@/pages/Email"));
const InvoicesPage = lazy(() => import("@/pages/Invoices"));
const SlaPage = lazy(() => import("@/pages/Sla"));
const IntegrationsPage = lazy(() => import("@/pages/Integrations"));
const SignPage = lazy(() => import("@/pages/Sign"));
const HandoffCallPage = lazy(() => import("@/pages/HandoffCall"));
const AiSupportOverview = lazy(() => import("@/pages/aiSupport/Overview"));
const AiKnowledge = lazy(() => import("@/pages/aiSupport/Knowledge"));
const WaContacts = lazy(() => import("@/pages/whatsapp/Contacts"));
const CareersPage = lazy(() => import("@/pages/Careers"));
const BookInterviewPage = lazy(() => import("@/pages/BookInterview"));
const ScreenQuestionsPage = lazy(() => import("@/pages/ScreenQuestions"));
const DailyReport = lazy(() => import("@/pages/DailyReport"));
const SilentLeads = lazy(() => import("@/pages/SilentLeads"));
const SalesSimulator = lazy(() => import("@/pages/SalesSimulator"));
const Recovery = lazy(() => import("@/pages/Recovery"));
const Duplicates = lazy(() => import("@/pages/Duplicates"));
const Forecast = lazy(() => import("@/pages/Forecast"));
const Health = lazy(() => import("@/pages/Health"));
const Hiring = lazy(() => import("@/pages/Hiring"));
const Research = lazy(() => import("@/pages/Research"));
const Dashboard = lazy(() => import("@/pages/Dashboard"));
const Followups = lazy(() => import("@/pages/Followups"));
const Import = lazy(() => import("@/pages/Import"));
const LeadDetail = lazy(() => import("@/pages/LeadDetail"));
const LeadFields = lazy(() => import("@/pages/LeadFields"));
const WaInbox = lazy(() => import("@/pages/whatsapp/Inbox"));
const WaCampaigns = lazy(() => import("@/pages/whatsapp/Campaigns"));
const WaTemplates = lazy(() => import("@/pages/whatsapp/Templates"));
const WaAssistant = lazy(() => import("@/pages/whatsapp/Assistant"));
const WaTools = lazy(() => import("@/pages/whatsapp/Tools"));
const WaSettings = lazy(() => import("@/pages/whatsapp/Settings"));
const WaFlows = lazy(() => import("@/pages/whatsapp/Flows"));
const WaFlowEditor = lazy(() => import("@/pages/whatsapp/FlowEditor"));
const Leads = lazy(() => import("@/pages/Leads"));
const Pipeline = lazy(() => import("@/pages/Pipeline"));
const Queue = lazy(() => import("@/pages/Queue"));
const DontLose = lazy(() => import("@/pages/DontLose"));
const Team = lazy(() => import("@/pages/Team"));
const Attendance = lazy(() => import("@/pages/Attendance"));
const Leaves = lazy(() => import("@/pages/Leaves"));
const Monitoring = lazy(() => import("@/pages/Monitoring"));
const Departments = lazy(() => import("@/pages/Departments"));
const DepartmentDetail = lazy(() => import("@/pages/Departments").then((m) => ({ default: m.DepartmentDetailPage })));
const MemberReport = lazy(() => import("@/pages/MemberReport"));
const Signup = lazy(() => import("@/pages/Signup"));
const Landing = lazy(() => import("@/pages/Landing"));
const OwnerLogin = lazy(() => import("@/pages/owner/OwnerLogin"));
const OwnerPortal = lazy(() => import("@/pages/owner/OwnerPortal"));

const queryClient = new QueryClient({
  defaultOptions: { queries: { staleTime: 30_000, refetchInterval: false, refetchIntervalInBackground: false, refetchOnWindowFocus: true, retry: 1 } },
});

// Pop-up messages always close by themselves, even if the mouse is resting on them
// (sonner pauses its timer on hover, which made some stay on screen).
const TOAST_MS = 3_500;
for (const kind of ["success", "error", "info", "warning", "message"] as const) {
  const show = toast[kind];
  toast[kind] = ((message: Parameters<typeof show>[0], opts?: Parameters<typeof show>[1]) => {
    const id = show(message, { duration: TOAST_MS, ...opts });
    const ms = opts?.duration ?? TOAST_MS;
    if (Number.isFinite(ms)) setTimeout(() => toast.dismiss(id), ms + 300);
    return id;
  }) as typeof show;
}

function RequireAuth({ children }: { children: ReactNode }) {
  const { user, loading } = useAuth();
  if (loading) return <PageLoader />;
  if (user) return children;
  // Come back here after signing in (e.g. the "Open chat in CRM" button of a WhatsApp lead alert).
  const here = window.location.pathname + window.location.search;
  if (here !== "/") sessionStorage.setItem("after_login", here);
  // Visitors who aren't signed in see the public landing page first; a deep link goes straight to sign in.
  return <Navigate to={here !== "/" ? "/login" : "/welcome"} replace />;
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <BrowserRouter>
        <AuthProvider>
          <Suspense fallback={<PageLoader />}>
          <Routes>
            <Route path="/welcome" element={<Landing />} />
            <Route path="/login" element={<Login />} />
            <Route path="/signup" element={<Signup />} />
            <Route path="/owner/login" element={<OwnerLogin />} />
            <Route path="/owner" element={<OwnerPortal />} />
            <Route path="/sign/:token" element={<SignPage />} />
            <Route path="/h/:token" element={<HandoffCallPage />} />
            <Route path="/careers/:key" element={<CareersPage />} />
            <Route path="/book/:token" element={<BookInterviewPage />} />
            <Route path="/screen/:token" element={<ScreenQuestionsPage />} />
            <Route
              element={
                <RequireAuth>
                  <Layout />
                </RequireAuth>
              }
            >
              <Route index element={<Dashboard />} />
              <Route path="queue" element={<Queue />} />
              <Route path="dont-lose" element={<DontLose />} />
              <Route path="leads" element={<Leads />} />
              <Route path="leads/:id" element={<LeadDetail />} />
              <Route path="pipeline" element={<Pipeline />} />
              <Route path="followups" element={<Followups />} />
              <Route path="ai-sales" element={<AiSales />} />
              <Route path="ai-accounts" element={<AiAccounts />} />
              {/* Old addresses of the AI Sales tools (bookmarks, emails) land on the right tab. */}
              <Route path="calls" element={<Navigate to="/ai-sales?tab=insights" replace />} />
              <Route path="phone-calls" element={<Navigate to="/ai-sales" replace />} />
              <Route path="tickets" element={<Tickets />} />
              <Route path="email" element={<EmailPage />} />
              <Route path="email/:tab" element={<EmailPage />} />
              <Route path="invoices" element={<InvoicesPage />} />
              <Route path="sla" element={<SlaPage />} />
              <Route path="integrations" element={<IntegrationsPage />} />
              <Route path="research" element={<Research />} />
              <Route path="copilot" element={<Navigate to="/ai-sales?tab=coach" replace />} />
              <Route path="lost-deals" element={<Navigate to="/ai-sales?tab=lost" replace />} />
              <Route path="silent-leads" element={<SilentLeads />} />
              <Route path="simulator" element={<SalesSimulator />} />
              <Route path="recovery" element={<Recovery />} />
              <Route path="duplicates" element={<Duplicates />} />
              <Route path="forecast" element={<Forecast />} />
              <Route path="health" element={<Health />} />
              <Route path="hiring" element={<Hiring />} />
              <Route path="daily-report" element={<DailyReport />} />
              <Route path="import" element={<Import />} />
              <Route path="team" element={<Team />} />
              <Route path="team/:id" element={<MemberReport />} />
              <Route path="attendance" element={<Attendance />} />
              <Route path="leaves" element={<Leaves />} />
              <Route path="monitoring" element={<Monitoring />} />
              <Route path="departments" element={<Departments />} />
              <Route path="departments/:id" element={<DepartmentDetail />} />
              <Route path="settings/lead-fields" element={<LeadFields />} />
              <Route path="ai-support" element={<AiSupportOverview />} />
              <Route path="ai-support/knowledge" element={<AiKnowledge />} />
              <Route path="whatsapp" element={<WaInbox />} />
              <Route path="whatsapp/contacts" element={<WaContacts />} />
              <Route path="whatsapp/campaigns" element={<WaCampaigns />} />
              <Route path="whatsapp/templates" element={<WaTemplates />} />
              <Route path="whatsapp/assistant" element={<WaAssistant />} />
              <Route path="whatsapp/tools" element={<WaTools />} />
              <Route path="whatsapp/settings" element={<WaSettings />} />
              <Route path="whatsapp/flows" element={<WaFlows />} />
              <Route path="whatsapp/flows/new" element={<WaFlowEditor />} />
              <Route path="whatsapp/flows/:id" element={<WaFlowEditor />} />
            </Route>
            <Route path="*" element={<Navigate to="/" replace />} />
          </Routes>
          </Suspense>
        </AuthProvider>
        <Toaster position="top-right" richColors closeButton duration={TOAST_MS} />
      </BrowserRouter>
    </QueryClientProvider>
  </StrictMode>,
);
