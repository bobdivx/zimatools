import fs from "node:fs";
import path from "node:path";

/** ZimaTools data directory (module: /DATA/AppData/zimatools, Docker: /data). */
export function dataDir(env: NodeJS.ProcessEnv = process.env): string {
  if (env.ZIMATOOLS_DATA_DIR) return env.ZIMATOOLS_DATA_DIR;
  try {
    if (fs.existsSync("/data") || process.platform !== "win32") return "/data";
  } catch {
    /* ignore */
  }
  return path.join(process.cwd(), ".data");
}

/** Creates a root-only directory (0700) — backups may contain environment secrets. */
export function ensurePrivateDir(dir: string) {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  try {
    fs.chmodSync(dir, 0o700);
  } catch {
    /* not owner */
  }
}

export function writePrivateFile(file: string, content: string | Buffer) {
  ensurePrivateDir(path.dirname(file));
  const tmp = `${file}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, content, { mode: 0o600 });
  fs.renameSync(tmp, file);
}
