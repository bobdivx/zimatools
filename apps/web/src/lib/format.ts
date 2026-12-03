import { t } from "./i18n";

export function bytes(n: number | null | undefined, digits = 1): string {
  if (n == null || !Number.isFinite(n)) return "—";
  const u = ["B", "KB", "MB", "GB", "TB", "PB"];
  let i = 0;
  let v = n;
  while (v >= 1000 && i < u.length - 1) {
    v /= 1000;
    i++;
  }
  return `${v.toFixed(i === 0 ? 0 : v >= 100 ? 0 : digits)} ${t(u[i])}`;
}

export function hours(h: number | null | undefined): string {
  if (h == null) return "—";
  if (h < 48) return t("{n} h", { n: h });
  const y = h / 8766;
  return y >= 1 ? t("{n} years", { n: y.toFixed(1) }) : t("{n} days", { n: Math.round(h / 24) });
}

export function duration(sec: number | null | undefined): string {
  if (sec == null) return "—";
  const d = Math.floor(sec / 86400);
  const h = Math.floor((sec % 86400) / 3600);
  const m = Math.floor((sec % 3600) / 60);
  return d ? `${d} ${t("d")} ${h} h` : h ? `${h} h ${m} min` : `${m} min`;
}

export type Tone = "ok" | "warn" | "bad" | "";

export function severityTone(s: string | null | undefined): Tone {
  return s === "critical" ? "bad" : s === "warning" ? "warn" : s === "ok" ? "ok" : "";
}

export function pctTone(p: number | null | undefined, warn = 85, crit = 95): Tone {
  if (p == null) return "";
  return p >= crit ? "bad" : p >= warn ? "warn" : "ok";
}
