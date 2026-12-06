import { Modal } from "./Modal";
import { t } from "../i18n";


interface TrustDialogProps {
  /** Çalışma klasörü; boşsa oturum ev dizininde açılır. */
  cwd: string;
  onConfirm: () => void;
  onDecline: () => void;
}

/**
 * Claude Code'un terminalde sorduğu "hızlı güvenlik kontrolü" onayının
 * uygulama içi hâli.
 *
 * Yeni bir oturum açılacak klasör `~/.claude.json` içinde güvenilir
 * işaretli değilse gösterilir. Onay klasöre özgü olarak dosyaya yazılır;
 * aynı klasör için bir daha sorulmaz (terminaldeki davranışla aynı).
 */
export function TrustDialog({ cwd, onConfirm, onDecline }: TrustDialogProps) {
  const dir = cwd.trim() || "ev dizini";

  return (
    <Modal
      title={t("Hızlı güvenlik kontrolü")}
      subtitle={t("Çalışma klasörü güven onayı")}
      onClose={onDecline}
      width={560}
      footer={
        <>
          <button className="ghost-btn lg" onClick={onDecline}>
            {" "}{t("Hayır, vazgeç")}{" "}</button>
          <button className="primary-btn" onClick={onConfirm}>
            {" "}{t("Evet, bu klasöre güveniyorum")}{" "}</button>
        </>
      }
    >
      <div className="permission-body">
        <p className="permission-text">
          {" "}{t("Bu, senin oluşturduğun ya da güvendiğin bir proje mi? (Kendi kodun, iyi bilinen bir açık kaynak projesi veya ekibinden birinin çalışması gibi.) Değilse, devam etmeden önce bu klasörde neler olduğuna göz at.")}{" "}</p>

        <pre className="permission-code">
          <code>{dir}</code>
        </pre>

        <p className="permission-text">
          {" "}{t("DOR bu klasördeki dosyaları okuyabilir, düzenleyebilir ve çalıştırabilir. Onaylarsan Claude Code bu klasör için bu soruyu bir daha sormaz.")}{" "}</p>

        <div className="permission-hint">
          {" "}{t("Bu onay, terminalde")}{" "}<code>claude</code> {" "}{t("komutunun sorduğu “bu klasöre güveniyor musun?” sorusuyla aynıdır ve aynı dosyaya kaydedilir.")}{" "}</div>
      </div>
    </Modal>
  );
}
