import { useEffect, useState } from "preact/hooks";
import { jsonFetch, href } from "../lib/api";
import { bytes, duration } from "../lib/format";
import { lang, t } from "../lib/i18n";
import { usePolling } from "../lib/motion";
import { Ring } from "./Gauge";
import { Skeleton } from "./ui";

const ICON = {
  cpu: "M7 7h10v10H7zM10 3v4M14 3v4M10 17v4M14 17v4M3 10h4M3 14h4M17 10h4M17 14h4",
  ram: "M3 8h18v8H3zM7 8v8M11 8v8M15 8v8M6 16v3M18 16v3",
  disk: "M4 6c0-1.7 3.6-3 8-3s8 1.3 8 3v12c0 1.7-3.6 3-8 3s-8-1.3-8-3zM4 6c0 1.7 3.6 3 8 3s8-1.3 8-3M4 12c0 1.7 3.6 3 8 3s8-1.3 8-3",
};

function WIcon({ d }: { d: string }) {
  return (
    <span class="w-ico" aria-hidden="true">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
        <path d={d} />
      </svg>
    </span>
  );
}

function useClock() {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const id = setInterval(() => setNow(new Date()), 15_000);
    return () => clearInterval(id);
  }, []);
  return now;
}

function greeting(h: number) {
  if (h < 5) return t("Good night");
  if (h < 12) return t("Good morning");
  if (h < 18) return t("Good afternoon");
  return t("Good evening");
}

/** Rangée de widgets façon bureau ZimaOS : horloge + état, CPU, mémoire, stockage. */
export default function HomeWidgets() {
  const now = useClock();
  const [hw, setHw] = useState<any>(undefined);
  const [disks, setDisks] = useState<any>(undefined);

  usePolling(async () => {
    setHw(await jsonFetch("/api/hardware").catch(() => null));
  }, 10_000);
  usePolling(async () => {
    setDisks(await jsonFetch("/api/disks").catch(() => null));
  }, 60_000);

  const locale = lang === "fr" ? "fr-FR" : "en-GB";
  const time = now.toLocaleTimeString(locale, { hour: "2-digit", minute: "2-digit" });
  const date = now.toLocaleDateString(locale, { weekday: "long", day: "numeric", month: "long" });

  const mounts: any[] = (disks?.mounts || []).filter((m: any) => !m.remote && m.sizeBytes > 0);
  const size = mounts.reduce((n, m) => n + (m.sizeBytes || 0), 0);
  const used = mounts.reduce((n, m) => n + (m.usedBytes || 0), 0);
  const fullest = mounts.slice().sort((a, b) => (b.usedPercent || 0) - (a.usedPercent || 0))[0];
  const storePct = size > 0 ? (used / size) * 100 : null;
  const st: string = disks?.status || "";
  const stTone = st === "critical" ? "bad" : st === "warning" ? "warn" : st === "ok" ? "ok" : "";
  const stLabel = st === "critical" ? t("Critical") : st === "warning" ? t("Needs attention") : st === "ok" ? t("Healthy") : "";

  const mem = hw?.memory;
  const memSub = mem?.totalBytes ? `${bytes(mem.totalBytes - (mem.availableBytes || 0))} / ${bytes(mem.totalBytes)}` : undefined;

  return (
    <div class="widget-grid">
      <section class="card-z widget wide reveal" style={{ "--i": "0" } as any}>
        <div class="w-head">
          <span class="kicker">{greeting(now.getHours())}</span>
          {hw?.hostname && <span class="chip num">{hw.hostname}</span>}
        </div>
        <div class="clock-time num mt-3">{time}</div>
        <div class="muted mt-1.5 first-letter:uppercase">{date}</div>
        <div class="status-line mt-auto pt-4">
          {hw === undefined ? (
            <Skeleton class="h-6 w-48" />
          ) : (
            <>
              {hw?.board?.productName && <span class="chip">{hw.board.productName}</span>}
              {typeof hw?.uptimeSeconds === "number" && (
                <span class="chip">
                  {t("Up")} {duration(hw.uptimeSeconds)}
                </span>
              )}
            </>
          )}
        </div>
      </section>

      <section class="card-z widget reveal" style={{ "--i": "1" } as any}>
        <div class="w-head">
          <span class="kicker">{t("Processor")}</span>
          <WIcon d={ICON.cpu} />
        </div>
        {hw === undefined ? (
          <Skeleton class="mx-auto mt-3 h-[112px] w-[112px] !rounded-full" />
        ) : (
          <Ring pct={hw?.cpu?.usagePercent} label={t("CPU")} sub={hw?.cpu?.logicalCpus ? t("{n} threads", { n: hw.cpu.logicalCpus }) : undefined} warnAt={80} badAt={95} />
        )}
      </section>

      <section class="card-z widget reveal" style={{ "--i": "2" } as any}>
        <div class="w-head">
          <span class="kicker">{t("Memory")}</span>
          <WIcon d={ICON.ram} />
        </div>
        {hw === undefined ? (
          <Skeleton class="mx-auto mt-3 h-[112px] w-[112px] !rounded-full" />
        ) : (
          <Ring pct={mem?.usedPercent} label={t("RAM")} sub={memSub} warnAt={85} badAt={95} />
        )}
      </section>

      <a href={href("/disks")} class="card-z hoverable widget wide reveal no-underline text-inherit" style={{ "--i": "3" } as any}>
        <div class="w-head">
          <span class="kicker">{t("Storage")}</span>
          <WIcon d={ICON.disk} />
        </div>
        {disks === undefined ? (
          <div class="grid gap-3 mt-4">
            <Skeleton class="h-8 w-28" />
            <Skeleton class="h-2 w-full" />
            <Skeleton class="h-4 w-36" />
          </div>
        ) : disks === null ? (
          <p class="muted text-sm mt-4">{t("Disk data unavailable.")}</p>
        ) : (
          <>
            <div class="mt-4 flex items-baseline gap-1.5">
              <span class="display text-[1.9rem] font-semibold leading-none num">{bytes(used)}</span>
              <span class="muted text-sm num">/ {bytes(size)}</span>
            </div>
            <div class={`meter mt-3 ${storePct != null && storePct >= 90 ? "bad" : storePct != null && storePct >= 80 ? "warn" : ""}`}>
              <span style={{ width: `${Math.round(storePct || 0)}%` }} />
            </div>
            <div class="mt-auto pt-3 flex flex-wrap items-center gap-2 text-xs">
              {stLabel && <span class={`chip ${stTone}`}>{stLabel}</span>}
              {fullest && (
                <span class="muted num">
                  {t("fullest")}: {fullest.mountpoint} {Math.round(fullest.usedPercent)} %
                </span>
              )}
            </div>
          </>
        )}
      </a>
    </div>
  );
}
