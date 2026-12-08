import { Mail, MessageCircle, Phone } from "lucide-react";
import type { Lead } from "@/lib/api";

export function whatsappLink(lead: Lead, from?: string) {
  const digits = (lead.phone ?? "").replace(/\D/g, "");
  const first = lead.name.split(" ")[0];
  const text = `Hi ${first}, this is ${from ?? "your advisor"}. Following up on your enquiry${lead.requirement ? ` for ${lead.requirement.split(" — ")[0]}` : ""}. When is a good time to talk?`;
  return `https://wa.me/${digits}?text=${encodeURIComponent(text)}`;
}

export function LeadContactBar({ lead, from, size = "md", className }: { lead: Lead; from?: string; size?: "md" | "lg"; className?: string }) {
  const big = size === "lg";
  return (
    <div className={className ?? "flex flex-wrap gap-2"}>
      {lead.phone && (
        <a href={`tel:${lead.phone}`} className={big ? "btn-primary px-5 py-3 text-base" : "btn-primary"}>
          <Phone className="size-4" /> Call
        </a>
      )}
      {lead.phone && (
        <a href={whatsappLink(lead, from)} target="_blank" rel="noreferrer" className={big ? "btn-outline px-5 py-3 text-base" : "btn-outline"}>
          <MessageCircle className="size-4 text-emerald-600" /> WhatsApp
        </a>
      )}
      {lead.email && (
        <a href={`mailto:${lead.email}`} className={big ? "btn-outline px-5 py-3 text-base" : "btn-outline"}>
          <Mail className="size-4 text-sky-600" /> <span className="max-sm:sr-only">Email</span>
        </a>
      )}
    </div>
  );
}
