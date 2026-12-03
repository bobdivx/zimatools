// Containers ZimaTools must never update or recreate automatically.
import fs from "node:fs";
import path from "node:path";
import { dataDir, writePrivateFile } from "./dataDir.js";

export const DEFAULT_PROTECTED = ["ollama", "popcornn-server", "zimatools*", "devforge*"];

interface ProtectionFile {
  protect?: string[];
}

function configPath(env: NodeJS.ProcessEnv = process.env) {
  return path.join(dataDir(env), "app-updates.json");
}

/** `*` wildcard, case-insensitive, whole name. */
export function globMatch(pattern: string, name: string): boolean {
  const p = pattern.trim().toLowerCase();
  if (!p) return false;
  const re = new RegExp("^" + p.split("*").map((s) => s.replace(/[.+?^${}()|[\]\\]/g, "\\$&")).join(".*") + "$");
  return re.test(name.replace(/^\//, "").toLowerCase());
}

/**
 * Effective list = saved list (defaults on first use) + ZIMATOOLS_UPDATE_PROTECT (comma separated,
 * always added, cannot be removed from the UI).
 */
export function protectionList(env: NodeJS.ProcessEnv = process.env): { patterns: string[]; saved: string[]; fromEnv: string[] } {
  let saved = DEFAULT_PROTECTED;
  try {
    const raw = JSON.parse(fs.readFileSync(configPath(env), "utf8")) as ProtectionFile;
    if (Array.isArray(raw.protect)) saved = raw.protect.map(String).map((s) => s.trim()).filter(Boolean);
  } catch {
    /* defaults */
  }
  const fromEnv = (env.ZIMATOOLS_UPDATE_PROTECT || "").split(",").map((s) => s.trim()).filter(Boolean);
  return { patterns: [...new Set([...saved, ...fromEnv])], saved, fromEnv };
}

export function isProtected(name: string, env: NodeJS.ProcessEnv = process.env): boolean {
  return protectionList(env).patterns.some((p) => globMatch(p, name));
}

export function saveProtectionList(patterns: string[], env: NodeJS.ProcessEnv = process.env) {
  const clean = [...new Set(patterns.map((s) => String(s).trim()).filter((s) => s && s.length <= 128 && /^[A-Za-z0-9_.*-]+$/.test(s)))];
  writePrivateFile(configPath(env), JSON.stringify({ protect: clean }, null, 2));
  return protectionList(env);
}
