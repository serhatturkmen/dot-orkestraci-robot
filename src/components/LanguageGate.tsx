import { APP_VERSION } from "../api";
import { LANGUAGES, type Language } from "../i18n";

interface LanguageGateProps {
  onPick: (language: Language) => void;
}

/**
 * İlk açılışta gösterilen dil seçimi. Kurulum sihirbazı yerine uygulama
 * içinde sorulur; böylece Windows, Linux ve tarayıcı önizlemesinde aynı
 * davranış geçerli olur.
 */
export function LanguageGate({ onPick }: LanguageGateProps) {
  return (
    <div className="language-gate">
      <div className="language-card">
        <img src="/logo.svg" alt="" className="language-logo" />
        <div className="language-brand">
          <h1>Dot Orkestraci Robot</h1>
          <span>v{APP_VERSION}</span>
        </div>
        <p className="language-lead">
          Dil seçin <span>·</span> Choose your language
        </p>
        <div className="language-grid">
          {LANGUAGES.map((language) => (
            <button
              key={language.id}
              type="button"
              className="language-option"
              onClick={() => onPick(language.id)}
            >
              <span className="language-name">{language.label}</span>
              <span className="language-code">{language.locale}</span>
            </button>
          ))}
        </div>
        <p className="language-note">
          Dili daha sonra <strong>Ayarlar → Genel</strong> bölümünden
          değiştirebilirsiniz.
          <br />
          You can change the language later in <strong>Settings → General</strong>.
        </p>
      </div>
    </div>
  );
}
