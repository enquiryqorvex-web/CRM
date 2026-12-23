/* Photos, videos and documents a customer sent on WhatsApp, inside an inbox bubble; and the banner that shows
   when the bot handed the chat to a person (who got the WhatsApp alert, and what happened). */
import { useEffect, useState } from "react";
import { Link } from "react-router";
import { AlertTriangle, BellRing, CheckCircle2, Download, FileText, ImageOff, Phone, Video } from "lucide-react";
import { toast } from "sonner";
import { Spinner } from "@/components/ui";
import { errorMessage } from "@/lib/api";
import { relTime } from "@/lib/format";
import { fetchWaMedia, type WaHandoff, type WaMessage } from "@/lib/whatsapp";

const caption = (m: WaMessage) => (m.body ?? "").replace(/^\[(image|video|document|sticker)\]\s*/, "").trim();

export function MediaBubble({ m }: { m: WaMessage }) {
  const isImage = m.type === "image" || m.type === "sticker";
  const [src, setSrc] = useState<string | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [opening, setOpening] = useState(false);
  const text = caption(m);

  useEffect(() => {
    if (!isImage || !m.has_media) return;
    let url: string | null = null;
    let live = true;
    fetchWaMedia(m.id).then(
      (u) => (live ? setSrc((url = u)) : URL.revokeObjectURL(u)),
      (e) => live && setFailed(errorMessage(e)),
    );
    return () => {
      live = false;
      if (url) URL.revokeObjectURL(url);
    };
  }, [m.id, m.has_media, isImage]);

  async function open() {
    if (src) return void window.open(src, "_blank", "noopener");
    setOpening(true);
    try {
      window.open(await fetchWaMedia(m.id), "_blank", "noopener");
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setOpening(false);
    }
  }

  if (!m.has_media) return <p className="whitespace-pre-wrap break-words">{m.body || `[${m.type}]`}</p>;

  return (
    <div className="space-y-1">
      {isImage ? (
        failed ? (
          <div className="flex items-center gap-2 rounded-lg bg-stone-50 px-3 py-4 text-xs text-stone-500">
            <ImageOff className="size-4" /> {failed}
          </div>
        ) : src ? (
          <button type="button" onClick={open} className="block overflow-hidden rounded-lg" title="Open full size">
            <img src={src} alt={text || "Photo from the customer"} className="max-h-72 w-auto max-w-full object-contain" />
          </button>
        ) : (
          <div className="grid h-40 w-56 max-w-full place-items-center rounded-lg bg-stone-50">
            <Spinner className="size-5" />
          </div>
        )
      ) : (
        <button type="button" onClick={open} disabled={opening}
          className="flex w-60 max-w-full items-center gap-2.5 rounded-lg bg-stone-50 px-3 py-2.5 text-left ring-1 ring-stone-200 hover:bg-stone-100">
          {m.type === "video" ? <Video className="size-5 shrink-0 text-brand-600" /> : <FileText className="size-5 shrink-0 text-brand-600" />}
          <span className="min-w-0 flex-1">
            <span className="block truncate text-xs font-semibold text-stone-800">{text || (m.type === "video" ? "Video" : "Document")}</span>
            <span className="block text-[11px] text-stone-500">{(m.media_mime ?? "").split("/")[1]?.toUpperCase() || "File"} · tap to open</span>
          </span>
          {opening ? <Spinner className="size-4" /> : <Download className="size-4 shrink-0 text-stone-400" />}
        </button>
      )}
      {isImage && text && <p className="whitespace-pre-wrap break-words">{text}</p>}
    </div>
  );
}

const OUTCOME: Record<string, string> = {
  connected: "Connected", no_answer: "No answer", busy: "Busy", callback: "Call back later", wrong_number: "Wrong number", not_interested: "Not interested",
};

export function HandoffBanner({ h, needsHuman }: { h: WaHandoff; needsHuman: boolean }) {
  if (!needsHuman && !h.outcome) return null;
  const sent = h.status === "sent";
  const fixLink = h.status === "no_template" || h.status === "off" ? "/whatsapp/assistant" : h.status === "no_phone" ? "/team" : null;
  return (
    <div className="border-b border-stone-100 bg-amber-50/60 px-3 py-2 text-xs sm:px-4">
      <p className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-stone-700">
        <BellRing className="size-3.5 shrink-0 text-amber-600" />
        <span className="font-semibold">Bot handed this chat to {h.user_name ?? "the team"}</span>
        <span className="text-stone-500">· {h.reason_label} · {relTime(h.created_at)}</span>
      </p>
      {h.purpose && <p className="mt-0.5 pl-5 text-stone-600">Purpose: {h.purpose}</p>}
      <p className="mt-0.5 flex flex-wrap items-center gap-1 pl-5">
        {h.outcome ? (
          <span className="inline-flex items-center gap-1 font-semibold text-emerald-700">
            <Phone className="size-3" /> {h.user_name ?? "Rep"} called: {OUTCOME[h.outcome] ?? h.outcome}
          </span>
        ) : sent ? (
          <span className="inline-flex items-center gap-1 font-semibold text-emerald-700"><CheckCircle2 className="size-3" /> Alert sent on WhatsApp</span>
        ) : (
          <span className="inline-flex items-center gap-1 font-medium text-rose-700">
            <AlertTriangle className="size-3" /> Alert not sent: {h.error}
            {fixLink && <Link to={fixLink} className="ml-1 font-semibold text-brand-700 hover:underline">Fix</Link>}
          </span>
        )}
      </p>
    </div>
  );
}
