import { useEffect, useRef, useState, type MouseEvent as ReactMouseEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Link } from "react-router";
import { Check, Plus, Settings2, SlidersHorizontal } from "lucide-react";
import { useAuth } from "@/lib/auth";
import { cn } from "@/lib/format";

export interface FieldOption {
  key: string;
  label: string;
}

/** "Edit fields" button: tick which extra fields to show. The basics are always shown. */
export function FieldPicker({
  options,
  selected,
  onChange,
  basics = "Name, Phone, Email, Source, Type",
  align = "right",
  inline = false,
  hint,
  iconOnly = false,
  className,
}: {
  options: FieldOption[];
  selected: string[];
  onChange: (next: string[]) => void;
  basics?: string;
  align?: "left" | "right";
  /** Inside a modal: the list opens in the page flow (full width) instead of floating, so it never gets cut off. */
  inline?: boolean;
  hint?: string;
  /** Small icon button (e.g. in a table header); the list floats over the page so a scrolling table can't cut it off. */
  iconOnly?: boolean;
  className?: string;
}) {
  const { isManager } = useAuth();
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ top: number; right: number } | null>(null);

  useEffect(() => {
    if (!open || inline) return;
    const close = (e: MouseEvent) =>
      !box.current?.contains(e.target as Node) && !panel.current?.contains(e.target as Node) && setOpen(false);
    const esc = (e: KeyboardEvent) => e.key === "Escape" && (e.stopPropagation(), setOpen(false));
    const shut = () => setOpen(false);
    document.addEventListener("mousedown", close);
    document.addEventListener("keydown", esc, true);
    if (iconOnly) {
      window.addEventListener("resize", shut);
      window.addEventListener("scroll", shut, true);
    }
    return () => {
      document.removeEventListener("mousedown", close);
      document.removeEventListener("keydown", esc, true);
      window.removeEventListener("resize", shut);
      window.removeEventListener("scroll", shut, true);
    };
  }, [open, inline, iconOnly]);

  // The icon version floats on <body> so table cells can't cover or clip it.
  const float = (node: ReactNode) => (iconOnly ? createPortal(node, document.body) : node);

  const toggleOpen = (e: ReactMouseEvent<HTMLButtonElement>) => {
    if (iconOnly) {
      const r = e.currentTarget.getBoundingClientRect();
      setPos({ top: r.bottom + 6, right: window.innerWidth - r.right });
    }
    setOpen((o) => !o);
  };

  const toggle = (k: string) => onChange(selected.includes(k) ? selected.filter((x) => x !== k) : [...selected, k]);
  const count = selected.filter((k) => options.some((o) => o.key === k)).length;

  return (
    <div ref={box} className={cn("relative", className)}>
      <div className={cn(inline && "flex items-center justify-between gap-3")}>
        {inline && hint && <p className="text-xs text-stone-500">{hint}</p>}
        {iconOnly ? (
          <button
            type="button"
            className={cn(
              "rounded-lg p-2 text-stone-500 transition hover:bg-white hover:text-brand-700 hover:shadow-card",
              open && "bg-white text-brand-700 shadow-card",
            )}
            onClick={toggleOpen}
            aria-expanded={open}
            aria-label="Edit fields"
            title="Edit fields"
          >
            <SlidersHorizontal className="size-4" />
          </button>
        ) : (
          <button type="button" className="btn-outline shrink-0 px-3 py-1.5 text-xs" onClick={toggleOpen} aria-expanded={open}>
            <Settings2 className="size-3.5" /> {inline && open ? "Done" : "Edit fields"}
          </button>
        )}
      </div>
      {open && float(
        <div
          ref={panel}
          className={cn(
            "animate-fade-in rounded-xl border border-stone-200 bg-white p-2",
            inline ? "mt-3 bg-stone-50/60" : iconOnly ? "fixed z-50 w-72 text-left normal-case tracking-normal font-normal shadow-pop" : "absolute z-40 mt-2 w-72 shadow-pop",
            !inline && !iconOnly && (align === "right" ? "right-0" : "left-0"),
          )}
          style={iconOnly && pos ? { top: pos.top, right: pos.right } : undefined}
        >
          <p className="px-2 pb-2 pt-1 text-[11px] text-stone-500">
            Always shown: <b className="font-semibold text-stone-700">{basics}</b>
          </p>
          <div className={cn("border-t border-stone-100 pt-1", inline ? "grid gap-x-2 sm:grid-cols-2 lg:grid-cols-3" : "max-h-72 overflow-y-auto")}>
            {options.length === 0 && <p className="px-2 py-3 text-xs text-stone-500">No other fields.</p>}
            {options.map((o) => {
              const on = selected.includes(o.key);
              return (
                <button
                  key={o.key}
                  type="button"
                  role="menuitemcheckbox"
                  aria-checked={on}
                  onClick={() => toggle(o.key)}
                  className="flex w-full items-center gap-2.5 rounded-lg px-2 py-2 text-left text-sm text-stone-700 hover:bg-stone-50"
                >
                  <span className={cn("grid size-4 shrink-0 place-items-center rounded border", on ? "border-brand-600 bg-brand-600 text-white" : "border-stone-300")}>
                    {on && <Check className="size-3" strokeWidth={3} />}
                  </span>
                  {o.label}
                </button>
              );
            })}
          </div>
          <div className="mt-1 flex items-center justify-between border-t border-stone-100 px-2 pt-2">
            {count > 0 ? (
              <button type="button" className="text-xs font-semibold text-stone-500 hover:text-stone-800" onClick={() => onChange([])}>
                Show basics only
              </button>
            ) : (
              <span />
            )}
            {isManager && (
              <Link to="/settings/lead-fields" className="inline-flex items-center gap-1 text-xs font-semibold text-brand-700 hover:underline">
                <Plus className="size-3.5" /> New business field
              </Link>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
