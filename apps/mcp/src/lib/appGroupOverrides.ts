// Surcharges manuelles du regroupement : fichier JSON dans le dossier de données (app-groups.json).
import fs from "node:fs";
import path from "node:path";
import { dataDir, writePrivateFile } from "./dataDir.js";
import type { GroupOverrides } from "./appGroups.js";

const ID_RE = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/;

function file(env: NodeJS.ProcessEnv = process.env) {
  return path.join(dataDir(env), "app-groups.json");
}

/** Nettoie une entrée venant de l'API : seules les formes connues sont gardées. */
export function sanitizeOverrides(raw: unknown): GroupOverrides {
  const out: GroupOverrides = { groups: {}, containers: {} };
  const r = (raw && typeof raw === "object" ? raw : {}) as any;
  for (const [id, v] of Object.entries(r.groups || {})) {
    if (!ID_RE.test(id) || !v || typeof v !== "object") continue;
    const g: { name?: string; hidden?: boolean } = {};
    const name = typeof (v as any).name === "string" ? (v as any).name.replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(0, 80) : "";
    if (name) g.name = name;
    if ((v as any).hidden === true) g.hidden = true;
    if (Object.keys(g).length) out.groups![id] = g;
  }
  for (const [name, v] of Object.entries(r.containers || {})) {
    if (!ID_RE.test(name) || !v || typeof v !== "object") continue;
    const c: { group?: string | null; hidden?: boolean } = {};
    const grp = (v as any).group;
    if (grp === null) c.group = null;
    else if (typeof grp === "string" && ID_RE.test(grp)) c.group = grp;
    if ((v as any).hidden === true) c.hidden = true;
    if (Object.keys(c).length) out.containers![name] = c;
  }
  return out;
}

export function loadOverrides(env: NodeJS.ProcessEnv = process.env): GroupOverrides {
  try {
    return sanitizeOverrides(JSON.parse(fs.readFileSync(file(env), "utf8")));
  } catch {
    return { groups: {}, containers: {} };
  }
}

export function saveOverrides(raw: unknown, env: NodeJS.ProcessEnv = process.env): GroupOverrides {
  const clean = sanitizeOverrides(raw);
  writePrivateFile(file(env), JSON.stringify(clean, null, 2));
  return clean;
}
