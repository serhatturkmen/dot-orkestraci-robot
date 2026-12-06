import { useEffect, useState, type ReactNode } from "react";

import { IconMessage, IconSpark, IconTerminal } from "./Icons";
import { t } from "../i18n";


export type ComposerMode = "chat" | "company" | "terminal";

interface ModeOption {
  value: ComposerMode;
  label: string;
  hint: string;
  icon: (size: number) => ReactNode;
}

const MODES: ModeOption[] = [
  {
    value: "chat",
    label: "Sohbet",
    hint: "Tek bir Claude Code oturumu açar",
    icon: (size) => <IconMessage size={size} />,
  },
  {
    value: "company",
    label: "Şirket portalı",
    hint: "5 ekip fikri otomatik geliştirir",
    icon: (size) => <IconSpark size={size} />,
  },
  {
    value: "terminal",
    label: "Terminal",
    hint: "Komut çalıştıran terminal kartı",
    icon: (size) => <IconTerminal size={size} />,
  },
];

interface ModePickerProps {
  mode: ComposerMode;
  onChange: (mode: ComposerMode) => void;
}

/** Mesaj kutusundaki model seçicinin yanındaki çalışma modu seçici. */
export function ModePicker({ mode, onChange }: ModePickerProps) {
  const [open, setOpen] = useState(false);
  const current = MODES.find((item) => item.value === mode) ?? MODES[0];

  const close = () => setOpen(false);

  // Menü açıkken Esc yalnızca menüyü kapatsın.
  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      close();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [open]);

  return (
    <div className="mode-picker">
      <button
        className={`mode-btn ${open ? "open" : ""} mode-${mode}`}
        onClick={() => setOpen((value) => !value)}
        title={t("Çalışma modu seç")}
        type="button"
      >
        {current.icon(13)}
        <span className="mode-btn-label">{t(current.label)}</span>
        <span className="mode-caret">▾</span>
      </button>

      {open ? (
        <>
          <div className="model-menu-backdrop" onPointerDown={close} />
          <div className="model-menu mode-menu" onPointerDown={(event) => event.stopPropagation()}>
            <div className="menu-label">{t("ÇALIŞMA MODU")}</div>
            {MODES.map((item) => (
              <button
                key={item.value}
                className={`menu-item mode-item ${mode === item.value ? "active" : ""}`}
                onClick={() => {
                  onChange(item.value);
                  close();
                }}
              >
                <span className="mode-item-icon">{item.icon(14)}</span>
                <span className="mode-item-text">
                  <span className="mode-item-label">{t(item.label)}</span>
                  <span className="mode-item-hint">{t(item.hint)}</span>
                </span>
                {mode === item.value ? <span className="mode-item-check">✓</span> : null}
              </button>
            ))}
          </div>
        </>
      ) : null}
    </div>
  );
}
