import { readFileSync } from "node:fs";
import { join } from "node:path";

/**
 * Version réelle de l'application (jamais une constante en dur) :
 *  1. module ZimaOS : `<ZIMATOOLS_ROOT>/VERSION.json` écrit par module/build.sh (= tag `module-v*`) ;
 *  2. sinon `apps/mcp/package.json` (présent à côté de `dist/` en Docker comme dans le module) ;
 *  3. sinon "unknown".
 */
export function resolveAppVersion(env: NodeJS.ProcessEnv = process.env, pkgPath?: string): string {
  const root = env.ZIMATOOLS_ROOT || (env.ZIMATOOLS_RUNTIME === "zimaos-module" ? "/usr/lib/zimatools" : "");
  const candidates: string[] = [];
  if (root) candidates.push(join(root, "VERSION.json"));
  candidates.push(pkgPath ?? new URL("../../package.json", import.meta.url).pathname);
  for (const file of candidates) {
    try {
      const v = JSON.parse(readFileSync(file, "utf8"))?.version;
      if (typeof v === "string" && v.trim()) return v.trim();
    } catch {
      /* suivant */
    }
  }
  return "unknown";
}

export const APP_VERSION = resolveAppVersion();
