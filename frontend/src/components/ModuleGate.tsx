import type { ReactNode } from "react";
import { Link, useLocation } from "react-router";
import { Lock } from "lucide-react";
import { useAuth } from "@/lib/auth";
import { hasModule, MODULE_LABEL, moduleForPage } from "@/lib/modules";

/** Shows a friendly "not in your plan" page instead of a page whose module the owner switched off for this company. */
export function ModuleGate({ children }: { children: ReactNode }) {
  const { pathname } = useLocation();
  useAuth(); // re-render when the signed-in company (and its modules) changes
  const key = moduleForPage(pathname);
  if (hasModule(key)) return <>{children}</>;
  return (
    <div className="mx-auto mt-16 max-w-md text-center">
      <span className="mx-auto grid size-14 place-items-center rounded-2xl bg-stone-100 text-stone-500">
        <Lock className="size-6" />
      </span>
      <h1 className="mt-4 text-xl font-bold text-stone-900">{MODULE_LABEL[key!]} is not in your plan</h1>
      <p className="mt-2 text-sm text-stone-500">Your company account doesn't include this part of Qorvex. Contact Qorvex to turn it on.</p>
      <Link to="/" className="btn-primary mt-6">Go to home</Link>
    </div>
  );
}
