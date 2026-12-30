import { LANGUAGES, setLanguage, useLanguage, useStrings } from '../lib/i18n';

/**
 * Lists every language by its own name. Shown on the sign-in screen, where
 * the settings screen cannot be reached yet.
 */
export function LanguageSwitch() {
  const current = useLanguage();
  const t = useStrings();
  return (
    <div className="languages" role="group" aria-label={t.language}>
      {LANGUAGES.map((l) => (
        <button type="button" key={l.id} lang={l.id} className={l.id === current ? 'current' : ''} aria-pressed={l.id === current} onClick={() => setLanguage(l.id)}>
          {l.name}
        </button>
      ))}
    </div>
  );
}
