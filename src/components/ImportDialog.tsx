import { useMemo, useState } from "react";

import { fmtRelative, shorten } from "../api";
import type { DiscoveredSession, Settings } from "../types";
import { Modal } from "./Modal";
import { IconCheck } from "./Icons";
import { t } from "../i18n";


interface ImportDialogProps {
  settings: Settings;
  existingIds: Set<string>;
  discovered: DiscoveredSession[];
  loading: boolean;
  onClose: () => void;
  onImport: (sessions: DiscoveredSession[]) => void;
}

export function ImportDialog({
  existingIds,
  discovered,
  loading,
  onClose,
  onImport,
}: ImportDialogProps) {
  const available = useMemo(
    () => discovered.filter((item) => !existingIds.has(item.id)),
    [discovered, existingIds],
  );
  const [selected, setSelected] = useState<Set<string>>(new Set());

  const toggle = (id: string) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const allSelected = available.length > 0 && selected.size === available.length;

  return (
    <Modal
      title={t("Mevcut oturumları içe aktar")}
      subtitle={t("{0} oturum bulundu · {1} tanesi zaten panoda", { 0: available.length, 1: existingIds.size })}
      onClose={onClose}
      width={700}
      height={600}
      footer={
        <>
          <button className="ghost-btn lg" onClick={onClose}>
            {" "}{t("Vazgeç")}{" "}</button>
          <button
            className="primary-btn"
            disabled={selected.size === 0}
            onClick={() => onImport(available.filter((item) => selected.has(item.id)))}
          >
            {selected.size > 0 ? `${selected.size} oturumu ekle` : t("Seçim yap")}
          </button>
        </>
      }
    >
      {loading ? (
        <div className="chat-placeholder">
          <div className="spinner" />
          <span>{t("Claude oturumları taranıyor…")}</span>
        </div>
      ) : available.length === 0 ? (
        <div className="chat-placeholder">
          <div className="empty-title">{t("İçe aktarılacak oturum yok")}</div>
          <div className="empty-sub">{t("Tüm yerel Claude Code oturumları zaten panoda görünüyor.")}</div>
        </div>
      ) : (
        <div className="import-list">
          <div className="import-toolbar">
            <button
              className="ghost-btn"
              onClick={() =>
                setSelected(allSelected ? new Set() : new Set(available.map((item) => item.id)))
              }
            >
              {allSelected ? t("Seçimi temizle") : t("Tümünü seç")}
            </button>
          </div>
          {available.map((item) => (
            <button
              key={item.id}
              className={`import-row ${selected.has(item.id) ? "selected" : ""}`}
              onClick={() => toggle(item.id)}
            >
              <span className="checkbox">{selected.has(item.id) ? <IconCheck size={12} /> : null}</span>
              <span className="import-text">
                <span className="import-title">{shorten(item.title, 90)}</span>
                <span className="import-sub" title={item.cwd}>
                  {shorten(item.cwd, 62)} · {item.outputs} {" "}{t("çıktı ·")}{" "}{fmtRelative(item.lastActivity)}
                </span>
              </span>
              {item.model ? <span className="import-model">{item.model}</span> : null}
            </button>
          ))}
        </div>
      )}
    </Modal>
  );
}
