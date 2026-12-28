import { useState } from "react";
import { useNavigate } from "react-router";
import { ExternalLink, Mail, MessageCircle, Phone } from "lucide-react";
import { toast } from "sonner";
import { errorMessage, type Lead } from "@/lib/api";
import { cn } from "@/lib/format";
import { useWaStart } from "@/lib/whatsapp";
import { useEmailStatus } from "@/lib/email";
import { ComposeEmail } from "@/components/email";
import { CallButton } from "@/components/CallDialer";
import { hasModule } from "@/lib/modules";

export function whatsappLink(lead: Lead, from?: string) {
  const digits = (lead.phone ?? "").replace(/\D/g, "");
  const first = lead.name.split(" ")[0];
  const text = `Hi ${first}, this is ${from ?? "your advisor"}. Following up on your enquiry${lead.requirement ? ` for ${lead.requirement.split(" — ")[0]}` : ""}. When is a good time to talk?`;
  return `https://wa.me/${digits}?text=${encodeURIComponent(text)}`;
}

export function LeadContactBar({
  lead,
  from,
  size = "md",
  className,
  hideCall = false,
  onCallLogged,
}: {
  lead: Lead;
  from?: string;
  size?: "md" | "lg";
  className?: string;
  /** The CRM dialer replaces the phone's own dialer (calls are recorded and coached). */
  hideCall?: boolean;
  /** A call was saved from the call screen (Call Desk moves to the next lead). */
  onCallLogged?: () => void;
}) {
  const big = size === "lg";
  const start = useWaStart();
  const mail = useEmailStatus();
  const [composing, setComposing] = useState(false);
  const navigate = useNavigate();
  // Opens the lead's chat in the CRM WhatsApp inbox (business number, AI assistant, templates).
  const openChat = async () => {
    try {
      const c = await start.mutateAsync({ lead_id: lead.id });
      navigate(`/whatsapp?c=${c.id}`);
    } catch (e) {
      toast.error(errorMessage(e, "Couldn't open the chat"));
    }
  };
  return (
    <div className={className ?? "flex flex-wrap gap-2"}>
      {lead.phone && !hideCall && hasModule("calling") && (
        <CallButton lead={lead} className={big ? "px-5 py-3 text-base" : undefined} onLogged={onCallLogged} />
      )}
      {lead.phone && !hideCall && !hasModule("calling") && (
        <a href={`tel:${lead.phone}`} className={big ? "btn-primary px-5 py-3 text-base" : "btn-primary"}>
          <Phone className="size-4" /> Call
        </a>
      )}
      {lead.phone && !hasModule("whatsapp") && (
        <a href={whatsappLink(lead, from)} target="_blank" rel="noreferrer" className={big ? "btn-outline px-5 py-3 text-base" : "btn-outline"} title="Open in the WhatsApp app on this device">
          <MessageCircle className="size-4 text-emerald-600" /> WhatsApp
        </a>
      )}
      {lead.phone && hasModule("whatsapp") && (
        <span className="inline-flex">
          <button
            onClick={openChat}
            disabled={start.isPending}
            className={cn(big ? "btn-outline px-5 py-3 text-base" : "btn-outline", "rounded-r-none")}
            title="Chat from your business WhatsApp number in the CRM inbox"
          >
            <MessageCircle className="size-4 text-emerald-600" /> WhatsApp
          </button>
          <a
            href={whatsappLink(lead, from)}
            target="_blank"
            rel="noreferrer"
            className={cn(big ? "btn-outline px-3 py-3" : "btn-outline px-2.5", "-ml-px rounded-l-none")}
            title="Open in the WhatsApp app on this device"
            aria-label="Open in the WhatsApp app"
          >
            <ExternalLink className="size-3.5 text-stone-500" />
          </a>
        </span>
      )}
      {lead.email && mail.data?.configured ? (
        <>
          <button onClick={() => setComposing(true)} className={big ? "btn-outline px-5 py-3 text-base" : "btn-outline"} title="Send from the company mailbox, logged on the timeline">
            <Mail className="size-4 text-sky-600" /> <span className="max-sm:sr-only">Email</span>
          </button>
          {composing && <ComposeEmail lead={lead} open onClose={() => setComposing(false)} />}
        </>
      ) : lead.email ? (
        <a href={`mailto:${lead.email}`} className={big ? "btn-outline px-5 py-3 text-base" : "btn-outline"}>
          <Mail className="size-4 text-sky-600" /> <span className="max-sm:sr-only">Email</span>
        </a>
      ) : null}
    </div>
  );
}
