import { useEffect, useMemo, useState } from "react";

import type { Settings } from "../types";
import { IconSpark } from "./Icons";
import { t } from "../i18n";


/** Sağlayıcı ayarlarındaki model değişkenleri (etiketleriyle). */
const ENV_MODEL_KEYS: { key: string; tag: string }[] = [
  { key: "ANTHROPIC_MODEL", tag: "ana" },
  { key: "ANTHROPIC_DEFAULT_OPUS_MODEL", tag: "opus" },
  { key: "ANTHROPIC_DEFAULT_SONNET_MODEL", tag: "sonnet" },
  { key: "ANTHROPIC_DEFAULT_HAIKU_MODEL", tag: "haiku" },
  { key: "CLAUDE_CODE_SUBAGENT_MODEL", tag: "alt ajan" },
];

interface ModelOption {
  value: string;
  label: string;
  hint?: string;
}

interface ModelPickerProps {
  model: string;
  settings: Settings;
  onChange: (model: string) => void;
}

/** Mesaj kutusunun yanındaki model seçici. */
export function ModelPicker({ model, settings, onChange }: ModelPickerProps) {
  const [open, setOpen] = useState(false);
  const [customMode, setCustomMode] = useState(false);
  const [customModel, setCustomModel] = useState("");

  const options = useMemo<ModelOption[]>(() => {
    const provider = new Map<string, string[]>();
    for (const { key, tag } of ENV_MODEL_KEYS) {
      const value = (settings.envExtra[key] || "").trim();
      if (!value) continue;
      const tags = provider.get(value) ?? [];
      if (!tags.includes(tag)) tags.push(tag);
      provider.set(value, tags);
    }

    const defaultModel = (settings.defaultModel || "").trim();
    const envDefault = (settings.envExtra.ANTHROPIC_MODEL || "").trim();
    const list: ModelOption[] = [
      {
        value: "",
        label: t("Varsayılan"),
        hint: defaultModel ? `→ ${defaultModel}` : envDefault ? `→ ${envDefault}` : t("CLI varsayılanı"),
      },
    ];

    for (const [value, tags] of provider) {
      list.push({ value, label: value, hint: tags.join(" · ") });
    }

    for (const alias of ["sonnet", "opus", "haiku"]) {
      if (provider.has(alias)) continue;
      const mapped = (settings.envExtra[`ANTHROPIC_DEFAULT_${alias.toUpperCase()}_MODEL`] || "").trim();
      list.push({
        value: alias,
        label: alias,
        hint: mapped ? `→ ${mapped}` : t("Claude takma adı"),
      });
    }

    const current = model.trim();
    if (current && !list.some((option) => option.value === current)) {
      list.push({ value: current, label: current, hint: "kart modeli" });
    }

    return list;
  }, [settings.envExtra, settings.defaultModel, model]);

  const close = () => {
    setOpen(false);
    setCustomMode(false);
    setCustomModel("");
  };

  const pick = (value: string) => {
    onChange(value);
    close();
  };

  // Menü açıkken Esc yalnızca menüyü kapatsın (sohbet penceresini kapatmasın).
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
    <div className="model-picker">
      <button
        className={`model-btn ${open ? "open" : ""}`}
        onClick={() => {
          setOpen((value) => !value);
          setCustomMode(false);
        }}
        title={t("Model seç")}
        type="button"
      >
        <IconSpark size={12} />
        <span className="model-btn-label">{model || t("Varsayılan")}</span>
        <span className="model-caret">▾</span>
      </button>

      {open ? (
        <>
          <div className="model-menu-backdrop" onPointerDown={close} />
          <div className="model-menu" onPointerDown={(event) => event.stopPropagation()}>
            <div className="menu-label">{t("MODEL")}</div>
            <div className="model-menu-list">
              {options.map((option) => (
                <button
                  key={option.value || "__default"}
                  className={`menu-item model-item ${(model || "") === option.value ? "active" : ""}`}
                  onClick={() => pick(option.value)}
                >
                  <span className="model-item-label">{option.label}</span>
                  {option.hint ? <span className="model-item-hint">{option.hint}</span> : null}
                </button>
              ))}
            </div>
            <div className="menu-sep" />
            {customMode ? (
              <div className="model-custom">
                <input
                  className="input mono"
                  autoFocus
                  value={customModel}
                  placeholder={t("örn. glm-5.3")}
                  onChange={(event) => setCustomModel(event.target.value)}
                  onKeyDown={(event) => {
                    event.stopPropagation();
                    if (event.key === "Enter") {
                      const value = customModel.trim();
                      if (value) pick(value);
                    }
                    if (event.key === "Escape") {
                      setCustomMode(false);
                      setCustomModel("");
                    }
                  }}
                />
                <button
                  className="secondary-btn"
                  type="button"
                  disabled={!customModel.trim()}
                  onClick={() => {
                    const value = customModel.trim();
                    if (value) pick(value);
                  }}
                >
                  {" "}{t("Uygula")}{" "}</button>
              </div>
            ) : (
              <button
                className="menu-item"
                onClick={() => {
                  setCustomMode(true);
                  setCustomModel(model);
                }}
              >
                {" "}{t("Özel model…")}{" "}</button>
            )}
          </div>
        </>
      ) : null}
    </div>
  );
}
