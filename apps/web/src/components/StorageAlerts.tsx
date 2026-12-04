import { t } from "../lib/i18n";
import { href, jsonFetch } from "../lib/api";
import { usePolling } from "../lib/motion";
import { useState } from "preact/hooks";
import { formatSize, type StorageNotice } from "./storageNotices";

type Payload = { notices?: StorageNotice[]; status?: string };

/** Home-page banner: plain-language disk and RAID warnings, with a link to the Disks page. */
export default function StorageAlerts() {
  const [notices, setNotices] = useState<StorageNotice[] | null>(null);

  usePolling(async () => {
    const r = (await jsonFetch("/api/disks").catch(() => null)) as Payload | null;
    setNotices(r?.notices ?? []);
  }, 60_000);

  if (!notices?.length) return null;

  const worst = notices.some((n) => n.severity === "critical") ? "critical" : "warning";
  const title = worst === "critical" ? t("Storage needs your attention") : t("Storage warning");

  return (
    <section class={`storage-alert storage-alert-${worst === "critical" ? "bad" : "warn"} reveal`} style={{ "--i": "0" } as any} aria-label={title}>
      <div class="flex flex-wrap items-center justify-between gap-3">
        <div class="flex items-center gap-3 min-w-0">
          <span class="alert-ico" aria-hidden="true">
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
              <path d="M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0Z" />
              <path d="M12 9v4M12 17h.01" />
            </svg>
          </span>
          <div class="min-w-0">
            <h2 class="display font-semibold text-[1.05rem] leading-tight">{title}</h2>
            <p class="text-xs muted mt-0.5">{t("{n} issue(s) found by the disk check", { n: notices.length })}</p>
          </div>
        </div>
        <a href={href("/disks")} class="btn btn-sm">
          {t("Open Disks")} <span aria-hidden="true">→</span>
        </a>
      </div>
      <ul class="grid gap-2.5 mt-4 md:grid-cols-2">
        {notices.map((n) => (
          <li key={n.id} class="alert-item grid gap-1.5 content-start">
            <div class="flex flex-wrap items-center gap-2">
              <span class={`chip ${n.severity === "critical" ? "bad" : "warn"}`}>
                {t(n.severity === "critical" ? "Critical" : "Warning")}
              </span>
              <span class="font-medium">
                {n.disk ? n.disk.replace("/dev/", "") : n.volume}
                {n.model ? ` · ${n.model}` : ""}
                {n.volume && n.disk ? ` · ${n.volume}` : ""}
                {n.mount ? ` · ${n.mount}` : ""}
                {n.usedBytes ? ` (${formatSize(n.usedBytes)})` : ""}
              </span>
            </div>
            <p class="text-sm leading-relaxed">
              {(n.problems || []).map((p) => t(p.key, p.vars)).join(" ")}
            </p>
            <p class="text-sm leading-relaxed muted">{t(n.risk.key, n.risk.vars)}</p>
            <p class="alert-action text-sm leading-relaxed">
              <span aria-hidden="true">→</span>
              <span>{t(n.action.key, n.action.vars)}</span>
            </p>
          </li>
        ))}
      </ul>
    </section>
  );
}
