/* Draw (mouse / finger / stylus) or upload a signature. Reports a PNG data URL, or null when empty. */
import { useEffect, useRef, useState } from "react";
import { Eraser, PenLine, Upload } from "lucide-react";
import { cn } from "@/lib/format";

export function SignaturePad({ onChange, className, height = 150 }: { onChange: (dataUrl: string | null) => void; className?: string; height?: number }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const drawing = useRef(false);
  const last = useRef<{ x: number; y: number } | null>(null);
  const [mode, setMode] = useState<"draw" | "upload">("draw");
  const [empty, setEmpty] = useState(true);
  const [upload, setUpload] = useState<string | null>(null);

  // size the canvas to its box (crisp on high-DPI screens)
  useEffect(() => {
    const c = canvas.current;
    if (!c || mode !== "draw") return;
    const fit = () => {
      const ratio = Math.max(window.devicePixelRatio || 1, 1);
      const w = c.offsetWidth || 400;
      c.width = w * ratio;
      c.height = height * ratio;
      const ctx = c.getContext("2d")!;
      ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
      ctx.lineCap = "round";
      ctx.lineJoin = "round";
      ctx.strokeStyle = "#1c1917";
      ctx.lineWidth = 2.4;
      setEmpty(true);
      onChange(null);
    };
    fit();
    window.addEventListener("resize", fit);
    return () => window.removeEventListener("resize", fit);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode, height]);

  const pos = (e: React.PointerEvent) => {
    const r = canvas.current!.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  };
  const down = (e: React.PointerEvent) => {
    e.preventDefault();
    canvas.current!.setPointerCapture(e.pointerId);
    drawing.current = true;
    last.current = pos(e);
    const ctx = canvas.current!.getContext("2d")!;
    ctx.beginPath();
    ctx.arc(last.current.x, last.current.y, 1.1, 0, Math.PI * 2);
    ctx.fillStyle = "#1c1917";
    ctx.fill();
  };
  const move = (e: React.PointerEvent) => {
    if (!drawing.current || !last.current) return;
    const p = pos(e);
    const ctx = canvas.current!.getContext("2d")!;
    ctx.beginPath();
    ctx.moveTo(last.current.x, last.current.y);
    ctx.lineTo(p.x, p.y);
    ctx.stroke();
    last.current = p;
    if (empty) setEmpty(false);
  };
  const up = () => {
    if (!drawing.current) return;
    drawing.current = false;
    last.current = null;
    if (!empty) onChange(canvas.current!.toDataURL("image/png"));
  };
  const clear = () => {
    const c = canvas.current;
    if (c) c.getContext("2d")!.clearRect(0, 0, c.width, c.height);
    setEmpty(true);
    setUpload(null);
    onChange(null);
  };
  const pick = (f: File | undefined) => {
    if (!f) return;
    if (f.size > 2_000_000) return alert("Please pick an image under 2 MB");
    const reader = new FileReader();
    reader.onload = () => {
      setUpload(String(reader.result));
      onChange(String(reader.result));
    };
    reader.readAsDataURL(f);
  };

  return (
    <div className={className}>
      <div className="mb-2 flex items-center gap-1 text-xs">
        {(["draw", "upload"] as const).map((m) => (
          <button
            key={m}
            type="button"
            onClick={() => { setMode(m); setUpload(null); onChange(null); }}
            className={cn("flex items-center gap-1 rounded-lg px-2.5 py-1 font-semibold", mode === m ? "bg-qorvex text-white" : "text-stone-500 hover:bg-stone-100")}
          >
            {m === "draw" ? <PenLine className="size-3.5" /> : <Upload className="size-3.5" />}
            {m === "draw" ? "Draw" : "Upload image"}
          </button>
        ))}
        <button type="button" onClick={clear} className="ml-auto flex items-center gap-1 rounded-lg px-2 py-1 text-stone-500 hover:bg-stone-100">
          <Eraser className="size-3.5" /> Clear
        </button>
      </div>
      {mode === "draw" ? (
        <div className="relative rounded-xl border-2 border-dashed border-stone-300 bg-stone-50">
          <canvas
            ref={canvas}
            style={{ height, touchAction: "none" }}
            className="block w-full cursor-crosshair"
            onPointerDown={down}
            onPointerMove={move}
            onPointerUp={up}
            onPointerCancel={up}
            aria-label="Signature pad"
          />
          {empty && <p className="pointer-events-none absolute inset-0 grid place-items-center text-sm text-stone-400">Sign here with your mouse or finger</p>}
          <div className="pointer-events-none absolute bottom-6 left-6 right-6 border-b border-stone-300" />
        </div>
      ) : (
        <label className="grid cursor-pointer place-items-center rounded-xl border-2 border-dashed border-stone-300 bg-stone-50 p-3" style={{ minHeight: height }}>
          <input type="file" accept="image/png,image/jpeg,image/webp" className="hidden" onChange={(e) => pick(e.target.files?.[0])} />
          {upload ? <img src={upload} alt="Signature" className="max-h-32 object-contain" /> : <span className="text-sm text-stone-400">Click to choose a PNG / JPG of your signature</span>}
        </label>
      )}
    </div>
  );
}
