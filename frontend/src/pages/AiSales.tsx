/* Qorvex Products → AI Sales: every AI sales tool in one place. Recordings come in and get reviewed, every analysed call
   and its score, the objection coach and lost-deal analysis. The Live Call Coach stays on the lead page, where the call happens. */
import { BarChart3, MessagesSquare, PhoneIncoming, TrendingDown } from "lucide-react";
import { useSearchParams } from "react-router";
import { Tabs } from "@/components/hrui";
import { usePhoneSummary } from "@/lib/phone";
import Calls from "./Calls";
import Copilot from "./Copilot";
import LostDeals from "./LostDeals";
import PhoneCalls from "./PhoneCalls";

export type AiSalesTab = "review" | "insights" | "coach" | "lost";
const TABS: AiSalesTab[] = ["review", "insights", "coach", "lost"];

export default function AiSales() {
  const [params, setParams] = useSearchParams();
  const raw = params.get("tab") as AiSalesTab | null;
  const tab: AiSalesTab = raw && TABS.includes(raw) ? raw : "review";
  const phone = usePhoneSummary();
  const toReview = (phone.data?.to_review ?? 0) + (phone.data?.unmatched ?? 0);
  const set = (t: AiSalesTab) => setParams(t === "review" ? {} : { tab: t }, { replace: true });

  return (
    <div>
      <Tabs<AiSalesTab>
        value={tab}
        onChange={set}
        tabs={[
          ["review", <><PhoneIncoming className="size-4" /> Call Review{toReview > 0 && <span className="rounded-full bg-rose-500 px-1.5 text-[10px] font-bold text-white">{toReview}</span>}</>],
          ["insights", <><BarChart3 className="size-4" /> Call Insights</>],
          ["coach", <><MessagesSquare className="size-4" /> Objection Coach</>],
          ["lost", <><TrendingDown className="size-4" /> Lost Deals</>],
        ]}
      />
      {tab === "review" && <PhoneCalls />}
      {tab === "insights" && <Calls />}
      {tab === "coach" && <Copilot />}
      {tab === "lost" && <LostDeals />}
    </div>
  );
}
