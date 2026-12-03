import { execFile } from "node:child_process";
import { accessSync, constants } from "node:fs";
import { join } from "node:path";

/** Result of a host command. `code` is the process exit status (smartctl uses it as a bit mask). */
export interface ExecResult {
  code: number;
  stdout: string;
  stderr: string;
  /** true when the binary could not be found / executed */
  missing?: boolean;
  timedOut?: boolean;
}

export type Exec = (cmd: string, args: string[], opts?: { timeoutMs?: number }) => Promise<ExecResult>;

/** ZimaOS keeps admin tools in /usr/sbin, which is not always in the service PATH. */
const EXTRA_PATHS = ["/usr/sbin", "/sbin", "/usr/bin", "/bin", "/usr/local/sbin", "/usr/local/bin"];

const whichCache = new Map<string, string | null>();

export function which(bin: string, env: NodeJS.ProcessEnv = process.env): string | null {
  if (bin.includes("/")) return bin;
  if (whichCache.has(bin)) return whichCache.get(bin)!;
  const dirs = [...(env.PATH || "").split(":").filter(Boolean), ...EXTRA_PATHS];
  let found: string | null = null;
  for (const dir of dirs) {
    try {
      accessSync(join(dir, bin), constants.X_OK);
      found = join(dir, bin);
      break;
    } catch {
      /* next */
    }
  }
  whichCache.set(bin, found);
  return found;
}

/** Runs a binary WITHOUT a shell (arguments are never interpreted), with a hard timeout. */
export const hostExec: Exec = (cmd, args, opts = {}) => {
  const path = which(cmd);
  if (!path) return Promise.resolve({ code: 127, stdout: "", stderr: `${cmd}: not found`, missing: true });
  return new Promise((resolve) => {
    execFile(
      path,
      args,
      { timeout: opts.timeoutMs ?? 15_000, maxBuffer: 16 * 1024 * 1024, env: { ...process.env, LC_ALL: "C" } },
      (err: any, stdout, stderr) => {
        if (!err) return resolve({ code: 0, stdout: String(stdout), stderr: String(stderr) });
        if (err.code === "ENOENT" || err.code === "EACCES") {
          return resolve({ code: 127, stdout: "", stderr: String(err.message), missing: true });
        }
        const timedOut = Boolean(err.killed && err.signal);
        resolve({
          code: typeof err.code === "number" ? err.code : 1,
          stdout: String(stdout ?? ""),
          stderr: String(stderr ?? err.message ?? ""),
          timedOut,
        });
      },
    );
  });
};

/** Runs async tasks with a concurrency limit, keeping the input order. */
export async function mapLimit<T, R>(items: T[], limit: number, fn: (item: T, i: number) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i], i);
    }
  });
  await Promise.all(workers);
  return out;
}
