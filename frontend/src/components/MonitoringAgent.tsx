/**
 * Live monitoring agent. Runs inside the app layout for every signed-in user:
 *  - heartbeat every 30 s while checked in (also used to close forgotten check-outs),
 *  - when the person must be monitored: publishes camera + ENTIRE screen to LiveKit,
 *    blocks the app until the required streams are on, re-alerts while a stream is off,
 *  - presence: face (MediaPipe) + keyboard/mouse; no presence for N minutes = an "away" window.
 * Only one tab captures at a time (Web Locks), so several open tabs don't publish twice.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useQueryClient } from "@tanstack/react-query";
import { Camera, Coffee, Loader2, MonitorUp, Moon, ShieldCheck } from "lucide-react";
import { createLocalScreenTracks, createLocalVideoTrack, Room, ScreenSharePresets, VideoPresets, type LocalTrack } from "livekit-client";
import { toast } from "sonner";
import { api, errorMessage } from "@/lib/api";
import { cn } from "@/lib/format";
import { useMonitorConfig, type MonitorConfig } from "@/lib/hr";

const HEARTBEAT_MS = 30_000;
const FACE_EVERY_MS = 10_000;
const MP_VERSION = "1.3.0";

const live = (t: LocalTrack | null) => !!t && t.mediaStreamTrack.readyState === "live";

function chime() {
  try {
    const ctx = new AudioContext();
    [880, 660].forEach((f, i) => {
      const o = ctx.createOscillator();
      const g = ctx.createGain();
      o.frequency.value = f;
      g.gain.setValueAtTime(0.0001, ctx.currentTime + i * 0.22);
      g.gain.exponentialRampToValueAtTime(0.25, ctx.currentTime + i * 0.22 + 0.02);
      g.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + i * 0.22 + 0.2);
      o.connect(g).connect(ctx.destination);
      o.start(ctx.currentTime + i * 0.22);
      o.stop(ctx.currentTime + i * 0.22 + 0.22);
    });
    setTimeout(() => ctx.close(), 800);
  } catch {
    /* audio blocked until the first click; the banner still shows */
  }
}

function notify(body: string) {
  if ("Notification" in window && Notification.permission === "granted" && document.hidden) {
    try {
      new Notification("Qorvex: sharing stopped", { body, tag: "qorvex-monitor" });
    } catch {
      /* ignore */
    }
  }
}

/** MediaPipe face detector, loaded once on first use. Null if it can't load (offline, blocked CDN). */
let detectorPromise: Promise<{ detect: (v: HTMLVideoElement) => boolean } | null> | null = null;
function faceDetector() {
  detectorPromise ??= (async () => {
    try {
      const { FaceDetector, FilesetResolver } = await import("@mediapipe/tasks-vision");
      const files = await FilesetResolver.forVisionTasks(`https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@${MP_VERSION}/wasm`);
      const det = await FaceDetector.createFromOptions(files, {
        baseOptions: { modelAssetPath: "https://storage.googleapis.com/mediapipe-models/face_detector/blaze_face_short_range/float16/1/blaze_face_short_range.tflite" },
        runningMode: "VIDEO",
        minDetectionConfidence: 0.5,
      });
      return { detect: (v: HTMLVideoElement) => v.readyState >= 2 && det.detectForVideo(v, performance.now()).detections.length > 0 };
    } catch (e) {
      console.warn("Face detection unavailable, using keyboard/mouse only", e);
      return null;
    }
  })();
  return detectorPromise;
}

export function MonitoringAgent({ enabled }: { enabled: boolean }) {
  const qc = useQueryClient();
  const cfgQ = useMonitorConfig(enabled);
  const cfg = cfgQ.data;
  const shouldStream = !!cfg?.should_stream;
  const needCam = shouldStream && !!cfg?.policy.camera;
  const needScr = shouldStream && !!cfg?.policy.screen;

  const [leader, setLeader] = useState(false);
  const [cam, setCam] = useState<LocalTrack | null>(null);
  const [scr, setScr] = useState<LocalTrack | null>(null);
  const [, bump] = useState(0);
  const [connected, setConnected] = useState(false);
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const roomRef = useRef<Room | null>(null);
  const published = useRef(new Set<LocalTrack>());
  const tracks = useRef({ cam, scr });
  tracks.current = { cam, scr };

  const camOk = !needCam || live(cam);
  const scrOk = !needScr || live(scr);
  const missing = shouldStream && leader && (!camOk || !scrOk);

  const setCfg = useCallback((c: MonitorConfig) => qc.setQueryData(["hr", "monitor-config"], c), [qc]);

  // ---- heartbeat (any tab, while checked in)
  useEffect(() => {
    if (!enabled || !cfg?.checked_in) return;
    const beat = () =>
      api
        .post<MonitorConfig>("/api/hr/monitoring/heartbeat", { camera: live(tracks.current.cam), screen: live(tracks.current.scr), visible: !document.hidden })
        .then((r) => setCfg(r.data))
        .catch(() => undefined);
    beat();
    const t = setInterval(beat, HEARTBEAT_MS);
    return () => clearInterval(t);
  }, [enabled, cfg?.checked_in, setCfg]);

  // ---- one capturing tab (Web Locks); falls back to "this tab" where unsupported
  useEffect(() => {
    if (!shouldStream) return;
    if (!("locks" in navigator)) {
      setLeader(true);
      return () => setLeader(false);
    }
    const ctrl = new AbortController();
    let release: (() => void) | undefined;
    navigator.locks
      .request("qorvex-monitor", { signal: ctrl.signal }, () => new Promise<void>((res) => { release = res; setLeader(true); }))
      .catch(() => undefined);
    return () => {
      ctrl.abort();
      release?.();
      setLeader(false);
    };
  }, [shouldStream]);

  // ---- stop everything when streaming is no longer needed
  useEffect(() => {
    if (shouldStream && leader) return;
    for (const t of [tracks.current.cam, tracks.current.scr]) t?.stop();
    setCam(null);
    setScr(null);
  }, [shouldStream, leader]);

  // ---- LiveKit room
  useEffect(() => {
    if (!leader || !shouldStream) return;
    let cancelled = false;
    const room = new Room({ adaptiveStream: false, dynacast: true });
    (async () => {
      try {
        // let quick mount/unmount churn (StrictMode, lock hand-off) settle so we don't join twice with one identity
        await new Promise((r) => setTimeout(r, 400));
        if (cancelled) return;
        const { data } = await api.post<{ token: string; url: string }>("/api/hr/monitoring/token", { mode: "publish" });
        if (cancelled) return;
        await room.connect(data.url, data.token);
        if (cancelled) return room.disconnect();
        roomRef.current = room;
        published.current = new Set();
        setConnected(true);
      } catch (e) {
        if (!cancelled) setError(`Couldn't connect to the monitoring server: ${errorMessage(e)}`);
      }
    })();
    return () => {
      cancelled = true;
      room.disconnect();
      roomRef.current = null;
      setConnected(false);
    };
  }, [leader, shouldStream]);

  // ---- publish whatever is live
  useEffect(() => {
    const room = roomRef.current;
    if (!room || !connected) return;
    for (const t of [cam, scr]) {
      if (t && live(t) && !published.current.has(t)) {
        published.current.add(t);
        room.localParticipant.publishTrack(t).catch((e) => {
          published.current.delete(t);
          setError(`Couldn't send your ${t === cam ? "camera" : "screen"}: ${errorMessage(e)}`);
        });
      }
    }
  }, [connected, cam, scr]);

  const watchEnd = useCallback(
    (t: LocalTrack, what: "camera" | "screen") => {
      t.mediaStreamTrack.addEventListener("ended", () => {
        const room = roomRef.current;
        if (room && published.current.has(t)) room.localParticipant.unpublishTrack(t).catch(() => undefined);
        published.current.delete(t);
        bump((n) => n + 1);
        api.post("/api/hr/monitoring/screen-event", { kind: "stopped", what }).catch(() => undefined);
        chime();
      });
    },
    [],
  );

  async function start() {
    setStarting(true);
    setError(null);
    if ("Notification" in window && Notification.permission === "default") Notification.requestPermission().catch(() => undefined);
    try {
      if (needCam && !live(cam)) {
        const t = await createLocalVideoTrack({ resolution: VideoPresets.h360.resolution });
        watchEnd(t, "camera");
        setCam(t);
      }
      if (needScr && !live(scr)) {
        const ts = await createLocalScreenTracks({
          audio: false,
          video: { displaySurface: "monitor" },
          resolution: ScreenSharePresets.h720fps5.resolution,
          selfBrowserSurface: "exclude",
          surfaceSwitching: "exclude",
        });
        const v = ts.find((t) => t.kind === "video");
        const surface = (v?.mediaStreamTrack.getSettings() as MediaTrackSettings & { displaySurface?: string })?.displaySurface;
        if (!v || (surface && surface !== "monitor")) {
          ts.forEach((t) => t.stop());
          throw new Error("Please pick “Entire screen”, not a window or a tab.");
        }
        watchEnd(v, "screen");
        setScr(v);
      }
      api.post("/api/hr/monitoring/screen-event", { kind: "resumed", what: "both" }).catch(() => undefined);
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      setError(/denied|NotAllowed/i.test(msg) ? "Permission was refused. Allow camera and screen sharing to keep working." : msg);
    } finally {
      setStarting(false);
    }
  }

  // ---- alerts while something is off
  useEffect(() => {
    if (!missing || !cfg) return;
    const t = setInterval(() => {
      chime();
      notify(!scrOk ? "Share your entire screen again to keep working." : "Turn your camera back on to keep working.");
    }, cfg.screen_alert_sec * 1000);
    return () => clearInterval(t);
  }, [missing, cfg, scrOk]);

  // ---- presence: face on camera or keyboard/mouse; long silence = an away window
  useEffect(() => {
    if (!leader || !shouldStream || !cfg) return;
    const limit = cfg.idle_notice_min * 60_000;
    let lastSeen = Date.now();
    let awaySince: number | null = null;
    const seen = () => {
      const now = Date.now();
      if (awaySince) {
        api.post("/api/hr/monitoring/presence-event", { away_from: new Date(awaySince).toISOString(), away_to: new Date(now).toISOString() }).catch(() => undefined);
        toast.message("Welcome back", { description: "The time you were away has been noted." });
        awaySince = null;
      }
      lastSeen = now;
    };
    let lastInput = 0;
    const onInput = () => {
      const n = Date.now();
      if (n - lastInput > 2000) {
        lastInput = n;
        seen();
      }
    };
    const evs = ["mousemove", "keydown", "mousedown", "wheel", "touchstart"] as const;
    evs.forEach((e) => window.addEventListener(e, onInput, { passive: true }));

    const video = document.createElement("video");
    video.muted = true;
    video.playsInline = true;
    const camTrack = tracks.current.cam;
    if (camTrack && live(camTrack)) {
      video.srcObject = new MediaStream([camTrack.mediaStreamTrack]);
      video.play().catch(() => undefined);
    }
    const t = setInterval(async () => {
      if (video.srcObject) {
        const det = await faceDetector();
        try {
          if (det?.detect(video)) seen();
        } catch {
          /* a frame can fail while the camera restarts */
        }
      }
      if (!awaySince && Date.now() - lastSeen > limit) awaySince = lastSeen;
    }, FACE_EVERY_MS);
    return () => {
      clearInterval(t);
      evs.forEach((e) => window.removeEventListener(e, onInput));
      video.srcObject = null;
      if (awaySince) api.post("/api/hr/monitoring/presence-event", { away_from: new Date(awaySince).toISOString(), away_to: new Date().toISOString() }).catch(() => undefined);
    };
  }, [leader, shouldStream, cfg, cam]);

  async function pause(status: "break" | "offline") {
    try {
      await api.post("/api/hr/attendance/presence", { status });
      qc.invalidateQueries({ queryKey: ["hr"] });
      toast.success(status === "break" ? "Break started. Sharing is paused." : "Marked as stepped away. Sharing is paused.");
    } catch (e) {
      toast.error(errorMessage(e));
    }
  }

  if (!enabled || !shouldStream) return null;

  const chip = (
    <span
      className={cn("hidden items-center gap-1.5 rounded-full px-2.5 py-1 text-[11px] font-bold sm:inline-flex", missing ? "bg-rose-50 text-rose-700" : "bg-rose-600 text-white")}
      title={leader ? (missing ? "Sharing is off" : "Your camera and screen are being shared with your manager") : "Being shared from another tab"}
    >
      <span className={cn("size-1.5 rounded-full", missing ? "bg-rose-500" : "animate-pulse bg-white")} />
      {missing ? "Not sharing" : "Live"}
    </span>
  );

  return (
    <>
      {chip}
      {missing && createPortal(
        <div className="fixed inset-0 z-[60] grid place-items-center bg-stone-950/80 p-4 backdrop-blur-sm">
          <div className="w-full max-w-md rounded-2xl bg-white p-6 shadow-pop" role="alertdialog" aria-label="Sharing required">
            <div className="mb-4 flex items-center gap-3">
              <span className="grid size-11 place-items-center rounded-xl bg-rose-50 text-rose-600"><ShieldCheck className="size-6" /></span>
              <div>
                <h2 className="text-lg font-bold text-stone-900">Turn on sharing to keep working</h2>
                <p className="text-sm text-stone-500">Your company monitors work hours. Your manager can see what you share.</p>
              </div>
            </div>
            <ul className="mb-4 space-y-2 text-sm">
              {needScr && (
                <li className="flex items-center gap-2.5 rounded-xl border border-stone-200 px-3 py-2.5">
                  <MonitorUp className="size-4 text-stone-500" />
                  <span className="flex-1">Entire screen</span>
                  <span className={cn("text-xs font-semibold", scrOk ? "text-emerald-600" : "text-rose-600")}>{scrOk ? "Sharing" : "Off"}</span>
                </li>
              )}
              {needCam && (
                <li className="flex items-center gap-2.5 rounded-xl border border-stone-200 px-3 py-2.5">
                  <Camera className="size-4 text-stone-500" />
                  <span className="flex-1">Camera</span>
                  <span className={cn("text-xs font-semibold", camOk ? "text-emerald-600" : "text-rose-600")}>{camOk ? "On" : "Off"}</span>
                </li>
              )}
            </ul>
            {needScr && !scrOk && <p className="mb-3 text-xs text-stone-500">In the next window choose <b>Entire screen</b>, not a window or a tab.</p>}
            {error && <p className="mb-3 rounded-lg bg-rose-50 px-3 py-2 text-xs text-rose-700">{error}</p>}
            <button className="btn-primary w-full justify-center" onClick={start} disabled={starting}>
              {starting ? <Loader2 className="size-4 animate-spin" /> : <MonitorUp className="size-4" />} Start sharing
            </button>
            <div className="mt-3 grid grid-cols-2 gap-2">
              <button className="btn-outline justify-center text-sm" onClick={() => pause("break")}><Coffee className="size-4" /> Take a break</button>
              <button className="btn-outline justify-center text-sm" onClick={() => pause("offline")}><Moon className="size-4" /> Step away</button>
            </div>
          </div>
        </div>,
        document.body,
      )}
    </>
  );
}
