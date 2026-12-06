import type { ReleaseNote } from "../releases";
import { IconSpark } from "./Icons";
import { t } from "../i18n";


interface ReleaseNotesPageProps {
  version: string;
  releases: ReleaseNote[];
  onClose: () => void;
}

/** Güncelleme sonrası yenilikleri ayrı bir sayfada (sekmede) tanıtır. */
export function ReleaseNotesPage({ version, releases, onClose }: ReleaseNotesPageProps) {
  const single = releases.length === 1;

  return (
    <section className="release-page">
      <div className="release-page-inner">
        <header className="release-page-head">
          <span className="release-page-kicker">{t("Güncelleme")}</span>
          <h2>{t("Yenilikler")}</h2>
          <p>{t("Sürüm")}{" "}{version} {" "}{t("yüklendi")}</p>
        </header>

        <div className="release-body">
          <p className="release-intro">
            {single
              ? t("Uygulama güncellendi. Bu sürümdeki yeniliklere göz at:")
              : t("Sen yokken birkaç sürüm yüklendi. Eklenenler:")}
          </p>

          {releases.map((release) => (
            <section className="release-item" key={release.version}>
              <div className="release-head">
                <span className="release-version">{t("v")}{release.version}</span>
                <span className="release-title">{t(release.title)}</span>
                {release.date ? <span className="release-date">{t(release.date)}</span> : null}
              </div>

              <ul className="release-list">
                {release.highlights.map((item) => (
                  <li key={item}>
                    <IconSpark size={13} className="release-bullet" />
                    <span>{t(item)}</span>
                  </li>
                ))}
              </ul>

              {release.notes && release.notes.length > 0 ? (
                <div className="release-notes">
                  {release.notes.map((note) => (
                    <p key={note}>{t(note)}</p>
                  ))}
                </div>
              ) : null}
            </section>
          ))}
        </div>

        <footer className="release-page-footer">
          <button className="primary-btn" onClick={onClose}>
            {" "}{t("Anladım")}{" "}</button>
        </footer>
      </div>
    </section>
  );
}
