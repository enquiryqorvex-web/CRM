import { useEffect, useRef, useState } from "react";
import * as THREE from "three";
import { LogoMark, PowerO } from "@/components/Logo";
import { cn } from "@/lib/format";

/* Cinematic opening, like a short brand video: a jade warp-speed tunnel, the logo spins in
   through 3D space, Q-O-R-V-E-X flips up letter by letter, "CRM" lands, then the whole frame
   zooms past the viewer to reveal the landing page. ~4 s. Click, Esc or "Skip" ends it. */

const EXIT_AT = 3700; // ms
const DONE_AT = 4400;

function Warp({ className }: { className?: string }) {
  const host = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = host.current;
    if (!el) return;
    let renderer: THREE.WebGLRenderer;
    try {
      renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, powerPreference: "low-power" });
    } catch {
      return; // no WebGL: the CSS part of the intro still plays
    }
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    el.appendChild(renderer.domElement);
    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(70, 1, 0.1, 200);

    // Streaks: each is a short line flying toward the camera.
    const N = 700;
    const pos = new Float32Array(N * 6);
    const col = new Float32Array(N * 6);
    const jade = new THREE.Color(0x00b484);
    const mint = new THREE.Color(0x9be5cb);
    const white = new THREE.Color(0xffffff);
    const z0 = new Float32Array(N);
    const xy = new Float32Array(N * 2);
    for (let i = 0; i < N; i++) {
      const r = 2 + Math.random() * 28;
      const a = Math.random() * Math.PI * 2;
      xy[i * 2] = Math.cos(a) * r;
      xy[i * 2 + 1] = Math.sin(a) * r;
      z0[i] = -Math.random() * 180;
      const c = [jade, mint, white][i % 3];
      for (let k = 0; k < 2; k++) {
        col[i * 6 + k * 3] = c.r * (k ? 0.15 : 1);
        col[i * 6 + k * 3 + 1] = c.g * (k ? 0.15 : 1);
        col[i * 6 + k * 3 + 2] = c.b * (k ? 0.15 : 1);
      }
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.BufferAttribute(pos, 3));
    geo.setAttribute("color", new THREE.BufferAttribute(col, 3));
    const mat = new THREE.LineBasicMaterial({ vertexColors: true, transparent: true, opacity: 0.9, blending: THREE.AdditiveBlending, depthWrite: false });
    scene.add(new THREE.LineSegments(geo, mat));

    const resize = () => {
      const w = el.clientWidth || 1;
      const h = el.clientHeight || 1;
      renderer.setSize(w, h, false);
      renderer.domElement.style.width = "100%";
      renderer.domElement.style.height = "100%";
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
    };
    resize();
    window.addEventListener("resize", resize);

    const clock = new THREE.Clock();
    let frame = 0;
    const z = Float32Array.from(z0);
    const loop = () => {
      frame = requestAnimationFrame(loop);
      const dt = Math.min(clock.getDelta(), 0.05); // getDelta also advances elapsedTime
      const t = clock.elapsedTime;
      // Hyper-speed at first, easing to a slow drift as the logo arrives, then a final burst on exit.
      const speed = t < 1.6 ? 260 - t * 140 : t < EXIT_AT / 1000 ? 30 : 30 + (t - EXIT_AT / 1000) * 600;
      const len = Math.max(0.6, speed * 0.045);
      for (let i = 0; i < N; i++) {
        z[i] += speed * dt;
        if (z[i] > 2) z[i] -= 180;
        const x = xy[i * 2];
        const y = xy[i * 2 + 1];
        pos[i * 6] = x;
        pos[i * 6 + 1] = y;
        pos[i * 6 + 2] = z[i];
        pos[i * 6 + 3] = x;
        pos[i * 6 + 4] = y;
        pos[i * 6 + 5] = z[i] - len;
      }
      geo.attributes.position.needsUpdate = true;
      camera.rotation.z = t * 0.15;
      renderer.render(scene, camera);
    };
    loop();
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener("resize", resize);
      geo.dispose();
      mat.dispose();
      renderer.dispose();
      renderer.domElement.remove();
    };
  }, []);
  return <div ref={host} className={className} aria-hidden="true" />;
}

export function IntroSplash({ onDone }: { onDone: () => void }) {
  const [leaving, setLeaving] = useState(false);
  const done = useRef(false);

  const finish = () => {
    if (done.current) return;
    done.current = true;
    onDone();
  };

  useEffect(() => {
    const a = setTimeout(() => setLeaving(true), EXIT_AT);
    const b = setTimeout(finish, DONE_AT);
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && skip();
    window.addEventListener("keydown", onKey);
    return () => {
      clearTimeout(a);
      clearTimeout(b);
      window.removeEventListener("keydown", onKey);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function skip() {
    setLeaving(true);
    setTimeout(finish, 450);
  }

  const letters = ["Q", "O", "R", "V", "E", "X"];
  return (
    <div
      className={cn("fixed inset-0 z-[100] cursor-pointer overflow-hidden bg-ink-950 text-white", leaving && "[animation:intro-exit_0.7s_cubic-bezier(0.7,0,0.84,0)_forwards]")}
      onClick={skip}
      role="presentation"
    >
      <Warp className="absolute inset-0" />
      <div className="pointer-events-none absolute left-1/2 top-1/2 size-[520px] -translate-x-1/2 -translate-y-1/2 rounded-full bg-brand-500/25 blur-3xl [animation:intro-glow_2.4s_ease-in-out_infinite]" />

      <div className="relative flex h-full flex-col items-center justify-center px-6">
        <div className="[animation:intro-logo_1.3s_cubic-bezier(0.16,1,0.3,1)_0.35s_both] [transform-style:preserve-3d]">
          <LogoMark className="size-24 text-white drop-shadow-[0_0_30px_rgba(0,180,132,0.55)] sm:size-32" />
        </div>

        <h1 className="relative mt-8 flex items-baseline overflow-hidden font-brand text-5xl font-semibold tracking-[0.3em] sm:text-7xl" aria-label="Qorvex CRM">
          {letters.map((l, i) => (
            <span key={l} className="inline-block [animation:intro-letter_0.7s_cubic-bezier(0.16,1,0.3,1)_both]" style={{ animationDelay: `${1250 + i * 90}ms` }}>
              {l === "O" ? <PowerO /> : l}
            </span>
          ))}
          {/* light sweep across the wordmark */}
          <span className="pointer-events-none absolute inset-y-0 left-0 w-1/3 bg-gradient-to-r from-transparent via-white/40 to-transparent [animation:intro-shine_1s_ease-in-out_2.3s_both]" />
        </h1>

        <div className="mt-5 flex items-center gap-3 [animation:intro-up_0.8s_cubic-bezier(0.16,1,0.3,1)_2.05s_both]">
          <span className="h-px w-10 origin-right bg-brand-400/70 [animation:intro-line_0.6s_ease-out_2.2s_both] sm:w-16" />
          <span className="rounded-md bg-brand-500 px-2.5 py-1 text-sm font-extrabold tracking-[0.35em] text-ink-950 sm:text-base">CRM</span>
          <span className="h-px w-10 origin-left bg-brand-400/70 [animation:intro-line_0.6s_ease-out_2.2s_both] sm:w-16" />
        </div>
        <p className="mt-4 text-[11px] font-semibold uppercase tracking-[0.4em] text-stone-400 [animation:intro-up_0.8s_ease-out_2.4s_both] sm:text-xs">
          Sales Intelligence OS
        </p>

        {/* progress bar, like a video timeline */}
        <div className="absolute bottom-10 left-1/2 h-0.5 w-40 -translate-x-1/2 overflow-hidden rounded-full bg-white/10">
          <div className="h-full origin-left bg-brand-400" style={{ animation: `intro-line ${EXIT_AT}ms linear both` }} />
        </div>
      </div>

      <button
        className="absolute bottom-7 right-6 rounded-full border border-white/15 px-3.5 py-1.5 text-xs font-semibold text-stone-300 transition hover:bg-white/10"
        onClick={(e) => {
          e.stopPropagation();
          skip();
        }}
      >
        Skip intro
      </button>
    </div>
  );
}
