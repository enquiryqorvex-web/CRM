/* Crisp SVG brand logos for the Integrations module (Meta, Google Sheets, Shopify, JustDial, IndiaMART). */
import { cn } from "@/lib/format";

export function ProviderLogo({ provider, className }: { provider: string; className?: string }) {
  return (
    <span
      className={cn(
        "grid size-12 shrink-0 place-items-center rounded-2xl border border-white/90 bg-white shadow-[0_10px_24px_-10px_rgb(15_16_18/0.22)] ring-1 ring-stone-200/60",
        className,
      )}
    >
      {provider === "meta" ? (
        /* Meta infinity loop */
        <svg viewBox="0 0 36 24" className="size-7" aria-hidden="true">
          <defs>
            <linearGradient id="meta-g" x1="0" y1="0" x2="1" y2="1">
              <stop offset="0%" stopColor="#0081FB" />
              <stop offset="100%" stopColor="#0064E0" />
            </linearGradient>
          </defs>
          <path
            fill="url(#meta-g)"
            d="M10.2 2C5.6 2 2 6.6 2 12.2c0 4.6 2.5 7.8 5.9 7.8 2.4 0 4.3-1.4 6.7-5.3l2.1-3.4c.5-.8 1.1-1.7 1.7-2.6.9 1.4 1.8 2.9 2.6 4.3l1.4 2.3C24.5 18.8 26.2 20 28.5 20c3.3 0 5.5-3.1 5.5-7.8C34 6.6 30.5 2 25.9 2c-2.6 0-4.7 1.6-6.9 5-.4.6-.8 1.2-1.1 1.7-.4-.6-.8-1.2-1.2-1.7C14.6 3.6 12.6 2 10.2 2Zm0 3.4c1.3 0 2.5 1 4 3.3l1.4 2.2-1.6 2.6c-1.9 3-3.2 4.1-4.8 4.1-1.9 0-3.3-1.7-3.3-4.6 0-3.7 1.7-7.6 4.3-7.6Zm15.7 0c2.6 0 4.2 3.8 4.2 7.6 0 2.9-1.3 4.6-3.1 4.6-1.4 0-2.5-.9-4.1-3.5l-1.9-3.1-.7-1.1c1.7-2.9 3.4-4.5 5.6-4.5Z"
          />
        </svg>
      ) : provider === "google_sheets" ? (
        /* Google Sheets document + grid */
        <svg viewBox="0 0 28 36" className="size-7" aria-hidden="true">
          <path fill="#0F9D58" d="M4 0h13l9 9v23a4 4 0 0 1-4 4H4a4 4 0 0 1-4-4V4a4 4 0 0 1 4-4Z" />
          <path fill="#87CEAC" d="M17 0l9 9h-6a3 3 0 0 1-3-3V0Z" />
          <path
            fill="#FFFFFF"
            d="M6.5 16h15v12h-15V16Zm2 2v3h4.5v-3H8.5Zm6.5 0v3h4.5v-3H15Zm-6.5 5v3h4.5v-3H8.5Zm6.5 0v3h4.5v-3H15Z"
          />
        </svg>
      ) : provider === "shopify" ? (
        /* Shopify shopping bag */
        <svg viewBox="0 0 32 36" className="size-7" aria-hidden="true">
          <path
            fill="#95BF47"
            d="M27.3 7.5a.8.8 0 0 0-.8-.7h-3.1c-.4-2.8-2.4-4.8-5.1-4.8-.3 0-.6 0-.9.1C16.7 1.3 15.8.8 14.7.8c-3.1 0-4.9 3.2-5.4 6H6.1a.8.8 0 0 0-.8.7L2.6 31.3a.8.8 0 0 0 .8.9l18.3 3.1 8-2a.8.8 0 0 0 .6-.9L27.3 7.5Z"
          />
          <path fill="#5E8E3E" d="M21.7 35.3l8-2a.8.8 0 0 0 .6-.9L27.3 7.5a.8.8 0 0 0-.8-.7h-3.1c-.2-1.4-.7-2.6-1.5-3.4v31.9Z" />
          <path
            fill="none"
            stroke="#FFFFFF"
            strokeWidth="1.9"
            strokeLinecap="round"
            d="M12.3 8.2c.2-2.2 1.5-3.8 3.2-3.8s3 1.6 3.2 3.8"
          />
          <text x="15.5" y="25" textAnchor="middle" fill="#FFFFFF" fontSize="13" fontWeight="800" fontFamily="sans-serif">
            S
          </text>
        </svg>
      ) : provider === "justdial" ? (
        /* JustDial Jd mark */
        <svg viewBox="0 0 36 36" className="size-7" aria-hidden="true">
          <rect width="36" height="36" rx="9" fill="#FF6B00" />
          <rect x="0" y="27" width="36" height="9" rx="4" fill="#0B4F9C" />
          <text x="18" y="22.5" textAnchor="middle" fill="#FFFFFF" fontSize="16" fontWeight="900" fontFamily="sans-serif">
            Jd
          </text>
        </svg>
      ) : provider === "indiamart" ? (
        /* IndiaMART mark */
        <svg viewBox="0 0 36 36" className="size-7" aria-hidden="true">
          <rect width="36" height="36" rx="9" fill="#E31E24" />
          <circle cx="18" cy="12.5" r="4" fill="#FFFFFF" />
          <path fill="#FFFFFF" d="M10.5 27.5c0-4.2 3.3-7.5 7.5-7.5s7.5 3.3 7.5 7.5h-3.2c0-2.4-1.9-4.3-4.3-4.3s-4.3 1.9-4.3 4.3h-3.2Z" />
        </svg>
      ) : (
        <span className="text-sm font-bold text-stone-700">{provider[0]?.toUpperCase()}</span>
      )}
    </span>
  );
}
