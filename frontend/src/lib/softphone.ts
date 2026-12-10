/* Browser dialer. One interface for every calling provider; today only the local demo ("fake") exists.

   What every provider gives the UI:
     - state changes (connecting -> ringing -> connected -> ended)
     - `mixed`: one audio stream with BOTH sides (rep mic + customer), so the Live Coach can listen without a speaker
     - mute / hang up
   Real providers (Exotel / Plivo browser SDKs) will plug in behind the same interface. There the provider records the
   call itself; the demo records it in the browser and uploads it when the call ends. */

export type CallState = "idle" | "connecting" | "ringing" | "connected" | "ended";

export interface CallEnd {
  /** Who hung up. */
  by: "rep" | "customer";
  connectedAt: Date | null;
  durationSec: number;
  /** Demo only: the recorded conversation (real providers record on their side). */
  recording: Blob | null;
}

export interface Softphone {
  readonly state: CallState;
  readonly muted: boolean;
  /** Both sides mixed (rep + customer). Available once connected. */
  readonly mixed: MediaStream | null;
  readonly connectedAt: Date | null;
  call(number: string): Promise<void>;
  setMuted(muted: boolean): void;
  hangup(): void;
  /** Resolves when the call ends (either side). */
  readonly ended: Promise<CallEnd>;
  onChange(cb: () => void): () => void;
}

const DEMO_VOICE = "/demo/customer-call.mp3";
const RING_MS = 5000;

function pickMime(): string | undefined {
  if (typeof MediaRecorder === "undefined") return undefined;
  return ["audio/webm;codecs=opus", "audio/webm", "audio/ogg;codecs=opus"].find((m) => MediaRecorder.isTypeSupported(m));
}

/** Local demo: rings, then a recorded customer voice "answers". The rep talks into their mic/headset. */
export class DemoSoftphone implements Softphone {
  state: CallState = "idle";
  muted = false;
  mixed: MediaStream | null = null;
  connectedAt: Date | null = null;
  readonly ended: Promise<CallEnd>;

  private resolveEnded!: (e: CallEnd) => void;
  private listeners = new Set<() => void>();
  private ctx: AudioContext | null = null;
  private mic: MediaStream | null = null;
  private micGain: GainNode | null = null;
  private ring: { osc: OscillatorNode; gain: GainNode; timer: number } | null = null;
  private voice: HTMLAudioElement | null = null;
  private recorder: MediaRecorder | null = null;
  private chunks: Blob[] = [];
  private answerTimer = 0;

  constructor() {
    this.ended = new Promise((r) => (this.resolveEnded = r));
  }

  onChange(cb: () => void) {
    this.listeners.add(cb);
    return () => void this.listeners.delete(cb);
  }

  private set(state: CallState) {
    this.state = state;
    this.listeners.forEach((l) => l());
  }

  async call(_number: string) {
    if (this.state !== "idle") return;
    // Created inside the click so the browser lets it play sound.
    this.ctx = new AudioContext();
    this.set("connecting");
    try {
      this.mic = await navigator.mediaDevices.getUserMedia({
        // Headset use: echo cancellation on (the customer's voice must not loop back through the mic).
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      });
    } catch (e) {
      this.cleanup();
      this.set("idle");
      throw new Error("Microphone permission was blocked. Allow the mic for this site and try again.", { cause: e });
    }
    if ((this.state as CallState) !== "connecting") {
      // Hung up while the permission prompt was open: release the mic we just got.
      this.mic.getTracks().forEach((t) => t.stop());
      this.mic = null;
      return;
    }
    await this.ctx.resume();
    this.startRingback();
    this.set("ringing");
    this.answerTimer = window.setTimeout(() => void this.answer(), RING_MS);
  }

  /** Indian ring-back tone: 400 Hz, 0.4 s on / 0.2 s off / 0.4 s on / 2 s off. */
  private startRingback() {
    const ctx = this.ctx!;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.frequency.value = 400;
    gain.gain.value = 0;
    osc.connect(gain).connect(ctx.destination);
    osc.start();
    const burst = () => {
      const t = ctx.currentTime;
      gain.gain.setValueAtTime(0.08, t);
      gain.gain.setValueAtTime(0, t + 0.4);
      gain.gain.setValueAtTime(0.08, t + 0.6);
      gain.gain.setValueAtTime(0, t + 1.0);
    };
    burst();
    this.ring = { osc, gain, timer: window.setInterval(burst, 3000) };
  }

  private stopRingback() {
    if (!this.ring) return;
    clearInterval(this.ring.timer);
    this.ring.osc.stop();
    this.ring.osc.disconnect();
    this.ring = null;
  }

  private async answer() {
    if (this.state !== "ringing" || !this.ctx || !this.mic) return;
    this.stopRingback();
    const ctx = this.ctx;
    const mix = ctx.createMediaStreamDestination();

    // Rep side: mic -> (mute gain) -> mix. Not sent to the speakers (no self-echo).
    this.micGain = ctx.createGain();
    this.micGain.gain.value = this.muted ? 0 : 1;
    ctx.createMediaStreamSource(this.mic).connect(this.micGain).connect(mix);

    // Customer side: recorded voice -> rep's headset + mix.
    const voice = new Audio(DEMO_VOICE);
    voice.crossOrigin = "anonymous";
    const src = ctx.createMediaElementSource(voice);
    src.connect(ctx.destination);
    src.connect(mix);
    voice.onended = () => window.setTimeout(() => this.finish("customer"), 1200);
    this.voice = voice;

    this.mixed = mix.stream;
    const mime = pickMime();
    this.recorder = new MediaRecorder(mix.stream, mime ? { mimeType: mime } : undefined);
    this.recorder.ondataavailable = (e) => e.data.size && this.chunks.push(e.data);
    this.recorder.start(1000);
    this.connectedAt = new Date();
    this.set("connected");
    try {
      await voice.play();
    } catch {
      this.finish("customer"); // the demo voice file couldn't play
    }
  }

  setMuted(muted: boolean) {
    this.muted = muted;
    if (this.micGain) this.micGain.gain.value = muted ? 0 : 1;
    this.listeners.forEach((l) => l());
  }

  hangup() {
    this.finish("rep");
  }

  private finish(by: "rep" | "customer") {
    if (this.state === "ended" || this.state === "idle") return;
    clearTimeout(this.answerTimer);
    this.stopRingback();
    this.voice?.pause();
    const connectedAt = this.connectedAt;
    const durationSec = connectedAt ? Math.round((Date.now() - connectedAt.getTime()) / 1000) : 0;
    const rec = this.recorder;
    this.set("ended");
    const done = (recording: Blob | null) => {
      this.cleanup();
      this.resolveEnded({ by, connectedAt, durationSec, recording });
    };
    if (rec && rec.state !== "inactive") {
      rec.onstop = () => done(this.chunks.length ? new Blob(this.chunks, { type: rec.mimeType || "audio/webm" }) : null);
      rec.stop();
    } else {
      done(null);
    }
  }

  private cleanup() {
    this.mic?.getTracks().forEach((t) => t.stop());
    this.mic = null;
    void this.ctx?.close().catch(() => undefined);
    this.ctx = null;
    this.voice = null;
    this.recorder = null;
  }
}

export function createSoftphone(provider: string): Softphone {
  if (provider === "fake") return new DemoSoftphone();
  throw new Error(`Calling provider "${provider}" is not set up in this version.`);
}
