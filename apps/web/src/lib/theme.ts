/** Thème : "auto" suit le système, sinon clair / sombre forcé. Mémorisé dans localStorage (zt-mode). */
export type ThemeMode = "auto" | "light" | "dark";

const KEY = "zt-mode";

export function storedMode(): ThemeMode {
  try {
    const v = localStorage.getItem(KEY);
    if (v === "light" || v === "dark" || v === "auto") return v;
  } catch {}
  return "auto";
}

export function resolvedMode(mode: ThemeMode = storedMode()): "light" | "dark" {
  if (mode !== "auto") return mode;
  return typeof matchMedia !== "undefined" && matchMedia("(prefers-color-scheme: light)").matches ? "light" : "dark";
}

export function applyMode(mode: ThemeMode) {
  try {
    localStorage.setItem(KEY, mode);
  } catch {}
  const r = resolvedMode(mode);
  const html = document.documentElement;
  html.dataset.mode = r;
  html.dataset.theme = r === "light" ? "zima-light" : "zima";
  document.querySelector('meta[name="theme-color"]')?.setAttribute("content", r === "light" ? "#e9ebee" : "#060708");
  window.dispatchEvent(new CustomEvent("zt-mode", { detail: r }));
}

/** Lit une variable CSS du thème courant (pour Chart.js). */
export function cssVar(name: string, fallback = "") {
  if (typeof document === "undefined") return fallback;
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim() || fallback;
}
