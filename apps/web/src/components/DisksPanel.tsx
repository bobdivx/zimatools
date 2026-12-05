import { useState } from "preact/hooks";
import { t } from "../lib/i18n";
import { jsonFetch } from "../lib/api";
import { usePolling } from "../lib/motion";
import { bytes, hours, pctTone, severityTone } from "../lib/format";
import { Collapse, Dot, ErrorBanner, Skeleton, relTime } from "./ui";
import { GhostVolumes } from "./GhostVolumes";

type Alert = { severity: "info" | "warning" | "critical"; kind: string; target: string; message: string };
type Disk = {
  device: string;
  model: string | null;
  kind: "hdd" | "ssd" | "nvme" | "usb" | "other";
  transport: string | null;
  sizeBytes: number;
  raid: string | null;
  mountpoints: string[];
  power: "active/idle" | "standby" | "sleeping" | "unknown";
  status: "ok" | "warning" | "failing" | "unknown" | "standby";
  smart: null | {
    available: boolean;
    skipped?: string;
    reason?: string;
    passed: boolean | null;
    temperatureC: number | null;
    powerOnHours: number | null;
    serial: string | null;
    reallocated: number | null;
    pending: number | null;
    offlineUncorrectable: number | null;
    nvmeWearPercent: number | null;
    nvmeSparePercent: number | null;
    failingNow?: string[];
    exitFlags: string[];
  };
};
type RaidArray = {
  name: string;
  level: string | null;
  active: boolean;
  state: string;
  degraded: boolean;
  atRisk?: Array<{ device: string; status: "failing" | "warning"; reason: string }>;
  members: Array<{ device: string; role: number | null; faulty: boolean; spare: boolean }>;
  expected: number | null;
  working: number | null;
  slots: string | null;
  missing: number;
  progress: null | { action: string; percent: number | null; finishMinutes: number | null; pending?: string };
  sizeBytes: number | null;
};
type Mount = { source: string; fstype: string; mountpoint: string; sizeBytes: number; usedBytes: number; availableBytes: number; usedPercent: number; remote: boolean };
type Report = {
  at: string;
  status: "ok" | "warning" | "critical";
  counts: { disks: number; arrays: number; critical: number; warning: number };
  tools: { smartctl: boolean; hdparm: boolean; mdadm: boolean };
  alerts: Alert[];
  disks: Disk[];
  arrays: RaidArray[];
  mounts: Mount[];
  errors: string[];
};

const KIND: Record<Disk["kind"], string> = { hdd: "HDD", ssd: "SSD", nvme: "NVMe", usb: "USB", other: "Disk" };

function powerChip(p: Disk["power"]) {
  if (p === "standby" || p === "sleeping") return <span class="chip accent">{t("Spun down")}</span>;
  if (p === "active/idle") return <span class="chip">{t("Spinning")}</span>;
  return null;
}

function smartChip(d: Disk) {
  const s = d.smart;
  if (!s) return null;
  if (!s.available && s.skipped) return <span class="chip">{t("Sleeping — not woken")}</span>;
  if (!s.available) return <span class="chip" title={s.reason}>{t("No SMART")}</span>;
  const failing = d.status === "failing" || s.passed === false || Boolean(s.failingNow?.length);
  if (failing) {
    const why = s.failingNow?.length ? s.failingNow.join(", ") : t("SMART failing");
    return <span class="chip bad" title={why}>{t("Failing")}</span>;
  }
  if (d.status === "warning" || (s.reallocated ?? 0) > 0 || (s.pending ?? 0) > 0 || (s.offlineUncorrectable ?? 0) > 0) {
    return <span class="chip warn">{t("Bad sectors")}</span>;
  }
  return <span class="chip ok">{t("Healthy")}</span>;
}

function DiskCard({ d, alerts }: { d: Disk; alerts: Alert[] }) {
  const [open, setOpen] = useState(false);
  const s = d.smart;
  const name = d.device.replace("/dev/", "");
  const mine = alerts.filter((a) => a.target === name && a.severity !== "info");
  const tone =
    d.status === "failing" || mine.some((a) => a.severity === "critical")
      ? "bad"
      : d.status === "warning" || mine.length
        ? "warn"
        : s?.available
          ? "ok"
          : "";
  return (
    <div class="card-z !p-4" role="button" tabIndex={0} aria-expanded={open} onClick={() => setOpen((v) => !v)} onKeyDown={(e) => (e.key === "Enter" || e.key === " ") && (e.preventDefault(), setOpen((v) => !v))}>
      <div class="flex items-start gap-3">
        <Dot tone={tone} />
        <div class="min-w-0 flex-1">
          <div class="flex flex-wrap items-center gap-2">
            <span class="font-semibold">{name}</span>
            <span class="chip !py-0 !px-1.5 !text-[0.65rem]">{KIND[d.kind]}</span>
            {d.raid && <span class="chip accent !py-0 !px-1.5 !text-[0.65rem]">{d.raid}</span>}
          </div>
          <div class="text-xs muted mt-1 truncate">{d.model || "—"} · {bytes(d.sizeBytes)}</div>
        </div>
        <div class="text-right">
          <div class="num font-semibold">{s?.temperatureC != null ? `${s.temperatureC} °C` : "—"}</div>
          <div class="text-xs muted">{hours(s?.powerOnHours)}</div>
        </div>
      </div>
      <div class="flex flex-wrap gap-2 mt-3">
        {smartChip(d)}
        {powerChip(d.power)}
        {mine.map((a, i) => (
          <span key={i} class={`chip ${severityTone(a.severity)}`}>{a.message}</span>
        ))}
      </div>
      <Collapse open={open}>
        <dl class="kv !grid-cols-[130px_1fr]">
          {d.kind === "nvme" ? (
            <>
              <dt>{t("Wear")}</dt>
              <dd>{s?.nvmeWearPercent != null ? `${s.nvmeWearPercent} %` : "—"}</dd>
              <dt>{t("Spare")}</dt>
              <dd>{s?.nvmeSparePercent != null ? `${s.nvmeSparePercent} %` : "—"}</dd>
            </>
          ) : (
            <>
              <dt>{t("Reallocated")}</dt>
              <dd>{s?.reallocated ?? "—"}</dd>
              <dt>{t("Pending")}</dt>
              <dd>{s?.pending ?? "—"}</dd>
            </>
          )}
          <dt>{t("Serial")}</dt>
          <dd>{s?.serial ?? "—"}</dd>
          <dt>{t("Mounted at")}</dt>
          <dd>{d.mountpoints.filter((m) => !m.includes("/.media/") && !m.includes("casaos_data")).join(", ") || "—"}</dd>
          {s?.reason && (
            <>
              <dt>{t("Note")}</dt>
              <dd>{s.reason}</dd>
            </>
          )}
          {!!s?.exitFlags?.length && (
            <>
              <dt>smartctl</dt>
              <dd>{s.exitFlags.join(" · ")}</dd>
            </>
          )}
        </dl>
      </Collapse>
    </div>
  );
}

export default function DisksPanel() {
  const [data, setData] = useState<Report | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function load(refresh = false) {
    try {
      setData((await jsonFetch(`/api/disks${refresh ? "?refresh=1" : ""}`)) as Report);
      setError(null);
    } catch (e: any) {
      setError(e.message || String(e));
    }
  }
  usePolling(() => load(false), 60_000);

  if (!data)
    return (
      <div class="grid gap-4">
        <ErrorBanner error={error} />
        <Skeleton class="h-24" />
        <div class="grid gap-3 md:grid-cols-2">{Array.from({ length: 4 }).map((_, i) => <Skeleton key={i} class="h-28" />)}</div>
      </div>
    );

  const shown = data.alerts.filter((a) => a.severity !== "info");
  const statusLabel = data.status === "critical" ? t("Action needed") : data.status === "warning" ? t("Needs attention") : t("All disks healthy");
  return (
    <div class="grid gap-6">
      <ErrorBanner error={error} />
      <section class="card-z reveal" style={{ "--i": "0" } as any}>
        <div class="flex flex-wrap items-center justify-between gap-3">
          <div class="flex items-center gap-2.5">
            <Dot tone={severityTone(data.status)} pulse={data.status !== "ok"} />
            <div>
              <h2 class="text-lg font-semibold">{statusLabel}</h2>
              <p class="text-sm muted">
                {t("{d} disks · {a} RAID arrays · checked {when}", { d: data.counts.disks, a: data.counts.arrays, when: relTime(data.at) })}
              </p>
            </div>
          </div>
          <button type="button" class="btn btn-sm btn-ghost" disabled={busy} onClick={async () => { setBusy(true); await load(true); setBusy(false); }}>
            {busy && <span class="loading loading-spinner loading-xs" />}
            {t("Refresh")}
          </button>
        </div>
        {shown.length > 0 && (
          <ul class="mt-4 grid gap-2">
            {shown.map((a, i) => (
              <li key={i} class="flex items-center gap-2 text-sm">
                <span class={`chip ${severityTone(a.severity)}`}>{t(a.severity === "critical" ? "Critical" : "Warning")}</span>
                <span class="font-medium">{a.target}</span>
                <span class="muted">{a.message}</span>
              </li>
            ))}
          </ul>
        )}
        {!data.tools.smartctl && <p class="text-xs muted mt-3">{t("smartctl is not installed on this host: SMART health is unavailable.")}</p>}
        <p class="text-xs muted mt-3">{t("Read-only: ZimaTools never writes to your data disks and does not wake drives that are spun down.")}</p>
      </section>

      <GhostVolumes />

      {data.arrays.length > 0 && (
        <section class="grid gap-3 reveal" style={{ "--i": "1" } as any}>
          <h2 class="kicker">{t("RAID arrays")}</h2>
          <div class="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
            {data.arrays.map((a) => (
              <div key={a.name} class="card-z !p-4">
                <div class="flex items-center gap-2">
                  <Dot tone={a.degraded || !a.active ? "bad" : a.progress ? "warn" : "ok"} pulse={Boolean(a.progress)} />
                  <span class="font-semibold">{a.name}</span>
                  <span class="chip !py-0 !px-1.5 !text-[0.65rem]">{(a.level || "?").toUpperCase()}</span>
                  <span class="ml-auto text-xs muted">{bytes(a.sizeBytes)}</span>
                </div>
                <div class="text-sm mt-2">{a.degraded ? t("Degraded — {n} member(s) missing", { n: a.missing || a.members.filter((m) => m.faulty).length }) : !a.active ? t("Inactive") : a.state}</div>
                {!!a.atRisk?.length && (
                  <div class="text-sm mt-2">
                    {a.atRisk.map((r) => (
                      <div key={r.device} class="flex items-center gap-2">
                        <span class={`chip ${r.status === "failing" ? "bad" : "warn"}`}>{t("Member at risk")}</span>
                        <span class="font-medium">{r.device}</span>
                        <span class="muted">{r.reason}</span>
                      </div>
                    ))}
                    {/^(raid0|linear)$/i.test(a.level || "") && <p class="text-xs muted mt-1">{t("This array has no redundancy.")}</p>}
                  </div>
                )}
                <div class="flex flex-wrap gap-1.5 mt-2">
                  {a.members.map((m) => {
                    const risk = a.atRisk?.find((r) => r.device === m.device);
                    return (
                    <span key={m.device} class={`chip !text-[0.7rem] ${m.faulty || risk?.status === "failing" ? "bad" : risk ? "warn" : m.spare ? "accent" : ""}`}>
                      {m.device}{m.faulty ? " (F)" : m.spare ? " (S)" : risk ? " !" : ""}
                    </span>
                  );})}
                  {Array.from({ length: a.missing }).map((_, i) => (
                    <span key={`miss${i}`} class="chip bad !text-[0.7rem]">{t("missing")}</span>
                  ))}
                </div>
                {a.progress && (
                  <div class="mt-3">
                    <div class="flex justify-between text-xs muted">
                      <span>{t(a.progress.action)}</span>
                      <span>{a.progress.percent != null ? `${a.progress.percent}%` : a.progress.pending}{a.progress.finishMinutes != null ? ` · ~${Math.round(a.progress.finishMinutes)} min` : ""}</span>
                    </div>
                    <progress class="progress progress-warning w-full" value={a.progress.percent ?? 0} max={100} />
                  </div>
                )}
              </div>
            ))}
          </div>
        </section>
      )}

      <section class="grid gap-3 reveal" style={{ "--i": "2" } as any}>
        <h2 class="kicker">{t("Disks")} <span class="num opacity-60 ml-1">{data.disks.length}</span></h2>
        <div class="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
          {data.disks.map((d) => <DiskCard key={d.device} d={d} alerts={data.alerts} />)}
        </div>
      </section>

      <section class="grid gap-3 reveal" style={{ "--i": "3" } as any}>
        <h2 class="kicker">{t("Space")}</h2>
        <div class="card-z">
          {data.mounts.map((m) => (
            <div key={m.mountpoint} class="row !items-start">
              <div class="min-w-0 flex-1">
                <div class="flex items-center gap-2">
                  <span class="font-medium truncate">{m.mountpoint}</span>
                  <span class="text-xs muted">{m.fstype}{m.remote ? ` · ${t("network")}` : ""}</span>
                </div>
                <progress class={`progress w-full mt-1.5 ${pctTone(m.usedPercent) === "bad" ? "progress-error" : pctTone(m.usedPercent) === "warn" ? "progress-warning" : "progress-success"}`} value={m.usedPercent} max={100} />
              </div>
              <div class="text-right text-sm num whitespace-nowrap">
                <div>{m.usedPercent}%</div>
                <div class="text-xs muted">{t("{free} free of {size}", { free: bytes(m.availableBytes), size: bytes(m.sizeBytes) })}</div>
              </div>
            </div>
          ))}
        </div>
      </section>
      {data.errors.length > 0 && <p class="text-xs muted">{data.errors.join(" · ")}</p>}
    </div>
  );
}
