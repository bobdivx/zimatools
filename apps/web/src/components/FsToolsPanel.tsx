import { useEffect, useState } from "preact/hooks";
import { apiBase, jsonFetch } from "../lib/api";
import { t } from "../lib/i18n";
import { ErrorBanner, Skeleton, Toasts, toast } from "./ui";

interface FsSettings {
  writeEnabled: boolean;
  updatedAt: string | null;
  updatedBy: string | null;
  tampered: boolean;
  locked: boolean;
  adminPassword: boolean;
  canEdit: boolean;
  roots: { path: string; exists: boolean }[];
  limits: { defaultReadBytes: number; maxReadBytes: number; maxWriteBytes: number };
}

interface FsAuditEntry {
  at: string;
  who: string;
  event: "write" | "edit" | "mkdir" | "refused" | "settings";
  op?: string;
  path?: string;
  bytes?: number;
  reason?: string;
  writeEnabled?: boolean;
}

const fmtTime = (iso: string) => {
  try {
    return new Date(iso).toLocaleString();
  } catch {
    return iso;
  }
};

function describe(e: FsAuditEntry): { what: string; result: string; tone: string } {
  if (e.event === "settings") return { what: t("settings changed"), result: e.writeEnabled ? t("enabled") : t("disabled"), tone: e.writeEnabled ? "warn" : "ok" };
  if (e.event === "refused") return { what: t(e.op || "write"), result: t("refused") + (e.reason ? " · " + e.reason : ""), tone: "muted" };
  return { what: t(e.event), result: e.bytes != null ? e.bytes + " B" : "ok", tone: "" };
}

/** MCP page › Files: allowed roots and the write switch (admin session only), write log. */
export default function FsToolsPanel() {
  const [s, setS] = useState<FsSettings | null>(null);
  const [audit, setAudit] = useState<FsAuditEntry[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [understood, setUnderstood] = useState(false);
  const [busy, setBusy] = useState(false);

  async function load() {
    try {
      const [settings, a] = await Promise.all([jsonFetch("/api/fs/settings"), jsonFetch("/api/fs/audit?limit=50")]);
      setS(settings);
      setAudit(a.entries || []);
      setError(null);
    } catch (e: any) {
      setError(e.message || String(e));
    }
  }

  useEffect(() => {
    void load();
  }, []);

  async function put(body: Record<string, unknown>, done: string) {
    setBusy(true);
    try {
      const res = await fetch(apiBase() + "/api/fs/settings", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const out = await res.json().catch(() => ({}));
      if (res.status === 403) throw new Error(t("Only the admin dashboard session can change this (MCP and API tokens cannot)."));
      if (!res.ok || out.ok === false) throw new Error(out.error || res.status + " " + res.statusText);
      toast(done);
      setConfirming(false);
      setUnderstood(false);
      await load();
    } catch (e: any) {
      toast(e.message || String(e), true);
    } finally {
      setBusy(false);
    }
  }

  if (!s) {
    return (
      <section class="card-z mt-5">
        <ErrorBanner error={error} />
        <Skeleton class="h-24 w-full" />
      </section>
    );
  }

  const blocked = !s.canEdit || s.locked || !s.adminPassword;

  return (
    <section class="card-z mt-5" id="files">
      <Toasts />
      <ErrorBanner error={error} />
      <div class="flex flex-wrap items-center justify-between gap-3">
        <div class="min-w-0">
          <div class="kicker">*_zimaos</div>
          <h2 class="text-lg font-semibold mt-1">{t("Files on the NAS")}</h2>
        </div>
        <span class={"chip " + (s.writeEnabled ? "warn" : "ok")}>{s.writeEnabled ? t("Writing enabled") : t("Read-only")}</span>
      </div>
      <p class="text-sm muted mt-2">
        {t("AI agents connected over MCP can read files under these folders (list, read, search, info). Writing (write, edit, create folder) stays off until you enable it here.")}
      </p>

      <div class="mt-3">
        <div class="kicker">{t("Allowed folders")}</div>
        <div class="mt-1 flex flex-wrap gap-2">
          {s.roots.map((r) => (
            <span key={r.path} class={"chip font-mono " + (r.exists ? "" : "muted")}>
              {r.path}
              {r.exists ? "" : " · " + t("missing")}
            </span>
          ))}
        </div>
        <p class="text-xs muted mt-1">{t("Change them with ZIMATOOLS_FS_ROOTS in zimatools.env. ZimaTools' own data (secrets) is never reachable.")}</p>
      </div>

      <div class="alert alert-warning mt-4 text-sm">
        <span>
          {t("Warning: reading already covers everything under these folders, including app configurations in /DATA/AppData that may contain passwords. When writing is enabled, anyone holding a valid MCP token can also overwrite files there. Enable it only while you need it.")}
        </span>
      </div>

      {s.tampered && <p class="text-sm mt-3 text-warning">{t("The saved setting was not signed by this admin password (edited by hand or password changed): writing is off.")}</p>}
      {s.locked && <p class="text-sm mt-3 muted">{t("Locked off on this NAS by ZIMATOOLS_FS_WRITE=off.")}</p>}
      {!s.adminPassword && <p class="text-sm mt-3 muted">{t("Set an admin password (ZIMATOOLS_ADMIN_PASSWORD) to be able to enable it.")}</p>}
      {!s.canEdit && <p class="text-sm mt-3 muted">{t("Only the admin dashboard session can change this (MCP and API tokens cannot).")}</p>}

      <div class="mt-4 flex flex-wrap items-center gap-3">
        {s.writeEnabled ? (
          <button type="button" class="btn btn-sm" disabled={busy || !s.canEdit} onClick={() => put({ writeEnabled: false }, t("File writing disabled"))}>
            {t("Disable writing")}
          </button>
        ) : confirming ? (
          <div class="grid gap-2">
            <label class="flex items-center gap-2 text-sm">
              <input type="checkbox" class="checkbox checkbox-sm" checked={understood} onChange={(e) => setUnderstood(e.currentTarget.checked)} />
              {t("I understand that AI agents will be able to overwrite files in these folders.")}
            </label>
            <div class="flex gap-2">
              <button type="button" class="btn btn-sm btn-warning" disabled={busy || !understood} onClick={() => put({ writeEnabled: true, confirm: true }, t("File writing enabled"))}>
                {t("Enable writing")}
              </button>
              <button type="button" class="btn btn-sm btn-ghost" onClick={() => setConfirming(false)}>
                {t("Cancel")}
              </button>
            </div>
          </div>
        ) : (
          <button type="button" class="btn btn-sm btn-warning" disabled={busy || blocked} onClick={() => setConfirming(true)}>
            {t("Enable…")}
          </button>
        )}
        <span class="text-xs muted num">
          {t("Max read {r} KiB per call · max write {w} MiB", {
            r: Math.round(s.limits.maxReadBytes / 1024),
            w: Math.round(s.limits.maxWriteBytes / 1024 / 1024),
          })}
          {s.updatedAt ? " · " + t("changed {when} by {who}", { when: fmtTime(s.updatedAt), who: s.updatedBy || "?" }) : ""}
        </span>
      </div>

      <div class="mt-5">
        <div class="flex items-center justify-between gap-3">
          <div class="kicker">{t("Write log")}</div>
          <button type="button" class="btn btn-xs btn-ghost" onClick={() => void load()}>
            {t("Refresh")}
          </button>
        </div>
        {audit.length === 0 ? (
          <p class="text-sm muted mt-2">{t("No write yet.")}</p>
        ) : (
          <div class="overflow-x-auto mt-2">
            <table class="table table-xs">
              <thead>
                <tr>
                  <th>{t("When")}</th>
                  <th>{t("Who")}</th>
                  <th>{t("Path")}</th>
                  <th>{t("Result")}</th>
                </tr>
              </thead>
              <tbody>
                {audit.map((e, i) => {
                  const d = describe(e);
                  return (
                    <tr key={e.at + ":" + i}>
                      <td class="num whitespace-nowrap">{fmtTime(e.at)}</td>
                      <td class="whitespace-nowrap">{e.who}</td>
                      <td class="font-mono text-xs break-all">
                        {e.path || d.what}
                        {e.path ? <span class="chip ml-2">{d.what}</span> : null}
                      </td>
                      <td class={"whitespace-nowrap " + (d.tone === "muted" ? "muted" : d.tone === "warn" ? "text-warning" : "")}>{d.result}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </section>
  );
}
