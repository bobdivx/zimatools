// Mini i18n : les chaînes du code sont en anglais (langue par défaut) ; `fr.ts` les traduit.
// Langue : choix mémorisé (localStorage) sinon langue du navigateur ; les pages sont rendues
// côté navigateur uniquement (client:only), donc pas de décalage d'hydratation.
import { FR } from "./fr";

export type Lang = "en" | "fr";
const KEY = "zt-lang";

function detect(): Lang {
  if (typeof window === "undefined") return "en";
  try {
    const saved = localStorage.getItem(KEY);
    if (saved === "en" || saved === "fr") return saved;
  } catch {
    /* stockage indisponible */
  }
  return /^fr\b/i.test(navigator.language || "") ? "fr" : "en";
}

export const lang: Lang = detect();

/** Traduit `en` ; `{nom}` est remplacé par vars.nom. Une clé sans traduction reste en anglais. */
export function t(en: string, vars?: Record<string, string | number>): string {
  let out = lang === "fr" ? (FR[en] ?? en) : en;
  if (vars) for (const [k, v] of Object.entries(vars)) out = out.split(`{${k}}`).join(String(v));
  return out;
}

export function setLang(next: Lang) {
  try {
    localStorage.setItem(KEY, next);
  } catch {
    /* ignore */
  }
  location.reload();
}
