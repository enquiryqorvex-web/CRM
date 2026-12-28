/* Live Call Coach, real-time mode: stream the laptop mic to the server (which relays it to Sarvam) and read the
   AI coach's advice word by word. Used by LiveCallCoach when /api/ai/status says live_streaming is on. */
import { TOKEN_KEY } from "@/lib/api";

const BASE = import.meta.env.VITE_API_URL ?? "";

function token() {
  try {
    return localStorage.getItem(TOKEN_KEY) ?? "";
  } catch {
    return "";
  }
}

/** ws(s)://… address for an API path, following VITE_API_URL when the API is on another host. */
function wsUrl(path: string) {
  const origin = BASE ? new URL(BASE, window.location.href) : window.location;
  return `${origin.protocol === "https:" ? "wss:" : "ws:"}//${origin.host}${path}`;
}

// Runs in the audio thread: float samples at 16 kHz -> 16-bit PCM, posted every 100 ms (1600 samples = 3200 bytes).
const WORKLET = `
class Pcm16 extends AudioWorkletProcessor {
  constructor() { super(); this.buf = new Int16Array(1600); this.n = 0; }
  process(inputs) {
    const ch = inputs[0] && inputs[0][0];
    if (ch) for (let i = 0; i < ch.length; i++) {
      const s = Math.max(-1, Math.min(1, ch[i]));
      this.buf[this.n++] = s < 0 ? s * 0x8000 : s * 0x7fff;
      if (this.n === 1600) { this.port.postMessage(this.buf.buffer, [this.buf.buffer]); this.buf = new Int16Array(1600); this.n = 0; }
    }
    return true;
  }
}
registerProcessor("pcm16", Pcm16);`;

export type StreamEvent =
  | { type: "ready" }
  | { type: "partial" | "final"; idx: number; text: string }
  | { type: "speech_start" | "speech_end"; idx: number }
  | { type: "error"; code: string; message: string };

export interface LiveStream {
  /** Stop sending audio and ask for the last words; closes shortly after. */
  finish(): void;
  /** Close everything now. */
  close(): void;
}

/** Start streaming `mic` (echo cancellation off: we want the phone speaker in it). Throws if the browser can't. */
export async function openLiveStream(leadId: number, language: string, mic: MediaStream, onEvent: (e: StreamEvent) => void): Promise<LiveStream> {
  const ctx = new AudioContext({ sampleRate: 16000 }); // the browser resamples the mic to 16 kHz for us
  const url = URL.createObjectURL(new Blob([WORKLET], { type: "application/javascript" }));
  try {
    await ctx.audioWorklet.addModule(url);
  } finally {
    URL.revokeObjectURL(url);
  }
  const source = ctx.createMediaStreamSource(mic);
  const node = new AudioWorkletNode(ctx, "pcm16");
  source.connect(node);
  node.connect(ctx.destination); // keeps the worklet running; it outputs silence

  const ws = new WebSocket(wsUrl(`/api/leads/${leadId}/live/stream?lang=${encodeURIComponent(language)}`), ["qorvex.auth", token()]);
  ws.binaryType = "arraybuffer";
  let sending = true;
  node.port.onmessage = (e) => {
    if (sending && ws.readyState === WebSocket.OPEN) ws.send(e.data as ArrayBuffer);
  };
  ws.onmessage = (e) => {
    try {
      onEvent(JSON.parse(e.data as string) as StreamEvent);
    } catch {
      /* not JSON: ignore */
    }
  };
  ws.onerror = () => onEvent({ type: "error", code: "socket", message: "Live connection dropped. Check the internet connection." });

  let closed = false;
  const stopAudio = () => {
    sending = false;
    node.port.onmessage = null;
    source.disconnect();
    node.disconnect();
    void ctx.close().catch(() => undefined);
  };
  const close = () => {
    if (closed) return;
    closed = true;
    stopAudio();
    if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) ws.close();
  };
  return {
    finish() {
      stopAudio();
      if (ws.readyState === WebSocket.OPEN) ws.send("end");
      setTimeout(close, 2500); // time for the last sentence to come back
    },
    close,
  };
}

export type CoachEvent = { f: string; v: unknown; partial?: boolean };

/** Ask the coach and get its advice as it is written. Resolves when the stream ends. */
export async function streamCoach(
  leadId: number, transcript: string, language: string, onEvent: (e: CoachEvent) => void, signal?: AbortSignal,
): Promise<void> {
  const res = await fetch(`${BASE}/api/leads/${leadId}/live/coach/stream`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token()}`, "Content-Type": "application/json" },
    body: JSON.stringify({ transcript, language }),
    signal, // a newer sentence cancels this answer
  });
  if (!res.ok || !res.body) {
    let detail = `AI coach error (${res.status})`;
    try {
      const j = await res.json();
      detail = typeof j.detail === "string" ? j.detail : j.detail?.message ?? detail;
    } catch {
      /* keep the generic message */
    }
    const err = new Error(detail) as Error & { status?: number };
    err.status = res.status;
    throw err;
  }
  const reader = res.body.getReader();
  const dec = new TextDecoder();
  let buf = "";
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    let i: number;
    while ((i = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, i).trim();
      buf = buf.slice(i + 1);
      if (line) onEvent(JSON.parse(line) as CoachEvent);
    }
  }
}
