import { useState } from "preact/hooks";
import { t } from "../lib/i18n";
import { jsonFetch } from "../lib/api";
import { usePolling } from "../lib/motion";
import { bytes, duration, pctTone } from "../lib/format";
import { AnimatedNumber, Dot, ErrorBanner, Skeleton } from "./ui";

type Temp = { label: string; celsius: number; maxC: number | null; critC: number | null };
type Chip = { id: string; name: string; device: string | null; temps: Temp[]; fans: Array<{ label: string; rpm: number | null; pwmPercent: number | null }> };
type Gpu = { vendor: string; index: number; name: string; driver: string | null; temperatureC: number | null; utilizationPercent: number | null; memoryUsedMiB: number | null; memoryTotalMiB: number | null; powerW: number | null; fanPercent: number | null; source: string };
type Hw = {
  hostname: string | null;
  os: string | null;
  kernel: string | null;
  uptimeSeconds: number | null;
  cpu: { model: string | null; logicalCpus: number; cores: number | null; maxSpeedMHz: number | null; usagePercent: number | null; load: number[] | null };
  memory: { totalBytes: number | null; availableBytes: number | null; usedPercent: number | null; modules: Array<{ locator: string | null; sizeMiB: number | null; type: string | null; speedMTs: number | null; manufacturer: string | null }> };
  board: Record<string, string | null>;
  gpus: Gpu[];
  sensors: Chip[];
  errors: string[];
};
type Proc = { pid: number; name: string; user: string | null; cpuPercent: number; rssBytes: number; container: string | null };
type Ctr = { name: string; image: string; cpuPercent: number | null; memoryBytes: number | null; memPercent: number | null; pids: number | null };

const CHIP_LABEL: Record<string, string> = { coretemp: "CPU", k10temp: "CPU", zenpower: "CPU", acpitz: "Motherboard (ACPI)", nvme: "NVMe", drivetemp: "SATA disk", amdgpu: "AMD GPU", nouveau: "GPU" };

function tempTone(t: Temp): "ok" | "warn" | "bad" {
  const crit = t.critC ?? 90;
  const max = t.maxC && t.maxC < crit ? t.maxC : crit - 10;
  return t.celsius >= crit - 2 ? "bad" : t.celsius >= max ? "warn" : "ok";
}

function Stat({ label, value, unit, decimals = 0 }: { label: string; value: number | null | undefined; unit?: string; decimals?: number }) {
  return (
    <div class="stat">
      <div class="text-xs muted">{label}</div>
      <div class="v">
        <AnimatedNumber value={value} decimals={decimals} />
        {unit && <span class="u">{unit}</span>}
      </div>
    </div>
  );
}

export default function HardwarePanel() {
  const [hw, setHw] = useState<Hw | null>(null);
  const [procs, setProcs] = useState<Proc[] | null>(null);
  const [ctrs, setCtrs] = useState<Ctr[] | null>(null);
  const [sort, setSort] = useState<"cpu" | "memory">("cpu");
  const [error, setError] = useState<string | null>(null);

  usePolling(async () => {
    try {
      setHw((await jsonFetch("/api/hardware")) as Hw);
      setError(null);
    } catch (e: any) {
      setError(e.message || String(e));
    }
  }, 5000);
  usePolling(async () => {
    const [p, c] = await Promise.all([
      jsonFetch(`/api/hardware/processes?sort=${sort}`).catch(() => null),
      jsonFetch(`/api/hardware/containers?sort=${sort}`).catch(() => null),
    ]);
    if (p) setProcs(p.processes);
    if (c) setCtrs(c.containers);
  }, 15_000);

  if (!hw)
    return (
      <div class="grid gap-4">
        <ErrorBanner error={error} />
        <Skeleton class="h-28" />
        <Skeleton class="h-48" />
      </div>
    );

  const b = hw.board;
  const ram = hw.memory;
  const sensors = hw.sensors.filter((c) => c.temps.length);
  const fans = hw.sensors.flatMap((c) => c.fans.map((f) => ({ ...f, chip: c.name })));
  return (
    <div class="grid gap-6">
      <ErrorBanner error={error} />
      <section class="card-z reveal" style={{ "--i": "0" } as any}>
        <div class="flex flex-wrap items-start justify-between gap-3">
          <div class="min-w-0">
            <h2 class="text-lg font-semibold">{hw.cpu.model || t("Unknown CPU")}</h2>
            <p class="text-sm muted mt-1">
              {[b.systemVendor, b.boardVersion || b.boardName].filter(Boolean).join(" · ") || "—"} · {hw.os || "Linux"} · {t("up {d}", { d: duration(hw.uptimeSeconds) })}
            </p>
          </div>
          <span class="chip">{t("{n} threads", { n: hw.cpu.logicalCpus })}{hw.cpu.maxSpeedMHz ? ` · ${(hw.cpu.maxSpeedMHz / 1000).toFixed(1)} GHz` : ""}</span>
        </div>
        <div class="stat-grid mt-4">
          <Stat label={t("CPU")} value={hw.cpu.usagePercent} unit="%" decimals={0} />
          <Stat label={t("Memory")} value={ram.usedPercent} unit="%" decimals={0} />
          <Stat label={t("Load (1 min)")} value={hw.cpu.load?.[0] ?? null} decimals={2} />
        </div>
        <dl class="kv !grid-cols-[110px_1fr]">
          <dt>{t("RAM")}</dt>
          <dd>
            {ram.totalBytes != null ? `${(ram.totalBytes / 2 ** 30).toFixed(1)} GiB ${t("usable")}` : "—"}
            {ram.modules.length ? ` — ${ram.modules.map((m) => `${m.sizeMiB ? m.sizeMiB / 1024 : "?"} GiB ${m.type || ""} ${m.speedMTs ? m.speedMTs + " MT/s" : ""}`.trim()).join(" + ")}` : ""}
          </dd>
          <dt>{t("BIOS")}</dt>
          <dd>{[b.biosVendor, b.biosVersion, b.biosDate].filter(Boolean).join(" · ") || "—"}</dd>
          <dt>{t("Kernel")}</dt>
          <dd>{hw.kernel || "—"}</dd>
        </dl>
      </section>

      {hw.gpus.length > 0 && (
        <section class="grid gap-3 reveal" style={{ "--i": "1" } as any}>
          <h2 class="kicker">GPU</h2>
          <div class="grid gap-3 md:grid-cols-2">
            {hw.gpus.map((g) => (
              <div key={`${g.vendor}${g.index}`} class="card-z !p-4">
                <div class="flex items-center gap-2">
                  <span class="font-semibold truncate">{g.name}</span>
                  <span class="chip !py-0 !px-1.5 !text-[0.65rem]">{g.vendor.toUpperCase()}</span>
                  <span class="ml-auto text-xs muted">{g.driver || g.source}</span>
                </div>
                <div class="stat-grid mt-3">
                  <Stat label={t("Load")} value={g.utilizationPercent} unit="%" />
                  <Stat label={t("Temp.")} value={g.temperatureC} unit="°C" />
                  <Stat label={t("Power")} value={g.powerW} unit="W" decimals={0} />
                </div>
                {g.memoryTotalMiB != null && (
                  <div class="text-xs muted mt-2">
                    {t("VRAM")} {g.memoryUsedMiB ?? "?"} / {g.memoryTotalMiB} MiB{g.fanPercent != null ? ` · ${t("fan")} ${g.fanPercent}%` : ""}
                  </div>
                )}
              </div>
            ))}
          </div>
        </section>
      )}

      <section class="grid gap-3 reveal" style={{ "--i": "2" } as any}>
        <h2 class="kicker">{t("Temperatures")}</h2>
        <div class="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
          {sensors.map((c) => (
            <div key={c.id} class="card-z !p-4">
              <div class="flex items-center gap-2 mb-2">
                <span class="font-medium">{t(CHIP_LABEL[c.name] || c.name)}</span>
                {c.device && <span class="chip !py-0 !px-1.5 !text-[0.65rem]">{c.device}</span>}
              </div>
              {c.temps.map((tp) => (
                <div key={tp.label} class="flex items-center gap-2 text-sm py-0.5">
                  <Dot tone={tempTone(tp)} />
                  <span class="muted truncate flex-1">{tp.label}</span>
                  <span class="num">{tp.celsius.toFixed(0)} °C</span>
                </div>
              ))}
            </div>
          ))}
        </div>
        <p class="text-xs muted">
          {fans.length
            ? fans.map((f) => `${f.label}: ${f.rpm ?? "?"} RPM${f.pwmPercent != null ? ` (${f.pwmPercent}%)` : ""}`).join(" · ")
            : t("No fan sensor exposed by this hardware.")}{" "}
          {t("Fans are read only; ZimaTools never changes their speed.")}
        </p>
      </section>

      <section class="grid gap-3 reveal" style={{ "--i": "3" } as any}>
        <div class="flex flex-wrap items-center justify-between gap-2">
          <h2 class="kicker">{t("Resource hogs")}</h2>
          <div class="segmented" role="group" aria-label={t("Sort by")}>
            <button type="button" aria-pressed={sort === "cpu"} onClick={() => setSort("cpu")}>CPU</button>
            <button type="button" aria-pressed={sort === "memory"} onClick={() => setSort("memory")}>{t("Memory")}</button>
          </div>
        </div>
        <div class="grid gap-3 lg:grid-cols-2">
          <div class="card-z">
            <h3 class="font-medium mb-2">{t("Processes")}</h3>
            {!procs ? <Skeleton class="h-40" /> : procs.map((p) => (
              <div key={p.pid} class="row text-sm">
                <span class="num muted w-14">{p.pid}</span>
                <span class="flex-1 min-w-0 truncate">{p.name}{p.container && <span class="chip accent !py-0 !px-1.5 !text-[0.65rem] ml-2">{p.container}</span>}</span>
                <span class={`num w-16 text-right ${pctTone(p.cpuPercent, 80, 150) === "bad" ? "text-red-300" : ""}`}>{p.cpuPercent.toFixed(1)}%</span>
                <span class="num w-20 text-right muted">{bytes(p.rssBytes)}</span>
              </div>
            ))}
          </div>
          <div class="card-z">
            <h3 class="font-medium mb-2">{t("Containers")}</h3>
            {!ctrs ? <Skeleton class="h-40" /> : ctrs.length === 0 ? <p class="text-sm muted">{t("Docker unavailable")}</p> : ctrs.map((c) => (
              <div key={c.name} class="row text-sm">
                <span class="flex-1 min-w-0 truncate">{c.name}</span>
                <span class="num w-16 text-right">{c.cpuPercent != null ? `${c.cpuPercent.toFixed(1)}%` : "—"}</span>
                <span class="num w-20 text-right muted">{bytes(c.memoryBytes)}</span>
              </div>
            ))}
          </div>
        </div>
      </section>
      {hw.errors.length > 0 && <p class="text-xs muted">{hw.errors.join(" · ")}</p>}
    </div>
  );
}
