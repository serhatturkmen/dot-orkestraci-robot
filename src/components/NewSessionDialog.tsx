import { useState } from "react";
import { open } from "@tauri-apps/plugin-dialog";

import { ACCENTS, IS_TAURI, PERMISSION_MODES, accentColor } from "../api";
import type { Accent, Settings } from "../types";
import { Modal } from "./Modal";
import { IconFolder } from "./Icons";
import { t } from "../i18n";


export interface NewSessionData {
  name: string;
  cwd: string;
  model: string;
  permissionMode: string;
  accent: Accent;
  firstMessage: string;
}

interface NewSessionDialogProps {
  settings: Settings;
  sessionCount: number;
  onClose: () => void;
  onCreate: (data: NewSessionData) => void;
  /** Seçilen klasörü kalıcı varsayılan yapar. */
  onCwdChange?: (cwd: string) => void;
}

export function NewSessionDialog({
  settings,
  sessionCount,
  onClose,
  onCreate,
  onCwdChange,
}: NewSessionDialogProps) {
  const [name, setName] = useState(`Oturum ${sessionCount + 1}`);
  const [cwd, setCwd] = useState(settings.defaultCwd || "");
  const [model, setModel] = useState(settings.defaultModel || "");
  const [permissionMode, setPermissionMode] = useState(settings.defaultPermissionMode || "acceptEdits");
  const [accent, setAccent] = useState<Accent>(ACCENTS[sessionCount % ACCENTS.length]);
  const [firstMessage, setFirstMessage] = useState("");

  const pickFolder = async () => {
    if (!IS_TAURI) {
      const typed = window.prompt(t("Çalışma klasörü yolu"), cwd || "/home/");
      if (typed) {
        setCwd(typed);
        onCwdChange?.(typed);
      }
      return;
    }
    try {
      const picked = await open({
        directory: true,
        multiple: false,
        title: t("Çalışma klasörü seç"),
        defaultPath: cwd || undefined,
      });
      if (typeof picked === "string") {
        setCwd(picked);
        onCwdChange?.(picked);
      }
    } catch (err) {
      console.warn("klasör seçilemedi", err);
    }
  };

  const submit = () => {
    onCreate({
      name: name.trim() || `Oturum ${sessionCount + 1}`,
      cwd: cwd.trim(),
      model: model.trim(),
      permissionMode,
      accent,
      firstMessage,
    });
  };

  return (
    <Modal
      title={t("Yeni oturum")}
      subtitle={t("Claude Code oturumu bir çalışma klasörüne bağlanır.")}
      onClose={onClose}
      width={620}
      footer={
        <>
          <button className="ghost-btn lg" onClick={onClose}>
            {" "}{t("Vazgeç")}{" "}</button>
          <button className="primary-btn" onClick={submit}>
            {" "}{t("Oluştur")}{" "}</button>
        </>
      }
    >
      <div className="form">
        <label className="field">
          <span className="field-label">{t("Oturum adı")}</span>
          <input
            className="input"
            value={name}
            onChange={(event) => setName(event.target.value)}
            placeholder={t("Örn. API refactor")}
          />
        </label>

        <label className="field">
          <span className="field-label">{t("Çalışma klasörü")}</span>
          <div className="input-row">
            <input
              className="input mono"
              value={cwd}
              onChange={(event) => setCwd(event.target.value)}
              placeholder={t("Boş bırakılırsa ev dizini")}
            />
            <button className="secondary-btn" onClick={pickFolder} type="button">
              <IconFolder size={14} />
              {" "}{t("Seç")}{" "}</button>
          </div>
        </label>

        <div className="field-row">
          <label className="field">
            <span className="field-label">{t("Model")}</span>
            <input
              className="input"
              value={model}
              onChange={(event) => setModel(event.target.value)}
              placeholder={t("varsayılan")}
            />
          </label>
          <label className="field">
            <span className="field-label">{t("İzin modu")}</span>
            <select
              className="input"
              value={permissionMode}
              onChange={(event) => setPermissionMode(event.target.value)}
            >
              {PERMISSION_MODES.map((mode) => (
                <option key={mode.value} value={mode.value}>
                  {t(mode.label)}
                </option>
              ))}
            </select>
          </label>
        </div>

        <div className="field">
          <span className="field-label">{t("Renk")}</span>
          <div className="swatches">
            {ACCENTS.map((item) => (
              <button
                key={item}
                type="button"
                className={`swatch ${accent === item ? "active" : ""}`}
                style={{ background: accentColor(item) }}
                onClick={() => setAccent(item)}
                title={item}
              />
            ))}
          </div>
        </div>

        <label className="field">
          <span className="field-label">{t("İlk mesaj (isteğe bağlı)")}</span>
          <textarea
            className="input textarea"
            rows={3}
            value={firstMessage}
            onChange={(event) => setFirstMessage(event.target.value)}
            placeholder={t("Örn. Bu projeyi incele ve özetle.")}
          />
        </label>
      </div>
    </Modal>
  );
}
