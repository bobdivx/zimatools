import { useEffect, useState } from "preact/hooks";
import { AnimatedNumber } from "./ui";

interface Props {
  /** % de VRAM réellement utilisée */
  pct: number;
  /** % de VRAM réservée par l'arbitre (anneau intérieur) */
  reservedPct?: number;
  label?: string;
}

const R1 = 88;
const R2 = 70;
const C1 = 2 * Math.PI * R1;
const C2 = 2 * Math.PI * R2;

function tone(pct: number) {
  if (pct >= 92) return "#f87171";
  if (pct >= 78) return "#f5b042";
  return "#4da3ff";
}

/** Jauge circulaire animée : l'arc glisse (transition CSS), le nombre compte jusqu'à la valeur. */
export default function Gauge({ pct, reservedPct = 0, label = "VRAM" }: Props) {
  const [mounted, setMounted] = useState(false);
  useEffect(() => {
    const id = requestAnimationFrame(() => setMounted(true));
    return () => cancelAnimationFrame(id);
  }, []);
  const p = mounted ? Math.max(0, Math.min(100, pct)) : 0;
  const r = mounted ? Math.max(0, Math.min(100, reservedPct)) : 0;
  return (
    <div class="gauge" role="img" aria-label={`${label} ${Math.round(pct)} %`}>
      <svg viewBox="0 0 200 200">
        <circle class="track" cx="100" cy="100" r={R1} stroke-width="14" />
        <circle
          class="arc"
          cx="100"
          cy="100"
          r={R1}
          stroke-width="14"
          stroke={tone(pct)}
          stroke-dasharray={C1}
          stroke-dashoffset={C1 * (1 - p / 100)}
          style={{ filter: `drop-shadow(0 0 8px ${tone(pct)}55)` }}
        />
        <circle class="track" cx="100" cy="100" r={R2} stroke-width="5" />
        <circle
          class="arc"
          cx="100"
          cy="100"
          r={R2}
          stroke-width="5"
          stroke="#f5b042"
          stroke-dasharray={C2}
          stroke-dashoffset={C2 * (1 - r / 100)}
          opacity={reservedPct > 0 ? 0.9 : 0}
        />
      </svg>
      <div class="gauge-center">
        <div class="text-[2.4rem] leading-none font-semibold">
          <AnimatedNumber value={pct} />
          <span class="text-lg muted font-medium">%</span>
        </div>
        <div class="text-xs muted mt-1.5 tracking-wide">{label}</div>
      </div>
    </div>
  );
}
