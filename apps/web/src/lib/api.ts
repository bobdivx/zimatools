import { t } from "./i18n";
/** Préfixe de la gateway ZimaOS quand l'UI est ouverte via http://<nas>:90/v2/zimatools (sinon ""). */
export function pathPrefix() {
  if (typeof location === "undefined") return "";
  return location.pathname.match(/^\/v2\/zimatools(?=\/|$)/)?.[0] ?? "";
}

/** Chemin interne de l'UI (page ou API) avec le préfixe éventuel de la gateway. */
export function href(path: string) {
  return pathPrefix() + path;
}

export function apiBase() {
  const env = import.meta.env.PUBLIC_API_URL;
  if (env) return env.replace(/\/$/, "");
  // Same-origin: le serveur web proxifie /api et /health vers mcp (préfixe gateway inclus).
  return pathPrefix();
}

export async function jsonFetch(path: string, init?: RequestInit) {
  const res = await fetch(`${apiBase()}${path}`, {
    ...init,
    headers: { "Content-Type": "application/json", ...(init?.headers || {}) },
  });
  if (res.status === 401) throw new Error(t("admin session required"));
  if (!res.ok) throw new Error(`${res.status} ${res.statusText}`);
  return res.json();
}

export function initials(title: string) {
  const parts = title.replace(/^[^a-zA-Z0-9]+/, "").split(/[\s._-]+/).filter(Boolean);
  const letters = (parts[0]?.[0] || "?") + (parts[1]?.[0] || parts[0]?.[1] || "");
  return letters.toUpperCase().slice(0, 2);
}

export function isIconUrl(icon?: string | null) {
  if (!icon) return false;
  return /^(https?:|data:|\/)/i.test(icon);
}

/** Like jsonFetch but keeps the server's `error` message on 4xx/5xx. */
export async function sendJson(path: string, method: string, body?: unknown) {
  const res = await fetch(`${apiBase()}${path}`, {
    method,
    headers: { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (res.status === 401) throw new Error(t("admin session required"));
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data?.error || `${res.status} ${res.statusText}`);
  return data;
}
