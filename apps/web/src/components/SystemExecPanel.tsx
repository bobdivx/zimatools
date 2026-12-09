import { useEffect, useState } from "preact/hooks";
import { apiBase, jsonFetch } from "../lib/api";
import { t } from "../lib/i18n";
import { Disclosure, ErrorBanner, Skeleton, Toasts, toast } from "./ui";

interface ExecSettings {
  enabled: boolean;
  denyPatterns: string[];
  defaultDenyPatterns: string[];
  updatedAt: string | null;
  updatedBy: string | null;
  tampered: boolean;
  locked: boolean;
  adminPassword: boolean;
  canEdit: boolean;
  runtime: string;
  runsAsRoot: boolean;
  limits: { defaultTimeoutSec: number; maxTimeoutSec: number; maxOutputBytes: number };
}

interface AuditEntry {
  id: string;
  at: string;
  who: string;
  event: "start" | "finish" | "refused" | "settings";
  command?: string;
  root?: boolean;
  background?: boolean;
  status?: string;
  exitCode?: number | null;
  durationMs?: number;
  reason?: string;
  enabled?: boolean;
}

const fmtTime = (iso: string) => {
  try {
    return new Date(iso).toLocaleString();
  } catch {
    return iso;
  }
};

function outcome(e: AuditEntry): { text: string; tone: string } {
  if (e.event === "settings") return { text: e.enabled ? t("enabled") : t("disabled"), tone: e.enabled ? "warn" : "ok" };
  if (e.event === "refused") return { text: t("refused") + (e.reason ? " · " + e.reason : ""), tone: "muted" };
  if (e.event === "start") return { text: t("started") + (e.background ? " · " + t("background") : ""), tone: "" };
  const tone = e.status === "ok" ? "ok" : "warn";
  const code = e.exitCode == null ? "" : " · " + t("exit {n}", { n: e.exitCode });
  const dur = e.durationMs == null ? "" : " · " + (e.durationMs / 1000).toFixed(1) + " s";
  return { text: (e.status || "") + code + dur, tone };
}

/** MCP page › Commands: enable system.exec (admin session only), deny list, audit log. */
export default function SystemExecPanel() {
  const [s, setS] = useState<ExecSettings | null>(null);
  const [audit, setAudit] = useState<AuditEntry[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [understood, setUnderstood] = useState(false);
  const [deny, setDeny] = useState("");
  const [busy, setBusy] = useState(false);

  async function load() {
    try {
      const [settings, a] = await Promise.all([jsonFetch("/api/system/exec/settings"), jsonFetch("/api/system/exec/audit?limit=100")]);
      setS(settings);
      setDeny((settings.denyPatterns || []).join("\n"));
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
      const res = await fetch(apiBase() + "/api/system/exec/settings", {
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
    <section class="card-z mt-5" id="commands">
      <Toasts />
      <ErrorBanner error={error} />
      <div class="flex flex-wrap items-center justify-between gap-3">
        <div class="min-w-0">
          <div class="kicker">system.exec</div>
          <h2 class="text-lg font-semibold mt-1">{t("Commands on the NAS")}</h2>
        </div>
        <span class={"chip " + (s.enabled ? "warn" : "ok")}>{s.enabled ? t("Enabled") : t("Disabled")}</span>
      </div>
      <p class="text-sm muted mt-2">
        {t("Lets an AI agent connected over MCP run shell commands on the NAS, optionally as root (system.exec, system.exec_status).")}
      </p>

      <div class="alert alert-warning mt-4 text-sm">
        <span>
          {t("Warning: when enabled, anyone holding a valid MCP token for this ZimaTools (exposed on the internet) can run commands as root on your NAS. The deny list only blocks a few known mistakes: it is NOT a sandbox. Enable it only while you need it, then turn it off.")}
        </span>
      </div>

      {s.tampered && <p class="text-sm mt-3 text-warning">{t("The saved setting was not signed by this admin password (edited by hand or password changed): system.exec is off.")}</p>}
      {s.locked && <p class="text-sm mt-3 muted">{t("Locked off on this NAS by ZIMATOOLS_SYSTEM_EXEC=off.")}</p>}
      {!s.adminPassword && <p class="text-sm mt-3 muted">{t("Set an admin password (ZIMATOOLS_ADMIN_PASSWORD) to be able to enable it.")}</p>}
      {!s.canEdit && <p class="text-sm mt-3 muted">{t("Only the admin dashboard session can change this (MCP and API tokens cannot).")}</p>}
      {!s.runsAsRoot && <p class="text-sm mt-3 muted">{t("ZimaTools does not run as root here ({runtime}): root=true will be refused.", { runtime: s.runtime })}</p>}

      <div class="mt-4 flex flex-wrap items-center gap-3">
        {s.enabled ? (
          <button type="button" class="btn btn-sm" disabled={busy || !s.canEdit} onClick={() => put({ enabled: false }, t("system.exec disabled"))}>
            {t("Disable")}
          </button>
        ) : confirming ? (
          <div class="grid gap-2">
            <label class="flex items-center gap-2 text-sm">
              <input type="checkbox" class="checkbox checkbox-sm" checked={understood} onChange={(e) => setUnderstood(e.currentTarget.checked)} />
              {t("I understand that AI agents will be able to run any command as root on this NAS.")}
            </label>
            <div class="flex gap-2">
              <button type="button" class="btn btn-sm btn-warning" disabled={busy || !understood} onClick={() => put({ enabled: true, confirm: true }, t("system.exec enabled"))}>
                {t("Enable system.exec")}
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
          {t("Timeout {d} s by default, {m} s max · output capped at {k} KiB", {
            d: s.limits.defaultTimeoutSec,
            m: s.limits.maxTimeoutSec,
            k: Math.round(s.limits.maxOutputBytes / 1024),
          })}
          {s.updatedAt ? " · " + t("changed {when} by {who}", { when: fmtTime(s.updatedAt), who: s.updatedBy || "?" }) : ""}
        </span>
      </div>

      <div class="mt-5">
        <Disclosure title={t("Deny list")} hint={t("regular expressions · guard rail, not a sandbox")}>
          <p class="text-sm muted mb-2">{t("One regular expression per line (case-insensitive), checked against the command without quotes. A match refuses the command.")}</p>
          <textarea class="textarea textarea-bordered w-full font-mono text-xs" rows={6} value={deny} disabled={!s.canEdit} onInput={(e) => setDeny(e.currentTarget.value)} />
          <div class="mt-2 flex gap-2">
            <button type="button" class="btn btn-sm btn-secondary" disabled={busy || !s.canEdit} onClick={() => put({ denyPatterns: deny.split("\n") }, t("Deny list saved"))}>
              {t("Save")}
            </button>
            <button type="button" class="btn btn-sm btn-ghost" disabled={busy || !s.canEdit} onClick={() => setDeny(s.defaultDenyPatterns.join("\n"))}>
              {t("Restore defaults")}
            </button>
          </div>
        </Disclosure>
      </div>

      <div class="mt-5">
        <div class="flex items-center justify-between gap-3">
          <div class="kicker">{t("Audit log")}</div>
          <button type="button" class="btn btn-xs btn-ghost" onClick={() => void load()}>
            {t("Refresh")}
          </button>
        </div>
        {audit.length === 0 ? (
          <p class="text-sm muted mt-2">{t("No command has been run yet.")}</p>
        ) : (
          <div class="overflow-x-auto mt-2">
            <table class="table table-xs">
              <thead>
                <tr>
                  <th>{t("When")}</th>
                  <th>{t("Who")}</th>
                  <th>{t("Command")}</th>
                  <th>{t("Result")}</th>
                </tr>
              </thead>
              <tbody>
                {audit.map((e, i) => {
                  const o = outcome(e);
                  return (
                    <tr key={e.id + ":" + e.event + ":" + i}>
                      <td class="num whitespace-nowrap">{fmtTime(e.at)}</td>
                      <td class="whitespace-nowrap">{e.who}</td>
                      <td class="font-mono text-xs break-all">
                        {e.event === "settings" ? t("settings changed") : e.command}
                        {e.root ? <span class="chip warn ml-2">root</span> : null}
                      </td>
                      <td class={"whitespace-nowrap " + (o.tone === "muted" ? "muted" : o.tone === "warn" ? "text-warning" : "")}>{o.text}</td>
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
