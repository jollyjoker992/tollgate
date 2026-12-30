import { LANGUAGES, setLanguage, useLanguage, useStrings } from '../lib/i18n';

/**
 * Changes the app's language. `full` lists every language by its own name;
 * the compact form is one button that switches to the other language.
 */
export function LanguageSwitch({ full = false }: { full?: boolean }) {
  const current = useLanguage();
  const t = useStrings();

  if (full) {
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
  const other = LANGUAGES.find((l) => l.id !== current)!;
  return (
    <button type="button" className="ghost language-toggle" lang={other.id} onClick={() => setLanguage(other.id)} aria-label={other.name} title={other.name}>
      {other.id.toUpperCase()}
    </button>
  );
}
