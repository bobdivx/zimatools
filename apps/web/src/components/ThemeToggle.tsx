import { useEffect, useState } from "preact/hooks";
import { t } from "../lib/i18n";
import { applyMode, storedMode, type ThemeMode } from "../lib/theme";

const ORDER: ThemeMode[] = ["auto", "light", "dark"];
const LABEL: Record<ThemeMode, string> = { auto: "Theme: automatic", light: "Theme: light", dark: "Theme: dark" };

function Icon({ mode }: { mode: ThemeMode }) {
  if (mode === "light")
    return (
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
        <circle cx="12" cy="12" r="4" />
        <path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4" />
      </svg>
    );
  if (mode === "dark")
    return (
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
        <path d="M20 14.5A8 8 0 0 1 9.5 4a8 8 0 1 0 10.5 10.5Z" />
      </svg>
    );
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
      <circle cx="12" cy="12" r="8.5" />
      <path d="M12 3.5v17a8.5 8.5 0 0 0 0-17Z" fill="currentColor" />
    </svg>
  );
}

/** Bascule auto → clair → sombre (sans rechargement). */
export default function ThemeToggle() {
  const [mode, setMode] = useState<ThemeMode>("auto");
  useEffect(() => {
    setMode(storedMode());
    const mq = matchMedia("(prefers-color-scheme: light)");
    const onChange = () => storedMode() === "auto" && applyMode("auto");
    mq.addEventListener?.("change", onChange);
    return () => mq.removeEventListener?.("change", onChange);
  }, []);
  const next = ORDER[(ORDER.indexOf(mode) + 1) % ORDER.length];
  return (
    <button
      type="button"
      class="theme-toggle"
      title={t(LABEL[mode])}
      aria-label={t(LABEL[mode])}
      onClick={() => {
        applyMode(next);
        setMode(next);
      }}
    >
      <Icon mode={mode} />
    </button>
  );
}
