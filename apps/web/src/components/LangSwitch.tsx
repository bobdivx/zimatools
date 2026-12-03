import { lang, setLang } from "../lib/i18n";

/** Sélecteur de langue EN / FR (mémorisé, recharge la page). */
export default function LangSwitch() {
  return (
    <div class="lang-switch" role="group" aria-label="Language">
      {(["en", "fr"] as const).map((l) => (
        <button key={l} type="button" aria-pressed={lang === l} onClick={() => lang !== l && setLang(l)}>
          {l.toUpperCase()}
        </button>
      ))}
    </div>
  );
}
