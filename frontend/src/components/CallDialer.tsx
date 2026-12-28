import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { Link } from "react-router";
import { CheckCircle2, Copy, FileAudio, Headphones, Headset, Loader2, Maximize2, Mic, MicOff, Minimize2, Phone, PhoneOff, Smartphone, Volume2, X } from "lucide-react";
import { toast } from "sonner";
import { LANGS, LiveCallCoach, type Lang } from "@/components/LiveCallCoach";
import { LogCallPanel } from "@/components/LogCallPanel";
import { Avatar, Modal } from "@/components/ui";
import { errorMessage, type Lead } from "@/lib/api";
import { STAGE_MAP } from "@/lib/constants";
import { cn, phoneDisplay } from "@/lib/format";
import { useFinishDemoCall, useTelephonyStatus, type DemoCallResult } from "@/lib/phone";
import { createSoftphone, type CallState, type Softphone } from "@/lib/softphone";

/* Call a lead from the CRM: a large call screen with the Live Coach on the call audio (headset, no speaker),
   then the recording goes to AI, which fills in the lead for the rep to approve. */

const STATE_LABEL: Record<CallState, string> = {
  idle: "Ready to call",
  connecting: "Starting…",
  ringing: "Ringing…",
  connected: "Connected",
  ended: "Call ended",
};

function mmss(s: number) {
  return `${String(Math.floor(s / 60)).padStart(2, "0")}:${String(Math.floor(s % 60)).padStart(2, "0")}`;
}

/** "Call" button for the lead header. With telephony: the CRM dialer. Without: a speaker call (the rep dials on their own
    phone, puts it on speaker, and the laptop mic records and coaches). Hidden when the lead has no number. */
export function CallButton({ lead, className, onLogged }: { lead: Lead; className?: string; onLogged?: () => void }) {
  const status = useTelephonyStatus();
  const [open, setOpen] = useState(false);
  if (!lead.phone || status.isLoading) return null;
  if (!status.data?.enabled) {
    return (
      <>
        <button className={cn("btn-primary", className)} onClick={() => setOpen(true)} disabled={open} title="Call on your phone's speaker; the AI coach listens live">
          <Phone className="size-4" /> Call
        </button>
        {open && <SpeakerCall lead={lead} onClose={() => setOpen(false)} onLogged={onLogged} />}
      </>
    );
  }
  return (
    <>
      <button className={cn("btn-primary", className)} onClick={() => setOpen(true)} disabled={open} title="Call from the CRM with a headset">
        <Headphones className="size-4" /> Call
      </button>
      {open && <CallScreen lead={lead} provider={status.data.provider} demo={status.data.demo} onClose={() => setOpen(false)} />}
    </>
  );
}

/* ------------------------------------------------------------------ speaker call (no telephony) */
function SpeakerCall({ lead, onClose, onLogged }: { lead: Lead; onClose: () => void; onLogged?: () => void }) {
  const [step, setStep] = useState<"dial" | "talk" | "log">("dial");
  const [startedAt, setStartedAt] = useState<number | null>(null);
  const [elapsed, setElapsed] = useState(0);
  const [endedAt, setEndedAt] = useState<number | null>(null);
  const [skipped, setSkipped] = useState(false); // didn't connect: no coach, just log it
  const [lang, setLang] = useState<Lang>("tanglish");
  const [consent, setConsent] = useState(false);

  useEffect(() => {
    if (!startedAt || endedAt) return;
    const t = setInterval(() => setElapsed((Date.now() - startedAt) / 1000), 500);
    return () => clearInterval(t);
  }, [startedAt, endedAt]);

  const close = () => {
    if (step === "talk" && !confirm("Close the call screen? The live coach stops and the conversation is not saved.")) return;
    onClose();
  };
  const begin = () => {
    setStartedAt(Date.now());
    setStep("talk");
  };
  const ended = () => {
    setEndedAt(Date.now());
    setStep("log");
  };
  const copy = () => navigator.clipboard?.writeText(lead.phone ?? "").then(() => toast.success("Number copied"), () => undefined);

  return (
    <Modal open onClose={close} title="Call with live AI coach" width="max-w-3xl">
      <div className="space-y-4">
        <div className="flex flex-wrap items-center gap-3 rounded-2xl bg-stone-50 p-4">
          <Avatar name={lead.name} />
          <div className="min-w-0 flex-1">
            <p className="font-semibold text-stone-900">{lead.name}</p>
            <p className="text-xs text-stone-500">{STAGE_MAP[lead.stage]?.label}{lead.requirement ? ` · ${lead.requirement}` : ""}</p>
          </div>
          <div className="text-right">
            <p className="text-2xl font-bold tabular-nums tracking-wide text-stone-900">{phoneDisplay(lead.phone ?? "")}</p>
            <div className="mt-1 flex justify-end gap-1.5">
              <button className="btn-ghost px-2 py-1 text-xs" onClick={copy}><Copy className="size-3.5" /> Copy</button>
              <a href={`tel:${lead.phone}`} className="btn-ghost px-2 py-1 text-xs" title="On a phone, this opens the dialer"><Smartphone className="size-3.5" /> Open dialer</a>
            </div>
          </div>
          {step !== "dial" && (
            <div className={cn("w-full rounded-xl px-3 py-2 text-center text-sm font-semibold sm:w-auto", step === "talk" ? "bg-emerald-50 text-emerald-700" : "bg-stone-100 text-stone-600")}>
              {step === "talk" ? "On call" : "Call ended"} · <span className="tabular-nums">{mmss(elapsed)}</span>
            </div>
          )}
        </div>

        {step === "dial" && (
          <>
            <ol className="grid gap-2 sm:grid-cols-3">
              {([
                [Smartphone, "Dial the number on your mobile"],
                [Volume2, "Put it on speaker, near the laptop"],
                [Mic, "Press Start: the AI listens and coaches you live"],
              ] as const).map(([I, text], i) => (
                <li key={i} className="flex items-start gap-2.5 rounded-xl border border-stone-200 p-3 text-sm text-stone-700">
                  <span className="grid size-7 shrink-0 place-items-center rounded-full bg-brand-50 text-brand-700"><I className="size-4" /></span>
                  <span className="pt-0.5">{text}</span>
                </li>
              ))}
            </ol>
            <div className="flex flex-wrap items-center justify-between gap-3">
              <p className="text-xs font-semibold text-stone-500">Customer speaks</p>
              <div className="inline-flex rounded-xl bg-stone-100 p-1">
                {LANGS.map((l) => (
                  <button key={l.k} onClick={() => setLang(l.k)}
                    className={cn("rounded-lg px-2.5 py-1 text-xs font-semibold transition", lang === l.k ? "bg-white text-stone-900 shadow-sm" : "text-stone-500 hover:text-stone-700")}>
                    {l.label}
                  </button>
                ))}
              </div>
            </div>
            <label className="flex cursor-pointer items-start gap-2.5 rounded-xl bg-stone-50 p-3 text-xs text-stone-600">
              <input type="checkbox" className="mt-0.5 size-4 accent-brand-600" checked={consent} onChange={(e) => setConsent(e.target.checked)} />
              <span>
                <b className="text-stone-800">The customer knows this call is AI-assisted and agreed.</b> Short audio clips are sent for transcription (Google Gemini)
                and are not stored; only the text is kept for the call analysis.
              </span>
            </label>
            <div className="flex flex-wrap justify-end gap-2">
              <button className="btn-outline" onClick={() => { setSkipped(true); ended(); }}>Didn't connect, just log it</button>
              <button className="btn-primary px-5" disabled={!consent} onClick={begin}><Mic className="size-4" /> Start call &amp; live coach</button>
            </div>
          </>
        )}

        {/* Starts listening right away; kept mounted after the call so the conversation is sent for the full AI analysis. */}
        {step !== "dial" && !skipped && <LiveCallCoach lead={lead} compact autoStart initialLang={lang} stop={step === "log"} autoSave />}

        {step === "talk" && (
          <div className="flex justify-end">
            <button className="btn-primary bg-rose-600 hover:bg-rose-700" onClick={ended}><PhoneOff className="size-4" /> Call ended</button>
          </div>
        )}

        {step === "log" && (
          <div className="rounded-2xl border border-stone-200 p-4">
            <p className="mb-3 text-sm font-semibold text-stone-900">How did the call go?</p>
            <LogCallPanel lead={lead} initialMinutes={elapsed > 5 ? elapsed / 60 : undefined} submitLabel="Save call" requireNextStep
              onDone={() => { onLogged?.(); onClose(); }} />
          </div>
        )}
      </div>
    </Modal>
  );
}

function useCallState(phone: Softphone | null) {
  return useSyncExternalStore(
    (cb) => (phone ? phone.onChange(cb) : () => undefined),
    () => (phone ? `${phone.state}|${phone.muted}` : "idle|false"),
  );
}

function CallScreen({ lead, provider, demo, onClose }: { lead: Lead; provider: string; demo: boolean; onClose: () => void }) {
  const [phone, setPhone] = useState<Softphone | null>(null);
  const [lang, setLang] = useState<Lang>(demo ? "english" : "tanglish");
  const [elapsed, setElapsed] = useState(0);
  const [minimized, setMinimized] = useState(false);
  const [result, setResult] = useState<DemoCallResult | null>(null);
  const finish = useFinishDemoCall(lead.id);
  const dialedAt = useRef<Date | null>(null);
  const callId = useRef("");
  useCallState(phone);
  const state: CallState = phone?.state ?? "idle";
  const live = state === "connecting" || state === "ringing" || state === "connected";

  // Hang up if the rep leaves the page mid-call.
  const phoneRef = useRef(phone);
  phoneRef.current = phone;
  useEffect(() => () => phoneRef.current?.hangup(), []);

  // No page scrolling behind the full call screen.
  useEffect(() => {
    if (minimized) return;
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => void (document.body.style.overflow = prev);
  }, [minimized]);

  useEffect(() => {
    if (state !== "connected" || !phone?.connectedAt) return;
    const at = phone.connectedAt.getTime();
    const t = setInterval(() => setElapsed((Date.now() - at) / 1000), 500);
    return () => clearInterval(t);
  }, [state, phone]);

  // The call ended while minimized: bring the screen back for the result.
  useEffect(() => {
    if (state === "ended") setMinimized(false);
  }, [state]);

  async function dial() {
    let p: Softphone;
    try {
      p = createSoftphone(provider);
    } catch (e) {
      toast.error(errorMessage(e));
      return;
    }
    setResult(null);
    setElapsed(0);
    callId.current = crypto.randomUUID();
    dialedAt.current = new Date();
    setPhone(p);
    p.ended.then(async (end) => {
      if (end.by === "customer") toast("The customer hung up");
      try {
        const r = await finish.mutateAsync({
          callId: callId.current,
          startedAt: end.connectedAt ?? dialedAt.current ?? new Date(),
          durationSec: end.durationSec,
          recording: end.recording,
        });
        setResult(r);
      } catch (e) {
        toast.error(errorMessage(e, "Could not save the call"));
      }
    });
    try {
      await p.call(lead.phone ?? "");
    } catch (e) {
      toast.error(errorMessage(e));
      setPhone(null);
    }
  }

  function close() {
    if (live && !confirm("Hang up and close?")) return;
    phone?.hangup();
    onClose();
  }

  const stage = STAGE_MAP[lead.stage];
  const status = (
    <>
      {STATE_LABEL[state]}
      {state === "connected" && <span className="tabular-nums"> · {mmss(elapsed)}</span>}
    </>
  );
  const controls = live && (
    <>
      <button
        className={cn("btn-outline px-3", phone?.muted && "border-amber-300 bg-amber-50 text-amber-800")}
        onClick={() => phone?.setMuted(!phone.muted)}
        title={phone?.muted ? "Unmute" : "Mute"}
        aria-label={phone?.muted ? "Unmute" : "Mute"}
      >
        {phone?.muted ? <MicOff className="size-4" /> : <Mic className="size-4" />}
      </button>
      <button className="btn bg-rose-600 px-4 text-white hover:bg-rose-700" onClick={() => phone?.hangup()}>
        <PhoneOff className="size-4" /> Hang up
      </button>
    </>
  );

  return (
    <>
      {/* Minimized: small bar so the rep can look at the lead page during the call */}
      {minimized && (
        <div className="fixed right-4 bottom-4 z-50 flex items-center gap-3 rounded-2xl bg-stone-900 py-2 pr-2 pl-4 text-white shadow-2xl">
          <span className="relative flex size-2.5">
            <span className="absolute inline-flex size-full animate-ping rounded-full bg-emerald-400 opacity-75" />
            <span className="relative inline-flex size-2.5 rounded-full bg-emerald-500" />
          </span>
          <span className="text-sm">
            <b>{lead.name}</b> <span className="text-stone-300">{status}</span>
          </span>
          <button className="btn bg-white/10 px-3 py-1.5 text-xs text-white hover:bg-white/20" onClick={() => setMinimized(false)}>
            <Maximize2 className="size-3.5" /> Open
          </button>
          {live && (
            <button className="btn bg-rose-600 px-3 py-1.5 text-xs text-white hover:bg-rose-700" onClick={() => phone?.hangup()}>
              <PhoneOff className="size-3.5" /> Hang up
            </button>
          )}
        </div>
      )}

      {/* Full call screen (kept mounted while minimized so the coach keeps listening) */}
      <div className={cn("fixed inset-0 z-50 flex items-center justify-center bg-stone-900/50 p-2 backdrop-blur-sm sm:p-6", minimized && "hidden")}>
        <div role="dialog" aria-modal="true" aria-label={`Call ${lead.name}`} className="card flex h-full max-h-[920px] w-full max-w-7xl flex-col overflow-hidden shadow-2xl">
          {/* Header */}
          <div className="flex flex-wrap items-center gap-3 border-b border-stone-100 px-5 py-3">
            <span
              className={cn(
                "grid size-10 shrink-0 place-items-center rounded-full",
                state === "connected" ? "bg-emerald-100 text-emerald-700" : live ? "animate-pulse bg-amber-100 text-amber-700" : "bg-stone-100 text-stone-500",
              )}
            >
              <Phone className="size-4" />
            </span>
            <div className="min-w-0 flex-1">
              <p className="truncate text-base font-bold text-stone-900">
                {lead.name} <span className="font-medium tabular-nums text-stone-500">{phoneDisplay(lead.phone)}</span>
              </p>
              <p className="text-xs text-stone-500">
                {status}
                {demo && <span className="ml-2 rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-bold uppercase text-amber-800">Demo</span>}
              </p>
            </div>
            {controls}
            {live ? (
              <button className="btn-ghost px-2" onClick={() => setMinimized(true)} title="Minimize: see the lead page during the call" aria-label="Minimize">
                <Minimize2 className="size-4" />
              </button>
            ) : (
              <button className="btn-ghost px-2" onClick={close} aria-label="Close">
                <X className="size-4" />
              </button>
            )}
          </div>

          <div className="grid min-h-0 flex-1 grid-cols-1 lg:grid-cols-[320px_minmax(0,1fr)]">
            {/* Left: lead + call */}
            <aside className="space-y-4 overflow-y-auto border-b border-stone-100 bg-stone-50/60 p-5 lg:border-r lg:border-b-0">
              <div className="flex items-center gap-3">
                <Avatar name={lead.name} />
                <div className="min-w-0">
                  <p className="truncate font-bold text-stone-900">{lead.name}</p>
                  <p className="text-xs text-stone-500">{[stage?.label, lead.city].filter(Boolean).join(" · ")}</p>
                </div>
              </div>
              <dl className="space-y-2 text-sm">
                {lead.requirement && (
                  <div>
                    <dt className="text-xs text-stone-500">Requirement</dt>
                    <dd className="font-medium text-stone-800">{lead.requirement}</dd>
                  </div>
                )}
                {lead.budget && (
                  <div>
                    <dt className="text-xs text-stone-500">Budget</dt>
                    <dd className="font-medium text-stone-800">{lead.budget}</dd>
                  </div>
                )}
              </dl>

              {state === "idle" && (
                <div className="space-y-3 border-t border-stone-200 pt-4">
                  {demo && (
                    <p className="rounded-xl bg-amber-50 p-3 text-xs text-amber-900">
                      <b>Demo calling.</b> No real call is placed and nothing is charged. A recorded customer answers; talk to her
                      through your headset and watch the live coach.
                    </p>
                  )}
                  <div>
                    <p className="mb-1.5 text-xs font-semibold text-stone-600">Call language</p>
                    <div className="inline-flex flex-wrap rounded-xl bg-stone-100 p-1">
                      {LANGS.map((l) => (
                        <button
                          key={l.k}
                          onClick={() => setLang(l.k)}
                          className={cn(
                            "rounded-lg px-2.5 py-1 text-xs font-semibold transition",
                            lang === l.k ? "bg-white text-stone-900 shadow-sm" : "text-stone-500 hover:text-stone-700",
                          )}
                        >
                          {l.label}
                        </button>
                      ))}
                    </div>
                  </div>
                  <p className="text-xs text-stone-500">
                    <Headphones className="mr-1 inline size-3.5" />
                    Use a headset. The call is recorded and the customer is told so.
                  </p>
                  <button className="btn-jade w-full py-3" onClick={dial}>
                    <Phone className="size-4" /> Call {phoneDisplay(lead.phone)}
                  </button>
                </div>
              )}

              {live && (
                <div className="space-y-3 border-t border-stone-200 pt-4 text-center">
                  <p className="text-4xl font-bold tabular-nums text-stone-900">{state === "connected" ? mmss(elapsed) : "··:··"}</p>
                  <p className="text-sm text-stone-500">{STATE_LABEL[state]}</p>
                </div>
              )}

              {state === "ended" && (
                <div className="space-y-3 border-t border-stone-200 pt-4 text-sm">
                  {finish.isPending ? (
                    <p className="flex items-center gap-2 text-stone-600">
                      <Loader2 className="size-4 animate-spin" /> Saving the call recording…
                    </p>
                  ) : result ? (
                    <>
                      {result.call_analysis_id ? (
                        <p className="flex items-start gap-2 text-stone-700">
                          <FileAudio className="mt-0.5 size-4 shrink-0 text-brand-600" />
                          <span>
                            <b>Call saved.</b> AI is reading the recording and will fill in the lead. Check and approve it in the{" "}
                            <b>Call recordings</b> tab.
                          </span>
                        </p>
                      ) : (
                        <p className="flex items-start gap-2 text-stone-700">
                          <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-emerald-600" />
                          <span>
                            <b>Logged on the timeline.</b>{" "}
                            {result.phone_call.note === "Not answered" ? "The call wasn't answered." : "The call was too short to analyse."}
                          </span>
                        </p>
                      )}
                      {result.call_analysis_id && (
                        <Link to={`/leads/${lead.id}#ai`} className="btn-jade w-full justify-center py-2.5" onClick={onClose}>
                          Open the AI review
                        </Link>
                      )}
                      <button className="btn-outline w-full justify-center py-2" onClick={onClose}>
                        Close
                      </button>
                    </>
                  ) : (
                    <>
                      <p className="text-rose-700">The call couldn't be saved.</p>
                      <button className="btn-outline w-full justify-center py-2" onClick={onClose}>
                        Close
                      </button>
                    </>
                  )}
                </div>
              )}
            </aside>

            {/* Right: live coach on the call audio */}
            <section className="min-h-0 overflow-y-auto p-5">
              {state === "idle" ? (
                <div className="grid h-full place-items-center rounded-2xl border border-dashed border-stone-200 p-8 text-center">
                  <div className="max-w-sm">
                    <Headset className="mx-auto size-8 text-brand-500" />
                    <p className="mt-3 font-bold text-stone-900">Live coach</p>
                    <p className="mt-1 text-sm text-stone-500">
                      Once the customer answers, you'll see what they say, a warning when the lead starts slipping, and what to say next.
                    </p>
                  </div>
                </div>
              ) : (
                <LiveCallCoach lead={lead} bare call={{ stream: phone?.mixed ?? null, active: state === "connected", language: lang }} />
              )}
            </section>
          </div>
        </div>
      </div>
    </>
  );
}
