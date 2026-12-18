import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";

const reduced = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;

/**
 * App-wide motion: tiles tilt toward the pointer with a soft glare, and buttons ripple where they are pressed.
 * Works by delegation, so no page needs to opt in.
 */
export function MotionFx() {
  useEffect(() => {
    if (reduced()) return;
    let tilted: HTMLElement | null = null;
    let frame = 0;

    const reset = (el: HTMLElement) => {
      el.classList.remove("is-tilting");
      el.style.removeProperty("--rx");
      el.style.removeProperty("--ry");
    };
    const onMove = (e: PointerEvent) => {
      if (e.pointerType !== "mouse") return;
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        const el = (e.target as Element | null)?.closest<HTMLElement>(".stat-tile, .tilt3d") ?? null;
        if (tilted && tilted !== el) reset(tilted);
        tilted = el;
        if (!el) return;
        const r = el.getBoundingClientRect();
        const x = (e.clientX - r.left) / r.width;
        const y = (e.clientY - r.top) / r.height;
        el.classList.add("is-tilting");
        el.style.setProperty("--rx", `${((0.5 - y) * 9).toFixed(2)}deg`);
        el.style.setProperty("--ry", `${((x - 0.5) * 11).toFixed(2)}deg`);
        el.style.setProperty("--mx", `${(x * 100).toFixed(1)}%`);
        el.style.setProperty("--my", `${(y * 100).toFixed(1)}%`);
      });
    };
    const onLeave = () => { if (tilted) reset(tilted); tilted = null; };

    const onDown = (e: PointerEvent) => {
      const btn = (e.target as Element | null)?.closest<HTMLElement>("button, a");
      if (!btn || !/\bbtn/.test(btn.className) || (btn as HTMLButtonElement).disabled) return;
      if (getComputedStyle(btn).position === "static") btn.style.position = "relative";
      const r = btn.getBoundingClientRect();
      const size = Math.max(r.width, r.height) * 2.2;
      const wrap = document.createElement("span");
      wrap.className = "fx-ripple-wrap";
      const dot = document.createElement("span");
      dot.className = "fx-ripple";
      dot.style.cssText = `width:${size}px;height:${size}px;left:${e.clientX - r.left - size / 2}px;top:${e.clientY - r.top - size / 2}px`;
      wrap.appendChild(dot);
      btn.appendChild(wrap);
      setTimeout(() => wrap.remove(), 700);
    };

    document.addEventListener("pointermove", onMove, { passive: true });
    document.addEventListener("pointerleave", onLeave);
    document.addEventListener("pointerdown", onDown, { passive: true });
    return () => {
      cancelAnimationFrame(frame);
      document.removeEventListener("pointermove", onMove);
      document.removeEventListener("pointerleave", onLeave);
      document.removeEventListener("pointerdown", onDown);
    };
  }, []);
  return null;
}

/** Soft drifting colour behind every page. */
export function Aurora() {
  return (
    <div aria-hidden className="fx-aurora print:hidden">
      <span /><span /><span />
    </div>
  );
}

/** Position of the active item inside a row, so one marker can glide between items. */
export function useGlide(ref: RefObject<HTMLElement | null>, selector: string, key: unknown) {
  const [box, setBox] = useState<{ left: number; width: number } | null>(null);
  useLayoutEffect(() => {
    const host = ref.current;
    if (!host) return;
    const measure = () => {
      const el = host.querySelector<HTMLElement>(selector);
      setBox(el ? { left: el.offsetLeft, width: el.offsetWidth } : null);
    };
    measure();
    document.fonts?.ready.then(measure);
    const ro = new ResizeObserver(measure);
    ro.observe(host);
    // items change size too (a badge loads in), which moves their neighbours
    Array.from(host.children).forEach((c) => ro.observe(c));
    return () => ro.disconnect();
  }, [ref, selector, key]);
  return box;
}

/** Counts a number up from zero when it first shows, keeping any text around it ("₹127 Cr", "4h 58m"). */
export function CountUp({ value }: { value: string | number }) {
  const text = String(value);
  const m = /-?\d[\d,]*(\.\d+)?/.exec(text);
  const [shown, setShown] = useState(text);
  const settled = useRef(false);

  useEffect(() => {
    if (!m || reduced()) { setShown(text); return; }
    if (settled.current) { setShown(text); return; }
    const raw = m[0];
    const target = parseFloat(raw.replace(/,/g, ""));
    const decimals = m[1] ? m[1].length - 1 : 0;
    const commas = raw.includes(",");
    const fmt = (n: number) => {
      const s = n.toFixed(decimals);
      return commas ? Number(s).toLocaleString("en-IN", { minimumFractionDigits: decimals, maximumFractionDigits: decimals }) : s;
    };
    const start = performance.now();
    const dur = 1100;
    let id = 0;
    const tick = (t: number) => {
      const p = Math.min(1, (t - start) / dur);
      const eased = 1 - Math.pow(2, -10 * p);
      setShown(text.slice(0, m.index) + fmt(target * (p >= 1 ? 1 : eased)) + text.slice(m.index + raw.length));
      if (p < 1) id = requestAnimationFrame(tick);
      else settled.current = true;
    };
    id = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [text]);

  return <>{shown}</>;
}
