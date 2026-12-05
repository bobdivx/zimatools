import { useEffect, useState } from "preact/hooks";
import { t } from "../lib/i18n";
import { jsonFetch } from "../lib/api";
import { Dot, relTime, toast } from "./ui";

type Member = { serial: string | null; model: string | null; device: string | null; present: boolean; claim: "this" | "other" | "unknown" | "absent"; claimedBy?: string | null };
type Entry = {
  key: string;
  kind: "raid" | "disk";
  id: number;
  name: string;
  uuid: string;
  path: string | null;
  mountPoint: string | null;
  members: Member[];
  status: "ghost" | "live";
  reasons: string[];
  removable: boolean;
  blockers: string[];
  duplicates: string[];
};
type Backup = { id: string; at: string; name: string; uuid: string; key: string; restoredAt?: string };
type Scan = { available: boolean; reason?: string; zimaosVersion: string | null; entries: Entry[]; ghosts: Entry[]; reasonText: Record<string, string>; backups: Backup[]; at: string };
type Preview = { entry: Entry; row: Record<string, unknown>; actions: string[]; guarantees: string[]; after: string[] };

const short = (u: string) => u.replace(/[^0-9a-f]/gi, "").slice(0, 8);

function GhostCard({ g, scan, onDone }: { g: Entry; scan: Scan; onDone: (msg: string) => void }) {
  const [preview, setPreview] = useState<Preview | null>(null);
  const [ack, setAck] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const twin = g.duplicates.map((k) => scan.entries.find((e) => e.key === k)).find((e) => e && e.status === "live");

  async function doPreview() {
    setBusy(true);
    setErr(null);
    try {
      const r = await jsonFetch("/api/storage/stale-volumes/preview", { method: "POST", body: JSON.stringify({ key: g.key, uuid: g.uuid }) });
      if (r.ok === false) throw new Error(r.error);
      setPreview(r);
    } catch (e: any) {
      setErr(e?.message || String(e));
    }
    setBusy(false);
  }
  async function doRemove() {
    setBusy(true);
    setErr(null);
    try {
      const r = await jsonFetch("/api/storage/stale-volumes/remove", { method: "POST", body: JSON.stringify({ key: g.key, uuid: g.uuid, confirm: true }) });
      if (r.ok === false) throw new Error(r.error);
      const msg = t("Ghost volume removed. Backup {id} kept: you can restore it below.", { id: r.backupId });
      onDone(r.cameBack ? `${msg} ${t("Warning: ZimaOS added this entry back when its storage service restarted.")}` : msg);
    } catch (e: any) {
      setErr(e?.message || String(e));
    }
    setBusy(false);
  }

  return (
    <div class="card-z !p-4 ghost-card">
      <div class="flex flex-wrap items-center gap-2">
        <Dot tone={g.removable ? "warn" : "bad"} />
        <span class="font-semibold">{g.name || t("(unnamed)")}</span>
        <span class="chip !py-0 !px-1.5 !text-[0.65rem]">{g.kind === "raid" ? "RAID" : t("Disk")}</span>
        <span class="chip warn !text-[0.7rem]">{t("Ghost")}</span>
        <span class="ml-auto text-xs muted num">UUID {short(g.uuid)}…</span>
      </div>
      <p class="text-sm mt-2">
        {twin
          ? t("Old entry of “{name}”: the volume was recreated, the real one is {path} (UUID {uuid}…). This line only remains in ZimaOS's list.", { name: g.name, path: twin.path || twin.mountPoint || "", uuid: short(twin.uuid) })
          : t("This entry only remains in ZimaOS's list: nothing on this NAS matches it any more.")}
      </p>
      <ul class="mt-2 grid gap-1 text-sm">
        {g.reasons.map((r) => (
          <li key={r} class="flex gap-2"><span class="muted">•</span><span>{t(scan.reasonText[r] || r)}</span></li>
        ))}
      </ul>
      {g.members.length > 0 && (
        <div class="flex flex-wrap gap-1.5 mt-2">
          {g.members.map((m, i) => (
            <span key={i} class={`chip !text-[0.7rem] ${m.claim === "this" || m.claim === "unknown" ? "bad" : ""}`} title={m.model || ""}>
              {m.device || m.serial || "?"} · {m.claim === "absent" ? t("not connected") : m.claim === "other" ? t("now in another array") : m.claim === "this" ? t("still in this array") : t("unidentified")}
            </span>
          ))}
        </div>
      )}
      {!g.removable && (
        <div class="mt-3 text-sm">
          <span class="chip bad">{t("Protected")}</span>{" "}
          <span class="muted">{g.blockers.map((b) => t(scan.reasonText[b] || b)).join(" · ")}</span>
        </div>
      )}
      {err && <p class="text-sm text-error mt-2">{err}</p>}
      {g.removable && !preview && (
        <div class="mt-3 flex flex-wrap gap-2">
          <button type="button" class="btn btn-sm" disabled={busy} onClick={doPreview}>
            {busy && <span class="loading loading-spinner loading-xs" />}
            {t("Preview the change")}
          </button>
        </div>
      )}
      {preview && (
        <div class="ghost-preview mt-3">
          <div class="kicker !text-[0.65rem]">{t("What will change")}</div>
          <ol class="mt-1.5 grid gap-1 text-sm list-decimal pl-5">
            {preview.actions.map((a, i) => (
              <li key={i}><code class="text-xs break-all">{a}</code></li>
            ))}
          </ol>
          <ul class="mt-2 grid gap-1 text-xs muted">
            {preview.guarantees.map((x, i) => <li key={i}>✓ {t(x)}</li>)}
            <li>✓ {t("Nothing else changes: no RAID, disk, mount or file is touched.")}</li>
          </ul>
          <label class="flex items-start gap-2 mt-3 text-sm cursor-pointer">
            <input type="checkbox" class="checkbox checkbox-sm mt-0.5" checked={ack} onChange={(e) => setAck((e.target as HTMLInputElement).checked)} />
            <span>{t("I confirm the disks of this volume are not just disconnected, and I want to remove this ghost entry.")}</span>
          </label>
          <div class="mt-3 flex flex-wrap gap-2">
            <button type="button" class="btn btn-sm btn-error" disabled={!ack || busy} onClick={doRemove}>
              {busy && <span class="loading loading-spinner loading-xs" />}
              {t("Remove this ghost volume")}
            </button>
            <button type="button" class="btn btn-sm btn-ghost" disabled={busy} onClick={() => { setPreview(null); setAck(false); }}>
              {t("Cancel")}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

export function GhostVolumes() {
  const [scan, setScan] = useState<Scan | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  async function load() {
    try {
      setScan(await jsonFetch("/api/storage/stale-volumes"));
      setError(null);
    } catch (e: any) {
      setError(e?.message || String(e));
    }
  }
  useEffect(() => {
    load();
  }, []);

  async function restore(id: string) {
    if (!confirm(t("Put this volume entry back into ZimaOS's list?"))) return;
    setBusy(id);
    try {
      const r = await jsonFetch("/api/storage/stale-volumes/restore", { method: "POST", body: JSON.stringify({ backupId: id, confirm: true }) });
      if (r.ok === false) throw new Error(r.error);
      toast(t("Entry restored"));
      setNotice(null);
      await load();
    } catch (e: any) {
      toast(e?.message || String(e), true);
    }
    setBusy(null);
  }

  if (error || !scan) return null;
  if (!scan.available) return null; // Docker install or not ZimaOS 1.8: nothing to show
  const backups = scan.backups.filter((b) => !b.restoredAt).slice(0, 5);
  if (!scan.ghosts.length && !backups.length && !notice) {
    return (
      <p class="text-xs muted reveal" style={{ "--i": "2" } as any}>
        {t("Ghost volumes: none found in ZimaOS's storage list ({when}).", { when: relTime(scan.at) })}
      </p>
    );
  }
  return (
    <section class="grid gap-3 reveal" style={{ "--i": "1" } as any}>
      <h2 class="kicker">{t("Ghost volumes")} <span class="num opacity-60 ml-1">{scan.ghosts.length}</span></h2>
      <div class="card-z !p-4 text-sm">
        <p>
          {t("ZimaOS still lists volumes that no longer exist, typically the old copy of a RAID that was recreated. ZimaTools can remove such a leftover entry: it backs up ZimaOS's storage database first and never touches your disks or data.")}
        </p>
        <p class="text-xs muted mt-1.5">
          <a class="link" href="https://github.com/bobdivx/zimatools/blob/main/docs/stale-volumes.md" target="_blank" rel="noreferrer">{t("How it works and its limits")}</a>
        </p>
        {notice && <p class="mt-2 text-success">{notice} {t("ZimaOS storage service restarted. Reload the ZimaOS Storage page (Ctrl+F5).")}</p>}
      </div>
      {scan.ghosts.length > 0 && (
        <div class="grid gap-3 md:grid-cols-2">
          {scan.ghosts.map((g) => (
            <GhostCard key={g.key} g={g} scan={scan} onDone={async (msg) => { setNotice(msg); await load(); }} />
          ))}
        </div>
      )}
      {backups.length > 0 && (
        <div class="card-z !p-4">
          <div class="kicker !text-[0.65rem]">{t("Recent removals")}</div>
          {backups.map((b) => (
            <div key={b.id} class="row">
              <div class="min-w-0 flex-1">
                <span class="font-medium">{b.name}</span> <span class="text-xs muted num">UUID {short(b.uuid)}… · {relTime(b.at)}</span>
              </div>
              <button type="button" class="btn btn-xs btn-ghost" disabled={busy === b.id} onClick={() => restore(b.id)}>
                {busy === b.id && <span class="loading loading-spinner loading-xs" />}
                {t("Restore")}
              </button>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
