import { useEffect, useMemo, useRef, useState } from "react";
import { open } from "@tauri-apps/plugin-dialog";

import { IS_TAURI } from "../api";
import { registerTextInput } from "../focus";
import type { Settings } from "../types";
import { IconFolder, IconSend, IconSpark } from "./Icons";
import { ModelPicker } from "./ModelPicker";
import { ModePicker, type ComposerMode } from "./ModePicker";
import { SlashMenu } from "./SlashMenu";
import { applySlash, matchSlash, type SlashMatch } from "../slash";
import { t } from "../i18n";


interface QuickComposerProps {
  settings: Settings;
  /** Sohbet açılmadıysa (kullanıcı vazgeçtiyse) `false` döner. */
  onStart: (text: string, model: string, cwd: string, mode: ComposerMode) => Promise<boolean>;
  /** Seçilen klasörü kalıcı varsayılan yapar. */
  onCwdChange?: (cwd: string) => void;
}

/** Bir yolun yalnızca son parçasını (klasör adını) döndürür. */
function folderName(path: string): string {
  const trimmed = path.replace(/[\\/]+$/, "");
  if (!trimmed) return path.startsWith("/") ? "/" : "";
  const parts = trimmed.split(/[\\/]/);
  return parts[parts.length - 1] || trimmed;
}

/** Ana sayfanın altındaki hızlı yeni oturum kutusu. */
export function QuickComposer({ settings, onStart, onCwdChange }: QuickComposerProps) {
  const [draft, setDraft] = useState("");
  const [model, setModel] = useState("");
  const [cwd, setCwd] = useState(settings.defaultCwd || "");
  const [mode, setMode] = useState<ComposerMode>("chat");
  const [slashIndex, setSlashIndex] = useState(0);
  const [slashHidden, setSlashHidden] = useState(false);
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  const slashItems = useMemo(() => (slashHidden ? null : matchSlash(draft)), [
    draft,
    slashHidden,
  ]);

  // Draft değişince seçim başa döner, gizleme sıfırlanır.
  useEffect(() => {
    setSlashIndex(0);
    setSlashHidden(false);
  }, [draft]);

  // Odaklanmamışken yazmaya başlayınca bu kutuya gelinir.
  useEffect(() => registerTextInput(() => textareaRef.current), []);

  // Varsayılan klasör dışarıdan değişirse (örn. başka yerden seçildiyse) kutu da güncellenir.
  useEffect(() => {
    setCwd(settings.defaultCwd || "");
  }, [settings.defaultCwd]);

  const chooseCwd = (path: string) => {
    setCwd(path);
    onCwdChange?.(path);
  };

  const pickFolder = async () => {
    if (!IS_TAURI) {
      const typed = window.prompt(t("Proje klasörü yolu"), cwd || "/home/");
      if (typed) chooseCwd(typed);
      return;
    }
    try {
      const picked = await open({
        directory: true,
        multiple: false,
        title: t("Proje klasörü seç"),
        defaultPath: cwd || undefined,
      });
      if (typeof picked === "string") chooseCwd(picked);
    } catch (err) {
      console.warn("klasör seçilemedi", err);
    }
  };

  const submit = () => {
    const value = draft.trim();
    if (!value) return;
    // Vazgeçilirse yazılan mesaj kaybolmasın; bu sırada yeni yazılan ezilmez.
    void onStart(value, model, cwd.trim(), mode).then((started) => {
      if (!started) setDraft((current) => current || value);
    });
    setDraft("");
    if (textareaRef.current) textareaRef.current.style.height = "auto";
  };

  const grow = (event: React.ChangeEvent<HTMLTextAreaElement>) => {
    setDraft(event.target.value);
    const el = event.target;
    el.style.height = "auto";
    el.style.height = `${Math.min(160, el.scrollHeight)}px`;
  };

  const pickSlash = (item: SlashMatch) => {
    setDraft(applySlash(item.command));
    setSlashHidden(true);
    textareaRef.current?.focus();
  };

  const handleKey = (event: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (slashItems && slashItems.length > 0) {
      if (event.key === "ArrowDown") {
        event.preventDefault();
        setSlashIndex((value) => (value + 1) % slashItems.length);
        return;
      }
      if (event.key === "ArrowUp") {
        event.preventDefault();
        setSlashIndex((value) => (value - 1 + slashItems.length) % slashItems.length);
        return;
      }
      if (event.key === "Tab" || (event.key === "Enter" && !event.shiftKey)) {
        event.preventDefault();
        const item = slashItems[slashIndex] ?? slashItems[0];
        if (item) pickSlash(item);
        return;
      }
      if (event.key === "Escape") {
        event.preventDefault();
        setSlashHidden(true);
        return;
      }
    }

    if (event.key === "Escape") {
      setSlashHidden(true);
      return;
    }
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      submit();
    }
  };

  return (
    <div className="quick-composer">
      <div className="quick-head">
        <span className="quick-label">
          <IconSpark size={11} />
          {" "}{t("Yeni")}{" "}{mode === "company" ? t("proje") : mode === "terminal" ? t("terminal") : t("oturum")}
        </span>
        <span className="quick-hint">
          {mode === "company"
            ? t("Fikri yaz · 5 ekip otomatik çalışır · Enter ile başlat")
            : mode === "terminal"
              ? t("Komutu yaz · Enter ile terminal kartı aç")
              : t("Enter ile gönder · Shift+Enter yeni satır · Mesaj yeni bir kart açar")}
        </span>
      </div>
      <div className="composer-box">
        {slashItems && slashItems.length > 0 ? (
          <SlashMenu
            items={slashItems}
            active={slashIndex}
            onPick={pickSlash}
            onHover={setSlashIndex}
          />
        ) : null}
        <button
          className="cwd-btn"
          onClick={pickFolder}
          type="button"
          title={cwd ? t("Proje klasörü: {0}", { 0: cwd }) : t("Proje klasörü seç")}
        >
          <IconFolder size={13} />
          <span className="cwd-btn-label">{folderName(cwd) || t("Klasör")}</span>
        </button>
        <ModePicker mode={mode} onChange={setMode} />
        <ModelPicker model={model} settings={settings} onChange={setModel} />
        <textarea
          ref={textareaRef}
          className="composer-input"
          placeholder={
            mode === "company"
              ? t("Uygulama fikrini yaz…  (örn. kafe sipariş uygulaması)")
              : mode === "terminal"
                ? t("Çalıştırılacak komutu yaz…  (örn. npm test)")
                : t("Ne yapmak istersin?  (Enter gönder · Shift+Enter yeni satır)")
          }
          value={draft}
          onChange={grow}
          onKeyDown={handleKey}
          rows={1}
        />
        <button
          className="send-btn"
          disabled={!draft.trim()}
          onClick={submit}
          title={
            mode === "company"
              ? t("Şirket portalını başlat (Enter)")
              : mode === "terminal"
                ? t("Terminal kartı aç (Enter)")
                : t("Yeni oturum başlat (Enter)")
          }
        >
          <IconSend />
        </button>
      </div>
    </div>
  );
}
