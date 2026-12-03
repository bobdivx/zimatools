import { useEffect, useRef } from "preact/hooks";
import {
  CategoryScale,
  Chart,
  Filler,
  LinearScale,
  LineController,
  LineElement,
  PointElement,
  Tooltip,
} from "chart.js";
import type { GpuSample } from "../lib/gpu";
import { prefersReducedMotion } from "../lib/motion";

Chart.register(LineController, LineElement, PointElement, LinearScale, CategoryScale, Filler, Tooltip);

export interface Series {
  label: string;
  color: string;
  fill?: boolean;
  dashed?: boolean;
  get: (s: GpuSample) => number | null;
}

interface Props {
  samples: GpuSample[];
  series: Series[];
  /** borne haute de l'axe Y (ex. 100 pour des %) ; sinon auto */
  yMax?: number;
  unit?: string;
  height?: number;
}

function hhmmss(t: number) {
  const d = new Date(t);
  return [d.getHours(), d.getMinutes(), d.getSeconds()].map((n) => String(n).padStart(2, "0")).join(":");
}

function gradient(ctx: CanvasRenderingContext2D, area: { top: number; bottom: number }, color: string) {
  const g = ctx.createLinearGradient(0, area.top, 0, area.bottom);
  g.addColorStop(0, color + "55");
  g.addColorStop(1, color + "00");
  return g;
}

/** Un seul graphe Chart.js, créé une fois et mis à jour en place : les courbes glissent à chaque échantillon. */
export default function LiveChart({ samples, series, yMax, unit = "", height = 160 }: Props) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const chart = useRef<Chart | null>(null);

  useEffect(() => {
    if (!canvas.current) return;
    const reduced = prefersReducedMotion();
    chart.current = new Chart(canvas.current, {
      type: "line",
      data: {
        labels: [],
        datasets: series.map((s) => ({
          label: s.label,
          data: [],
          borderColor: s.color,
          borderWidth: 2,
          borderDash: s.dashed ? [5, 4] : [],
          tension: 0.38,
          pointRadius: 0,
          pointHoverRadius: 4,
          pointHoverBackgroundColor: s.color,
          fill: !!s.fill,
          backgroundColor: (ctx: any) =>
            s.fill && ctx.chart.chartArea ? gradient(ctx.chart.ctx, ctx.chart.chartArea, s.color) : "transparent",
        })),
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        resizeDelay: 0,
        animation: reduced ? false : { duration: 700, easing: "easeOutCubic" },
        interaction: { mode: "index", intersect: false },
        layout: { padding: { top: 6, right: 2 } },
        plugins: {
          legend: { display: false },
          tooltip: {
            backgroundColor: "rgba(20,24,32,0.95)",
            borderColor: "rgba(255,255,255,0.12)",
            borderWidth: 1,
            titleColor: "#9aa3b2",
            bodyColor: "#e9ecf1",
            padding: 10,
            cornerRadius: 10,
            displayColors: true,
            boxPadding: 4,
            callbacks: { label: (c) => ` ${c.dataset.label} ${Math.round(Number(c.parsed.y))}${unit}` },
          },
        },
        scales: {
          x: {
            grid: { display: false },
            border: { display: false },
            ticks: { color: "#6b7585", font: { size: 10 }, maxTicksLimit: 4, maxRotation: 0 },
          },
          y: {
            min: 0,
            max: yMax,
            grid: { color: "rgba(255,255,255,0.045)" },
            border: { display: false },
            ticks: { color: "#6b7585", font: { size: 10 }, maxTicksLimit: 4, callback: (v) => `${v}${unit}` },
          },
        },
      },
    });
    return () => {
      chart.current?.destroy();
      chart.current = null;
    };
    // la configuration des séries est stable pour la durée de vie du composant
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const c = chart.current;
    if (!c) return;
    c.data.labels = samples.map((s) => hhmmss(s.t));
    series.forEach((s, i) => {
      c.data.datasets[i].data = samples.map((x) => s.get(x));
    });
    c.update();
  }, [samples]);

  return (
    <div class="chart-box" style={{ height: `${height}px` }}>
      <canvas ref={canvas} />
    </div>
  );
}
