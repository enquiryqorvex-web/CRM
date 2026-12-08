import { useNavigate } from "react-router";
import { ExternalLink, Mail, MessageCircle, Phone } from "lucide-react";
import { toast } from "sonner";
import { errorMessage, type Lead } from "@/lib/api";
import { cn } from "@/lib/format";
import { useWaStart } from "@/lib/whatsapp";

export function whatsappLink(lead: Lead, from?: string) {
  const digits = (lead.phone ?? "").replace(/\D/g, "");
  const first = lead.name.split(" ")[0];
  const text = `Hi ${first}, this is ${from ?? "your advisor"}. Following up on your enquiry${lead.requirement ? ` for ${lead.requirement.split(" — ")[0]}` : ""}. When is a good time to talk?`;
  return `https://wa.me/${digits}?text=${encodeURIComponent(text)}`;
}

export function LeadContactBar({ lead, from, size = "md", className }: { lead: Lead; from?: string; size?: "md" | "lg"; className?: string }) {
  const big = size === "lg";
  const start = useWaStart();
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
      {lead.phone && (
        <a href={`tel:${lead.phone}`} className={big ? "btn-primary px-5 py-3 text-base" : "btn-primary"}>
          <Phone className="size-4" /> Call
        </a>
      )}
      {lead.phone && (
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
      {lead.email && (
        <a href={`mailto:${lead.email}`} className={big ? "btn-outline px-5 py-3 text-base" : "btn-outline"}>
          <Mail className="size-4 text-sky-600" /> <span className="max-sm:sr-only">Email</span>
        </a>
      )}
    </div>
  );
}
