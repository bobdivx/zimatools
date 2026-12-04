import { useEffect, useState } from "preact/hooks";
import { t } from "../lib/i18n";
import { AnimatedNumber } from "./ui";

/** Ouverture de l'anneau (en bas), comme les jauges ZimaOS : arc de 270°. */
const SWEEP = 270;
const START = 135; // degrés, 0 = 3 h, sens horaire

export type Tone = "accent" | "ok" | "warn" | "bad";

export function toneFor(pct: number, warn = 78, bad = 92): Tone {
  if (pct >= bad) return "bad";
  if (pct >= warn) return "warn";
  return "accent";
}

const STOPS: Record<Tone, [string, string]> = {
  accent: ["#2f6bff", "#7fb0ff"],
  ok: ["#10b981", "#6ee7b7"],
  warn: ["#f59e0b", "#ffd166"],
  bad: ["#ef4444", "#fda4a4"],
};

function polar(cx: number, cy: number, r: number, deg: number) {
  const a = (deg * Math.PI) / 180;
  return [cx + r * Math.cos(a), cy + r * Math.sin(a)];
}

function arcPath(r: number) {
  const [x1, y1] = polar(100, 100, r, START);
  const [x2, y2] = polar(100, 100, r, START + SWEEP);
  return `M ${x1.toFixed(2)} ${y1.toFixed(2)} A ${r} ${r} 0 1 1 ${x2.toFixed(2)} ${y2.toFixed(2)}`;
}

let uid = 0;

interface RingProps {
  pct: number | null | undefined;
  label: string;
  /** texte sous le libellé (ex. "6,2 / 12 Go") */
  sub?: string;
  /** seuils d'alerte : graduations sur l'anneau + couleur */
  warnAt?: number;
  badAt?: number;
  /** anneau intérieur secondaire (ex. VRAM réservée) */
  inner?: number | null;
  size?: "md" | "lg";
  tone?: Tone;
}

/** Jauge anneau 270° lisible : valeur au centre, graduations de seuil, couleur selon le niveau. */
export function Ring({ pct, label, sub, warnAt = 78, badAt = 92, inner, size = "md", tone }: RingProps) {
  const [mounted, setMounted] = useState(false);
  const [id] = useState(() => `rg${++uid}`);
  useEffect(() => {
    const h = requestAnimationFrame(() => setMounted(true));
    return () => cancelAnimationFrame(h);
  }, []);
  const known = typeof pct === "number" && Number.isFinite(pct);
  const v = known ? Math.max(0, Math.min(100, pct as number)) : 0;
  const tn = tone || toneFor(v, warnAt, badAt);
  const [c1, c2] = STOPS[tn];
  const R1 = 84;
  const R2 = 66;
  const L1 = (2 * Math.PI * R1 * SWEEP) / 360;
  const L2 = (2 * Math.PI * R2 * SWEEP) / 360;
  const shown = mounted ? v : 0;
  const innerV = mounted && typeof inner === "number" ? Math.max(0, Math.min(100, inner)) : 0;
  const ticks = [warnAt, badAt].filter((x) => x > 0 && x < 100);
  return (
    <div class={`zring ${size === "lg" ? "lg" : ""}`} role="img" aria-label={`${label} ${known ? Math.round(v) + " %" : "—"}`}>
      <svg viewBox="0 0 200 200">
        <defs>
          <linearGradient id={id} x1="0" y1="1" x2="1" y2="0">
            <stop offset="0" stop-color={c1} />
            <stop offset="1" stop-color={c2} />
          </linearGradient>
        </defs>
        <path class="r-track" d={arcPath(R1)} stroke-width="14" />
        <path
          class="r-arc"
          d={arcPath(R1)}
          stroke-width="14"
          stroke={`url(#${id})`}
          stroke-dasharray={L1}
          stroke-dashoffset={L1 * (1 - shown / 100)}
          opacity={known ? 1 : 0}
        />
        {ticks.map((tk) => {
          const deg = START + (SWEEP * tk) / 100;
          const [x1, y1] = polar(100, 100, R1 + 11, deg);
          const [x2, y2] = polar(100, 100, R1 + 16, deg);
          return <line key={tk} class="r-tick" x1={x1} y1={y1} x2={x2} y2={y2} stroke-linecap="round" />;
        })}
        {typeof inner === "number" && (
          <>
            <path class="r-track" d={arcPath(R2)} stroke-width="5" />
            <path
              class="r-arc"
              d={arcPath(R2)}
              stroke-width="5"
              stroke="#ffb020"
              stroke-dasharray={L2}
              stroke-dashoffset={L2 * (1 - innerV / 100)}
              opacity={inner > 0 ? 0.95 : 0}
            />
          </>
        )}
      </svg>
      <div class="zring-center">
        <div class={`zring-value ${size === "lg" ? "text-[2.6rem]" : "text-[1.75rem]"}`}>
          <AnimatedNumber value={known ? v : null} />
          {known && <span class="text-[0.5em] muted font-medium ml-0.5">%</span>}
        </div>
        <div class="zring-label">{label}</div>
      </div>
      {sub && <div class="zring-sub num">{sub}</div>}
    </div>
  );
}

interface Props {
  /** % de VRAM réellement utilisée */
  pct: number;
  /** % de VRAM réservée par l'arbitre (anneau intérieur) */
  reservedPct?: number;
  label?: string;
}

/** Jauge VRAM (page GPU / accueil) : anneau principal = utilisé, anneau intérieur = réservé. */
export default function Gauge({ pct, reservedPct = 0, label = "VRAM" }: Props) {
  return (
    <div>
      <Ring pct={pct} label={label} inner={reservedPct} size="lg" />
      <div class="zring-legend">
        <span>
          <i style={{ background: "linear-gradient(90deg,#2f6bff,#7fb0ff)" }} />
          {t("Used")}
        </span>
        <span>
          <i style={{ background: "#ffb020" }} />
          {t("Reserved")}
        </span>
        <span class="inline-flex items-center gap-1.5">
          <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true">
            <line x1="5" y1="1" x2="5" y2="9" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" />
          </svg>
          {t("alert thresholds")}
        </span>
      </div>
    </div>
  );
}
