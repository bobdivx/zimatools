import { t } from "../lib/i18n";
import { useEffect, useState } from "preact/hooks";
import { apiBase } from "../lib/api";

type Phase = "loading" | "in" | "out" | "unconfigured";

/** Clés utilisées par l'UI ZimaOS/CasaOS (à ajuster quand l'Alpha 2.0 sort). */
const ZIMAOS_TOKEN_KEYS = ["access_token", "casaos_token", "zimaos_token"];

function readZimaosToken(): string | null {
  // Lanceur de tuile ZimaOS (/modules/zimatools/index.html) : le jeton arrive dans
  // le fragment (#zimaos_token=...), jamais envoyé au serveur ni journalisé.
  try {
    const hash = new URLSearchParams(location.hash.replace(/^#/, ""));
    const fromHash = hash.get("zimaos_token");
    if (fromHash) {
      history.replaceState(null, "", location.pathname + location.search);
      return fromHash;
    }
  } catch {
    // ignore
  }
  try {
    for (const key of ZIMAOS_TOKEN_KEYS) {
      const raw = localStorage.getItem(key);
      if (raw && raw.trim()) return raw.trim().replace(/^"|"$/g, "");
    }
  } catch {
    // localStorage indisponible
  }
  return null;
}

export default function AdminGate() {
  const [phase, setPhase] = useState<Phase>("loading");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let cancelled = false;
    fetch(`${apiBase()}/api/session`)
      .then(async (res) => {
        if (!res.ok) return { authenticated: false, passwordConfigured: true };
        return res.json();
      })
      .then(async (data) => {
        if (cancelled) return;
        // Module ZimaOS : si l'UI est servie via la gateway ZimaOS (même origine),
        // le jeton de session ZimaOS est dans localStorage -> échange contre le cookie.
        if (!data.authenticated && data.zimaosAuth) {
          const zimaToken = readZimaosToken();
          if (zimaToken) {
            const res = await fetch(`${apiBase()}/api/session/zimaos`, {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ token: zimaToken }),
            }).catch(() => null);
            if (res?.ok) data.authenticated = true;
          }
        }
        if (cancelled) return;
        if (data.authenticated) setPhase("in");
        else if (data.passwordConfigured === false) setPhase("unconfigured");
        else setPhase("out");
      })
      .catch(() => {
        if (!cancelled) setPhase("out");
      });
    return () => {
      cancelled = true;
    };
  }, []);

  async function submit(event: Event) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(`${apiBase()}/api/session`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ password }),
      });
      if (res.status === 429) {
        setError(t("Too many attempts. Try again in a few minutes."));
        return;
      }
      if (!res.ok) {
        setError(t("Wrong password."));
        return;
      }
      location.reload();
    } catch {
      setError(t("API unreachable."));
    } finally {
      setBusy(false);
    }
  }

  async function logout() {
    await fetch(`${apiBase()}/api/session/logout`, { method: "POST" });
    location.reload();
  }

  // Quand on n'est pas connecté, la page (qui ne ferait que des 401) est masquée par CSS.
  useEffect(() => {
    document.documentElement.dataset.auth = phase;
  }, [phase]);

  if (phase === "loading") return null;

  if (phase === "in") {
    return (
      <button type="button" class="logout-btn fade-in" onClick={logout} title={t("Sign out")}>
        <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
          <path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4M16 17l5-5-5-5M21 12H9" />
        </svg>
        <span>{t("Sign out")}</span>
      </button>
    );
  }

  return (
    <form class="card-z reveal mx-auto mt-10 max-w-md" onSubmit={submit}>
      <div class="zima-logo-mark mb-4">
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none">
          <path d="M12 3 20 8v8l-8 5-8-5V8l8-5Z" stroke="#fff" stroke-width="1.7" />
          <circle cx="12" cy="12" r="2.4" fill="#fff" />
        </svg>
      </div>
      <h2 class="text-xl font-semibold">{t("Login")}</h2>
      <p class="text-sm muted mt-2">
        {t("Docker, apps and the GPU need the admin password (the same one used to authorize an MCP client).")}
      </p>
      {phase === "unconfigured" && (
        <div class="banner mt-4">{t("ZIMATOOLS_ADMIN_PASSWORD is not set: the dashboard cannot open.")}</div>
      )}
      {phase === "out" && (
        <label class="block mt-5">
          <span class="text-sm muted mb-1.5 block">{t("Admin password")}</span>
          <input
            class="input input-bordered w-full"
            type="password"
            name="password"
            autocomplete="current-password"
            value={password}
            onInput={(e) => setPassword((e.target as HTMLInputElement).value)}
            required
          />
        </label>
      )}
      {error && <p class="text-error text-sm mt-3">{error}</p>}
      {phase === "out" && (
        <button class="btn btn-primary w-full mt-5" type="submit" disabled={busy}>
          {busy ? <span class="loading loading-spinner loading-sm" /> : t("Sign in")}
        </button>
      )}
    </form>
  );
}
