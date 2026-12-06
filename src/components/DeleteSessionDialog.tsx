import { Modal } from "./Modal";
import type { Session } from "../types";
import { t } from "../i18n";


interface DeleteSessionDialogProps {
  session: Session;
  running: boolean;
  onClose: () => void;
  onRemove: () => void;
  onDeleteAll: () => void;
}

export function DeleteSessionDialog({
  session,
  running,
  onClose,
  onRemove,
  onDeleteAll,
}: DeleteSessionDialogProps) {
  return (
    <Modal
      title={t("Oturumu sil")}
      subtitle={session.name}
      onClose={onClose}
      width={520}
      footer={
        <>
          <button className="ghost-btn lg" onClick={onClose}>
            {" "}{t("Vazgeç")}{" "}</button>
          <button className="secondary-btn" onClick={onRemove}>
            {" "}{t("Sadece panodan kaldır")}{" "}</button>
          <button className="danger-btn" onClick={onDeleteAll}>
            {" "}{t("Geçmişiyle birlikte sil")}{" "}</button>
        </>
      }
    >
      <div className="delete-body">
        <p className="delete-text">
          <b>{t("Sadece panodan kaldır")}</b> {" "}{t("kartı bu uygulamadan siler; Claude Code geçmişi ve transkript dosyası yerinde kalır. Daha sonra “İçe aktar” ile geri getirebilirsin.")}{" "}</p>
        <p className="delete-text">
          <b>{t("Geçmişiyle birlikte sil")}</b> {" "}{t("kartı kaldırır ve oturumun transkript dosyasını diskten siler.")}{" "}<span className="delete-warn"> {" "}{t("Bu işlem geri alınamaz.")}</span>
        </p>
        <div className="delete-meta">
          <div className="delete-row">
            <span>{t("Çalışma klasörü")}</span>
            <span className="mono">{session.cwd || "—"}</span>
          </div>
          <div className="delete-row">
            <span>{t("Oturum kimliği")}</span>
            <span className="mono">{session.id}</span>
          </div>
        </div>
        {running ? (
          <div className="delete-note">
            {" "}{t("Oturum şu an çalışıyor; silmeden önce süreç durdurulacak.")}{" "}</div>
        ) : null}
      </div>
    </Modal>
  );
}
