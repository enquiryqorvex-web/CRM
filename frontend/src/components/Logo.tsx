import { cn } from "@/lib/format";

// Vector paths traced from the official Qorvex logo. The ink arcs use currentColor so the
// mark works on light (ink) and dark (white) surfaces; the arc of motion is always jade.
const VIEWBOX = "64.8 48.4 70.5 70.5";
const INK = "M113.1 98.3L112.5 98.3L112.1 97.7L112.0 96.6L112.2 95.6L113.0 94.4L115.6 91.6L117.6 88.6L118.8 85.8L119.5 82.4L119.7 79.4L119.4 76.9L118.7 73.8L117.8 71.4L116.7 69.4L115.6 67.7L113.8 65.5L111.5 63.4L108.3 61.2L103.9 59.2L99.7 58.3L97.1 58.1L94.3 58.1L89.8 58.8L88.8 58.7L87.9 58.4L87.0 57.7L86.3 56.8L85.9 56.0L85.8 55.0L85.9 54.0L86.2 53.2L86.9 52.4L87.7 51.8L90.0 51.0L96.4 50.5L102.8 51.1L107.0 52.3L111.5 54.3L114.7 56.3L117.3 58.3L120.9 62.1L123.7 66.3L124.5 68.3L123.1 70.7L122.6 72.5L122.6 73.7L123.1 78.4L123.1 80.9L122.8 84.6L121.8 88.0L120.6 90.5L118.6 93.6L115.7 96.6L113.1 98.3ZM71.5 97.9L69.9 97.7L68.4 96.6L67.9 95.6L67.1 92.9L66.8 88.6L66.8 85.5L67.1 82.0L68.1 77.8L70.1 72.8L72.4 69.1L75.4 65.4L77.7 63.3L80.4 61.2L82.3 60.0L84.3 59.2L85.0 59.3L87.2 60.7L88.5 61.0L90.0 61.1L94.0 60.5L96.9 60.5L98.9 60.6L101.9 61.1L105.0 62.2L108.6 64.1L111.6 66.6L114.1 69.6L114.6 70.6L114.3 71.3L113.4 71.6L112.1 71.5L110.7 70.7L108.0 68.2L105.2 66.3L102.7 65.1L98.5 64.1L95.7 64.0L92.4 64.3L89.1 65.3L85.0 67.3L82.2 69.4L79.9 71.7L78.1 74.3L76.2 77.9L75.1 81.0L74.3 86.0L74.3 88.9L74.9 93.2L74.8 95.2L74.4 96.1L73.5 97.1L72.5 97.7L71.5 97.9ZM106.9 116.9L101.2 116.9L98.3 116.6L94.9 115.8L92.1 114.9L87.4 112.7L83.4 109.8L80.7 107.3L78.1 104.2L75.6 100.0L75.5 98.9L76.8 96.7L77.2 95.0L76.7 86.4L77.1 82.6L78.1 79.3L79.3 76.7L81.4 73.7L83.8 71.1L86.4 69.2L87.2 69.2L87.7 69.6L87.9 70.6L87.7 71.7L86.7 73.3L83.8 76.4L82.3 78.7L81.1 81.5L80.4 84.9L80.2 87.5L80.3 89.8L81.1 93.5L81.7 95.4L81.0 97.5L80.7 99.1L81.2 102.0L82.6 104.2L84.1 105.7L84.8 106.1L85.7 106.0L87.2 105.0L88.8 104.9L90.0 105.2L92.4 106.7L94.8 107.7L98.8 108.8L103.3 109.4L110.8 108.7L112.2 109.0L113.5 110.6L114.0 111.6L114.1 113.0L113.6 114.5L112.7 115.4L111.9 115.8L109.4 116.6L106.9 116.9Z";
const JADE = "M113.7 108.9L113.0 109.0L112.3 108.8L109.8 107.0L108.2 106.4L106.9 106.4L103.7 106.7L101.0 106.6L96.7 105.8L93.5 104.7L92.7 104.8L90.8 105.3L87.2 104.4L85.3 103.4L84.3 102.4L83.2 100.1L83.2 98.7L84.1 97.0L84.9 96.3L86.1 96.1L88.4 96.3L89.5 96.9L92.3 99.6L95.1 101.3L100.0 103.1L102.7 103.5L106.3 103.3L108.9 102.5L110.9 102.1L115.4 99.9L119.2 96.6L120.9 94.4L123.1 90.4L125.1 85.4L125.4 84.1L125.5 82.4L125.5 77.1L125.2 73.4L125.6 71.7L126.3 70.7L127.3 70.1L128.7 69.9L129.9 70.1L131.3 71.1L132.2 72.7L133.3 79.4L133.2 81.8L132.0 88.8L131.4 90.8L130.4 92.7L129.6 94.9L128.4 96.5L127.4 98.5L123.5 103.1L120.1 105.7L117.8 107.2L113.7 108.9Z";

export function LogoMark({ className }: { className?: string }) {
  return (
    <svg viewBox={VIEWBOX} className={cn("size-8 text-ink-950", className)} aria-hidden="true">
      <path fill="currentColor" d={INK} />
      <path fill="#00b484" d={JADE} />
    </svg>
  );
}

/** The "O" in QORVEX is a power button: an open ring with a jade bar. */
export function PowerO() {
  return (
    // Tight viewBox so the ring's outer edge equals the cap height; sits on the baseline like a letter.
    <svg viewBox="1.9 1.9 20.2 20.2" className="mr-[0.28em] inline-block h-[0.72em] w-[0.72em] self-baseline" aria-hidden="true">
      <path d="M7.6 5.3A8.6 8.6 0 1 0 16.4 5.3" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" />
      <path d="M12 3.4v6.4" fill="none" stroke="#00b484" strokeWidth="2.1" strokeLinecap="round" />
    </svg>
  );
}

export function Wordmark({ className }: { className?: string }) {
  return (
    <span className={cn("inline-flex items-baseline font-brand font-semibold tracking-[0.28em]", className)} aria-label="Qorvex">
      Q<PowerO />RVEX
    </span>
  );
}

export function Logo({ className, sub = true }: { className?: string; sub?: boolean }) {
  return (
    <span className={cn("flex items-center gap-2.5", className)}>
      <LogoMark className="size-9 text-current" />
      <span className="leading-none">
        <Wordmark className="text-[17px]" />
        {sub && <span className="mt-1 block text-[9.5px] font-semibold uppercase tracking-[0.22em] opacity-55">Sales Intelligence</span>}
      </span>
    </span>
  );
}
