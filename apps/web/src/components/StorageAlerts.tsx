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
      <div class="flex flex-wrap items-start justify-between gap-3">
        <h2 class="font-semibold text-base">{title}</h2>
        <a href={href("/disks")} class="link-arrow">
          {t("Open Disks")} <span aria-hidden="true">→</span>
        </a>
      </div>
      <ul class="grid gap-4 mt-3">
        {notices.map((n) => (
          <li key={n.id} class="grid gap-1">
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
            <p class="text-sm leading-relaxed">{t(n.risk.key, n.risk.vars)}</p>
            <p class="text-sm leading-relaxed font-medium">{t(n.action.key, n.action.vars)}</p>
          </li>
        ))}
      </ul>
    </section>
  );
}
