/* Small shared pieces for the WhatsApp pages: message ticks, template preview bubble, status badges, test-mode banner. */
import { Link } from "react-router";
import { Check, CheckCheck, ClipboardList, Clock, Copy, ExternalLink, FlaskConical, Phone, Reply, TriangleAlert } from "lucide-react";
import { useAuth } from "@/lib/auth";
import { cn } from "@/lib/format";
import { renderVars, useWaAccount, type WaButton, type WaMsgStatus, type WaTemplateStatus } from "@/lib/whatsapp";

/** WhatsApp chat wallpaper colour (the beige behind bubbles). Not a brand colour: it's how WhatsApp looks. */
export const WA_WALL = "bg-[#efeae2]";

export function Ticks({ status, className }: { status: WaMsgStatus; className?: string }) {
  if (status === "failed") return <TriangleAlert className={cn("size-3.5 text-rose-500", className)} aria-label="Failed" />;
  if (status === "queued") return <Clock className={cn("size-3.5 text-stone-400", className)} aria-label="Sending" />;
  if (status === "sent") return <Check className={cn("size-3.5 text-stone-400", className)} aria-label="Sent" />;
  if (status === "delivered") return <CheckCheck className={cn("size-3.5 text-stone-400", className)} aria-label="Delivered" />;
  if (status === "read") return <CheckCheck className={cn("size-3.5 text-sky-500", className)} aria-label="Read" />;
  return null;
}

/** A WhatsApp-style bubble showing how a template will look on the customer's phone. */
export function TemplateBubble({
  header,
  body,
  footer,
  buttons = [],
  params = [],
  className,
}: {
  header?: string | null;
  body: string;
  footer?: string | null;
  buttons?: WaButton[];
  params?: string[];
  className?: string;
}) {
  const text = renderVars(body || "", params);
  return (
    <div className={cn("w-full max-w-[320px]", className)}>
      <div className="rounded-xl rounded-tl-sm bg-white px-3 py-2 text-[13.5px] leading-snug text-stone-800 shadow-sm">
        {header && <p className="mb-1 font-bold">{header}</p>}
        <p className="whitespace-pre-wrap break-words">
          {text.split(/(\{\{\d+\}\})/g).map((part, i) =>
            /^\{\{\d+\}\}$/.test(part) ? (
              <span key={i} className="rounded bg-brand-100 px-1 font-semibold text-brand-800">{part}</span>
            ) : (
              <span key={i}>{part}</span>
            ),
          )}
          {!text && <span className="text-stone-400">Your message appears here…</span>}
        </p>
        {footer && <p className="mt-1.5 text-xs text-stone-400">{footer}</p>}
        <p className="mt-0.5 text-right text-[10px] text-stone-400">12:00</p>
      </div>
      {buttons.length > 0 && (
        <div className="mt-0.5 space-y-0.5">
          {buttons.map((b, i) => (
            <div key={i} className="flex items-center justify-center gap-1.5 rounded-lg bg-white py-2 text-[13px] font-medium text-sky-600 shadow-sm">
              {b.type === "URL" ? (
                <ExternalLink className="size-3.5" />
              ) : b.type === "PHONE_NUMBER" ? (
                <Phone className="size-3.5" />
              ) : b.type === "FLOW" ? (
                <ClipboardList className="size-3.5" />
              ) : b.type === "OTP" ? (
                <Copy className="size-3.5" />
              ) : (
                <Reply className="size-3.5" />
              )}
              {b.text || "Button"}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

const TPL_TONE: Record<WaTemplateStatus, string> = {
  APPROVED: "bg-emerald-50 text-emerald-700 ring-emerald-200",
  PENDING: "bg-amber-50 text-amber-700 ring-amber-200",
  REJECTED: "bg-rose-50 text-rose-700 ring-rose-200",
  PAUSED: "bg-stone-100 text-stone-600 ring-stone-200",
  DISABLED: "bg-stone-100 text-stone-500 ring-stone-200",
};

export function TemplateStatus({ status }: { status: WaTemplateStatus }) {
  return (
    <span className={cn("inline-flex items-center rounded-full px-2 py-0.5 text-[11px] font-bold ring-1 ring-inset", TPL_TONE[status] ?? TPL_TONE.PAUSED)}>
      {status === "PENDING" ? "In review" : status.charAt(0) + status.slice(1).toLowerCase()}
    </span>
  );
}

/** Shown on WhatsApp pages while the company is in test mode or not connected yet. */
export function WaModeBanner() {
  const acc = useWaAccount();
  const { isManager } = useAuth();
  if (!acc.data) return null;
  const a = acc.data;
  if (a.mode === "live" && a.status === "connected") return null;
  const test = a.mode === "test";
  return (
    <div className={cn("mb-6 flex flex-col gap-3 rounded-2xl border px-4 py-3 text-sm shadow-card sm:flex-row sm:items-center", test ? "border-amber-200/80 bg-linear-to-r from-amber-50 to-white text-amber-900" : "border-rose-200/80 bg-linear-to-r from-rose-50 to-white text-rose-900")}>
      <span className={cn("tile3d grid size-8 shrink-0 place-items-center rounded-xl text-white", test ? "bg-linear-to-br from-amber-300 to-amber-500 shadow-amber-500/40" : "bg-linear-to-br from-rose-400 to-rose-600 shadow-rose-500/40")}>
        {test ? <FlaskConical className="size-4" /> : <TriangleAlert className="size-4" />}
      </span>
      <p className="min-w-0 flex-1">
        {test ? (
          <>
            <b>Test mode.</b> Nothing is sent to real WhatsApp. Try everything with the message simulator, then connect your Meta number to go live.
          </>
        ) : (
          <>
            <b>WhatsApp isn't connected.</b> {a.status_detail ?? "Run Test connection in Settings."}
          </>
        )}
      </p>
      {isManager && (
        <Link to="/whatsapp/settings" className="btn-outline shrink-0 px-3 py-1.5 text-xs">
          {test ? "Connect number" : "Open settings"}
        </Link>
      )}
    </div>
  );
}
