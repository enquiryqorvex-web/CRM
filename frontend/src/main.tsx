import { lazy, StrictMode, Suspense, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { BrowserRouter, Navigate, Route, Routes } from "react-router";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Toaster } from "sonner";
import { Layout } from "@/components/Layout";
import { PageLoader } from "@/components/ui";
import { AuthProvider, useAuth } from "@/lib/auth";
import Login from "@/pages/Login";
import "./index.css";

const Calls = lazy(() => import("@/pages/Calls"));
const Copilot = lazy(() => import("@/pages/Copilot"));
const DailyReport = lazy(() => import("@/pages/DailyReport"));
const LostDeals = lazy(() => import("@/pages/LostDeals"));
const Research = lazy(() => import("@/pages/Research"));
const Dashboard = lazy(() => import("@/pages/Dashboard"));
const Followups = lazy(() => import("@/pages/Followups"));
const Import = lazy(() => import("@/pages/Import"));
const LeadDetail = lazy(() => import("@/pages/LeadDetail"));
const LeadFields = lazy(() => import("@/pages/LeadFields"));
const Leads = lazy(() => import("@/pages/Leads"));
const Pipeline = lazy(() => import("@/pages/Pipeline"));
const Queue = lazy(() => import("@/pages/Queue"));
const Team = lazy(() => import("@/pages/Team"));
const Signup = lazy(() => import("@/pages/Signup"));
const Landing = lazy(() => import("@/pages/Landing"));
const OwnerLogin = lazy(() => import("@/pages/owner/OwnerLogin"));
const OwnerPortal = lazy(() => import("@/pages/owner/OwnerPortal"));

const queryClient = new QueryClient({
  defaultOptions: { queries: { staleTime: 15_000, refetchOnWindowFocus: true, retry: 1 } },
});

function RequireAuth({ children }: { children: ReactNode }) {
  const { user, loading } = useAuth();
  if (loading) return <PageLoader />;
  // Visitors who aren't signed in see the public landing page first.
  return user ? children : <Navigate to="/welcome" replace />;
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
            <Route
              element={
                <RequireAuth>
                  <Layout />
                </RequireAuth>
              }
            >
              <Route index element={<Dashboard />} />
              <Route path="queue" element={<Queue />} />
              <Route path="leads" element={<Leads />} />
              <Route path="leads/:id" element={<LeadDetail />} />
              <Route path="pipeline" element={<Pipeline />} />
              <Route path="followups" element={<Followups />} />
              <Route path="calls" element={<Calls />} />
              <Route path="research" element={<Research />} />
              <Route path="copilot" element={<Copilot />} />
              <Route path="lost-deals" element={<LostDeals />} />
              <Route path="daily-report" element={<DailyReport />} />
              <Route path="import" element={<Import />} />
              <Route path="team" element={<Team />} />
              <Route path="settings/lead-fields" element={<LeadFields />} />
            </Route>
            <Route path="*" element={<Navigate to="/" replace />} />
          </Routes>
          </Suspense>
        </AuthProvider>
        <Toaster position="top-right" richColors closeButton />
      </BrowserRouter>
    </QueryClientProvider>
  </StrictMode>,
);
