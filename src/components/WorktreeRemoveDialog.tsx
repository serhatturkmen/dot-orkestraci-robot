import { useState } from "react";

import { t } from "../i18n";
import type { WorktreeStatus } from "../worktree";
import { ChangedFiles } from "./ChangedFiles";
import { Modal } from "./Modal";

interface WorktreeRemoveDialogProps {
  sessionName: string;
  status: WorktreeStatus;
  running: boolean;
  /** Sohbet arşivleniyor mu? (yalnızca panodan kaldırma; geçmiş korunur) */
  archive: boolean;
  onClose: () => void;
  onKeep: () => void;
  /** Worktree'yi siler; hata fırlatırsa pencere açık kalır. */
  onRemove: () => Promise<void>;
}

/** Worktree'de açılmış bir sohbet silinirken/arşivlenirken gösterilir. */
export function WorktreeRemoveDialog({
  sessionName,
  status,
  running,
  archive,
  onClose,
  onKeep,
  onRemove,
}: WorktreeRemoveDialogProps) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const close = () => {
    if (!busy) onClose();
  };

  const remove = async () => {
    setBusy(true);
    setError("");
    try {
      await onRemove();
    } catch (err) {
      setError(String(err));
      setBusy(false);
    }
  };

  return (
    <Modal
      title={status.changed > 0 ? t("Worktree'de kaydedilmemiş değişiklik var") : t("Sohbetin worktree'si")}
      subtitle={sessionName}
      onClose={close}
      width={600}
      footer={
        <>
          <button className="ghost-btn lg" onClick={close} disabled={busy}>
            {t("Vazgeç")}
          </button>
          <button className="secondary-btn" onClick={onKeep} disabled={busy}>
            {t("Hayır, worktree kalsın")}
          </button>
          <button className="danger-btn" onClick={() => void remove()} disabled={busy}>
            {busy ? t("Siliniyor…") : t("Evet, worktree'yi sil")}
          </button>
        </>
      }
    >
      <div className="delete-body">
        {status.changed > 0 ? (
          <>
            <p className="delete-text">
              <span className="delete-warn">
                {t("Commit'lenmemiş {0} değişiklik var. Worktree silinirse bunlar geri getirilemez.", { 0: status.changed })}
              </span>
            </p>
            <ChangedFiles files={status.files} total={status.changed} />
          </>
        ) : (
          <p className="delete-text">{t("Worktree'de commit'lenmemiş değişiklik yok.")}</p>
        )}
        {status.unmerged > 0 ? (
          <p className="delete-text">
            {t("Başka dalda bulunmayan {0} commit var. Worktree silinse de bunlar “{1}” dalında korunur.", {
              0: status.unmerged,
              1: status.branch || "HEAD",
            })}
          </p>
        ) : null}
        <div className="delete-meta">
          <div className="delete-row">
            <span>{t("Çalışma klasörü")}</span>
            <span className="mono" title={status.path}>{status.path}</span>
          </div>
          <div className="delete-row">
            <span>{t("Dal")}</span>
            <span className="mono">{status.branch || "—"}</span>
          </div>
        </div>
        <div className="permission-hint">
          {t("Git'in yok saydığı dosyalar (ör. .env, node_modules) da klasörle birlikte silinir.")}
        </div>
        {archive ? (
          <div className="delete-note">
            {t("Worktree silinirse bu sohbeti daha sonra içe aktarsan da aynı klasörde sürdüremezsin.")}
          </div>
        ) : null}
        {running ? (
          <div className="delete-note">
            {t("Oturum şu an çalışıyor; silmeden önce süreç durdurulacak.")}
          </div>
        ) : null}
        <p className="delete-text">
          <b>{t("Worktree klasörü de silinsin mi?")}</b>
        </p>
        {error ? (
          <p className="delete-text">
            <span className="delete-warn">{t("Worktree silinemedi: {0}", { 0: error })}</span>
          </p>
        ) : null}
      </div>
    </Modal>
  );
}
