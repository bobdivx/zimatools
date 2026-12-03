import { t } from "../lib/i18n";
import type { ComponentChildren } from "preact";
import { useEffect, useRef, useState } from "preact/hooks";
import { initials, isIconUrl } from "../lib/api";
import { useAnimatedNumber } from "../lib/motion";

export function AnimatedNumber({
  value,
  decimals = 0,
  fallback = "—",
}: {
  value: number | null | undefined;
  decimals?: number;
  fallback?: string;
}) {
  const v = useAnimatedNumber(value);
  if (v == null) return <span class="num">{fallback}</span>;
  return <span class="num">{v.toFixed(decimals)}</span>;
}

export function Skeleton({ class: cls = "", style }: { class?: string; style?: Record<string, string> }) {
  return <div class={`skeleton ${cls}`} style={style} aria-hidden="true" />;
}

export function Dot({ tone = "", pulse = false }: { tone?: "ok" | "warn" | "bad" | ""; pulse?: boolean }) {
  return <span class={`dot ${tone} ${pulse ? "pulse" : ""}`} aria-hidden="true" />;
}

export function Chevron({ open }: { open: boolean }) {
  return (
    <svg class={`chev ${open ? "open" : ""}`} width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
      <path d="m9 6 6 6-6 6" />
    </svg>
  );
}

/** Zone repliable avec animation de hauteur (progressive disclosure). */
export function Collapse({ open, children }: { open: boolean; children: ComponentChildren }) {
  return (
    <div class={`disclosure-body ${open ? "open" : ""}`} aria-hidden={!open}>
      <div>{children}</div>
    </div>
  );
}

export function Disclosure({
  title,
  hint,
  children,
  defaultOpen = false,
}: {
  title: string;
  hint?: ComponentChildren;
  children: ComponentChildren;
  defaultOpen?: boolean;
}) {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <div>
      <button type="button" class="disc-trigger" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
        <span class="font-semibold text-[0.95rem]">{title}</span>
        <span class="flex items-center gap-2 muted text-sm">
          {hint}
          <Chevron open={open} />
        </span>
      </button>
      <Collapse open={open}>
        <div class="pt-4">{children}</div>
      </Collapse>
    </div>
  );
}

export function CopyButton({ text, label = t("Copy"), class: cls = "btn-ghost" }: { text: string; label?: string; class?: string }) {
  const [copied, setCopied] = useState(false);
  async function onCopy() {
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      const ta = document.createElement("textarea");
      ta.value = text;
      document.body.appendChild(ta);
      ta.select();
      try {
        document.execCommand("copy");
      } catch {
        /* ignore */
      }
      ta.remove();
    }
    setCopied(true);
    setTimeout(() => setCopied(false), 1600);
  }
  return (
    <button type="button" class={`btn btn-sm ${cls}`} onClick={onCopy} disabled={!text}>
      {copied ? t("Copied ✓") : label}
    </button>
  );
}

/** Icône d'app : essaie chaque source (label CasaOS, logo connu), puis l'avatar à initiales. */
export function AppIcon({
  title,
  icon,
  sources,
  small,
}: {
  title: string;
  icon?: string | null;
  sources?: string[];
  small?: boolean;
}) {
  const list = sources ?? (isIconUrl(icon) ? [icon!] : []);
  const key = list.join("|");
  const [failed, setFailed] = useState(0);
  const [lastKey, setLastKey] = useState(key);
  if (lastKey !== key) {
    setLastKey(key);
    setFailed(0);
  }
  const src = list[failed];
  return (
    <div class={`app-icon ${small ? "sm" : ""} ${src ? "has-img" : ""}`} title={title} aria-hidden="true">
      {src ? (
        <img src={src} alt="" loading="lazy" decoding="async" referrerpolicy="no-referrer" onError={() => setFailed((n) => n + 1)} />
      ) : (
        <span>{initials(title)}</span>
      )}
    </div>
  );
}

/* Toasts : petit système sans contexte, un seul conteneur monté par page. */
type Toast = { id: number; text: string; err?: boolean; out?: boolean };
let pushToast: ((text: string, err?: boolean) => void) | null = null;

export function toast(text: string, err = false) {
  pushToast?.(text, err);
}

export function Toasts() {
  const [items, setItems] = useState<Toast[]>([]);
  const seq = useRef(0);
  useEffect(() => {
    pushToast = (text, err) => {
      const id = ++seq.current;
      setItems((p) => [...p.slice(-2), { id, text, err }]);
      setTimeout(() => setItems((p) => p.map((t) => (t.id === id ? { ...t, out: true } : t))), 3600);
      setTimeout(() => setItems((p) => p.filter((t) => t.id !== id)), 3900);
    };
    return () => {
      pushToast = null;
    };
  }, []);
  return (
    <div class="toasts" role="status" aria-live="polite">
      {items.map((t) => (
        <div key={t.id} class={`toast ${t.err ? "err" : ""} ${t.out ? "out" : ""}`}>
          {t.text}
        </div>
      ))}
    </div>
  );
}

export function ErrorBanner({ error }: { error: string | null }) {
  if (!error) return null;
  return <div class="banner fade-in mb-5">{t("API unreachable ({error}). Retrying automatically…", { error })}</div>;
}

export function relTime(iso: string | null | undefined): string {
  if (!iso) return t("never");
  const s = Math.round((Date.now() - new Date(iso).getTime()) / 1000);
  if (!Number.isFinite(s)) return "—";
  if (s < 45) return t("just now");
  if (s < 3600) return t("{n} min ago", { n: Math.round(s / 60) });
  if (s < 86400) return t("{n} h ago", { n: Math.round(s / 3600) });
  return t("{n} d ago", { n: Math.round(s / 86400) });
}

const EMPTY_ICONS: Record<string, string> = {
  apps: "M4 4h7v7H4zM13 4h7v7h-7zM4 13h7v7H4zM13 13h7v7h-7z",
  disk: "M4 6c0-1.7 3.6-3 8-3s8 1.3 8 3v12c0 1.7-3.6 3-8 3s-8-1.3-8-3zM4 6c0 1.7 3.6 3 8 3s8-1.3 8-3",
  search: "M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14zM20 20l-4-4",
  plug: "M9 3v5M15 3v5M6 8h12v3a6 6 0 0 1-12 0zM12 17v4",
  box: "M12 3 20 7.5v9L12 21l-8-4.5v-9zM4 7.5 12 12l8-4.5M12 12v9",
};

/** État vide : icône, titre, explication et action facultative. */
export function EmptyState({
  icon = "box",
  title,
  hint,
  children,
}: {
  icon?: keyof typeof EMPTY_ICONS | string;
  title: string;
  hint?: string;
  children?: ComponentChildren;
}) {
  return (
    <div class="empty-state fade-in">
      <div class="empty-ico">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <path d={EMPTY_ICONS[icon] || EMPTY_ICONS.box} />
        </svg>
      </div>
      <h3>{title}</h3>
      {hint && <p class="text-sm max-w-sm">{hint}</p>}
      {children}
    </div>
  );
}
