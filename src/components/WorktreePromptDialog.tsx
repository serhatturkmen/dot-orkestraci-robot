import { useState } from "react";

import { api } from "../api";
import { t } from "../i18n";
import type { GitStatus } from "../worktree";
import { ChangedFiles } from "./ChangedFiles";
import { Modal } from "./Modal";

interface WorktreePromptDialogProps {
  cwd: string;
  /** Sohbet adı; dal ve klasör adı bundan türetilir. */
  name: string;
  status: GitStatus;
  /** Sohbetin açılacağı klasör; vazgeçilirse `null`. */
  onResolve: (cwd: string | null) => void;
}

/**
 * Klasörde commit'lenmemiş değişiklik varken yeni sohbet açılırsa gösterilir;
 * sohbetin ayrı bir worktree'de açılmasını önerir.
 */
export function WorktreePromptDialog({ cwd, name, status, onResolve }: WorktreePromptDialogProps) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [withEnv, setWithEnv] = useState(true);
  const envFiles = status.envFiles;

  const cancel = () => {
    if (!busy) onResolve(null);
  };

  const create = async () => {
    setBusy(true);
    setError("");
    try {
      onResolve(await api.worktreeCreate(cwd, name, withEnv && envFiles.length > 0));
    } catch (err) {
      setError(String(err));
      setBusy(false);
    }
  };

  return (
    <Modal
      title={t("Worktree oluşturulsun mu?")}
      subtitle={cwd}
      onClose={cancel}
      width={600}
      footer={
        <>
          <button className="ghost-btn lg" onClick={cancel} disabled={busy}>
            {t("Vazgeç")}
          </button>
          <button className="secondary-btn" onClick={() => onResolve(cwd)} disabled={busy}>
            {t("Hayır, bu klasörde aç")}
          </button>
          <button className="primary-btn" onClick={() => void create()} disabled={busy}>
            {busy ? t("Oluşturuluyor…") : t("Evet, worktree oluştur")}
          </button>
        </>
      }
    >
      <div className="permission-body">
        <p className="permission-text">
          {t("Bu klasörde commit'lenmemiş {0} değişiklik var. Yeni sohbet aynı klasörde çalışırsa değişiklikler birbirine karışabilir.", { 0: status.changed })}
        </p>
        <ChangedFiles files={status.files} total={status.changed} />
        <p className="permission-text">
          {t("Worktree oluşturursan sohbet, son commit'ten açılan ayrı bir klasörde ve dalda çalışır.")}
        </p>
        {envFiles.length > 0 ? (
          <label className="worktree-env">
            <input
              type="checkbox"
              checked={withEnv}
              disabled={busy}
              onChange={(event) => setWithEnv(event.target.checked)}
            />
            <span>
              {t(".env dosyaları da yeni klasöre kopyalansın mı? ({0} dosya)", { 0: envFiles.length })}
              <span className="mono" title={envFiles.join("\n")}>
                {envFiles.slice(0, 5).join(", ")}
                {envFiles.length > 5 ? " …" : ""}
              </span>
            </span>
          </label>
        ) : null}
        <div className="permission-hint">
          {t("Yukarıdaki değişiklikler ve git'in yok saydığı diğer dosyalar (ör. node_modules) yeni klasörde bulunmaz; mevcut klasörde olduğu gibi kalır.")}
        </div>
        {error ? (
          <p className="delete-text">
            <span className="delete-warn">{t("Worktree oluşturulamadı: {0}", { 0: error })}</span>
          </p>
        ) : null}
      </div>
    </Modal>
  );
}
