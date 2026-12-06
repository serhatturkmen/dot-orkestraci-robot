import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { save } from "@tauri-apps/plugin-dialog";

import { api, onRunnerEvent, shorten } from "../api";
import { registerTextInput } from "../focus";
import type {
  Message,
  PermissionDecision,
  PermissionRequest,
  RunnerEvent,
  Session,
  Settings,
  SpeechClip,
} from "../types";
import { base64ToBytes, speakableText, speechFileName } from "../speech";
import {
  IconClose,
  IconDownload,
  IconRefresh,
  IconSend,
  IconStop,
  IconTerminal,
  IconTrash,
  IconVolume,
} from "./Icons";
import { Markdown } from "./Markdown";
import { ModelPicker } from "./ModelPicker";
import { PermissionPanel } from "./PermissionPanel";
import { QuestionPanel } from "./QuestionPanel";
import { SlashMenu } from "./SlashMenu";
import { applySlash, matchSlash, type SlashMatch } from "../slash";
import { t } from "../i18n";


interface ChatItem {
  role: "user" | "assistant" | "system" | "error" | "tool";
  text: string;
  /** Araç adı (`tool` satırlarında, örn. `Bash`). */
  name?: string;
  /** Sonuç çıktısıyla eşleştirmek için araç çağrısı kimliği. */
  toolUseId?: string;
  /** Araç çağrısının kısa çıktısı (varsa). */
  result?: string;
}

interface ChatDialogProps {
  session: Session;
  settings: Settings;
  initialMessage?: string;
  onClose: () => void;
  /** Mesaj gönderilir; `false` dönerse istek sıraya alındı, çalışmıyor. */
  onSend: (text: string) => boolean | void;
  onStop: () => void;
  onOpenTerminal: () => void;
  onModelChange: (model: string) => void;
  /** Şirket portalı oturumlarında silme düğmesi gösterilmez. */
  canDelete?: boolean;
  onDelete: () => void;
  /** Oturum başka bir süreçte açıksa yazı kutusunun altında gösterilen not. */
  externalNote?: string;
  /** Bu oturumun bekleyen ilk izin/soru isteği; sohbetin içinde gösterilir. */
  approval?: PermissionRequest;
  /** Bu oturumda sıradaki diğer onay sayısı. */
  approvalQueued?: number;
  onDecide?: (request: PermissionRequest, decision: PermissionDecision, message?: string) => void;
  onAnswer?: (request: PermissionRequest, answers: Record<string, string | string[]>) => void;
}

const ROLE_LABEL: Record<string, string> = {
  user: "SEN",
  assistant: "CLAUDE",
  system: "SİSTEM",
  error: "HATA",
};

function RichText({ text }: { text: string }) {
  return (
    <div className="bubble-content">
      <Markdown text={text} />
    </div>
  );
}

function toItems(messages: Message[]): ChatItem[] {
  const out: ChatItem[] = [];
  for (const message of messages) {
    if (message.role !== "user" && message.role !== "assistant" && message.role !== "system") {
      continue;
    }
    if (message.text.trim() !== "") {
      out.push({ role: message.role, text: message.text });
    }
    // Araç çağrıları (terminal komutları dâhil) sohbette komut satırı
    // olarak görünür; yalnızca araç içeren kayıtlar boş balon üretmez.
    for (const tool of message.tools || []) {
      out.push({ role: "tool", text: tool.detail, name: tool.name });
    }
  }
  return out;
}

function finalizeAssistant(prev: ChatItem[], text: string): ChatItem[] {
  if (!text.trim()) return prev;
  // `assistant` ve `result` olayları aynı metni taşıyabilir; tekrar balon açma.
  const last = prev[prev.length - 1];
  if (last && last.role === "assistant" && last.text.trim() === text.trim()) return prev;
  return [...prev, { role: "assistant", text }];
}

export function ChatDialog({
  session,
  settings,
  initialMessage,
  onClose,
  onSend,
  onStop,
  onOpenTerminal,
  onModelChange,
  canDelete = true,
  onDelete,
  externalNote,
  approval,
  approvalQueued = 0,
  onDecide,
  onAnswer,
}: ChatDialogProps) {
  const [items, setItems] = useState<ChatItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [draft, setDraft] = useState("");
  // "Çalışıyor" yalnızca turun durumunu anlatır (kartla aynı ölçüt); süreç
  // canlı kalsa bile tur bittiyse hazır sayılır.
  const [isRunning, setIsRunning] = useState(session.status === "running");
  const [effectiveModel, setEffectiveModel] = useState(session.model);
  const [statusNote, setStatusNote] = useState("");
  const [speech, setSpeech] = useState<{ index: number; status: "loading" | "playing" } | null>(
    null,
  );
  const [speechError, setSpeechError] = useState("");
  const [busyDownload, setBusyDownload] = useState<number | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const audioUrlRef = useRef<string | null>(null);
  const clipsRef = useRef<Map<string, SpeechClip>>(new Map());
  const speechSeq = useRef(0);
  const [slashIndex, setSlashIndex] = useState(0);
  const [slashHidden, setSlashHidden] = useState(false);
  const slashOpenRef = useRef(false);
  const scrollRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const autoScroll = useRef(true);
  const sentInitial = useRef(false);
  const itemsRef = useRef<ChatItem[]>([]);

  itemsRef.current = items;

  // Kart durumu uygulama dışında da düzeltilebilir (terminalde sürdürülen ya
  // da süreci bitmiş oturum). Durum eşitlemesi kartı güncellediğinde sohbet
  // penceresi de aynı etiketi göstersin.
  useEffect(() => {
    setIsRunning(session.status === "running");
  }, [session.status]);

  // Seslendirme metni kod bloklarından arındırılır; her balon için bir kez
  // hesaplanır (regex'ler uzun sohbetlerde her render'da çalışmasın).
  const speakables = useMemo(() => items.map((item) => speakableText(item.text)), [items]);

  /** Çalan sesi durdurur ve bekleyen seslendirme isteğini geçersiz kılar. */
  const stopAudio = useCallback(() => {
    speechSeq.current += 1;
    if (audioRef.current) {
      audioRef.current.onended = null;
      audioRef.current.onerror = null;
      audioRef.current.pause();
      audioRef.current.src = "";
      audioRef.current = null;
    }
    if (audioUrlRef.current) {
      URL.revokeObjectURL(audioUrlRef.current);
      audioUrlRef.current = null;
    }
    setSpeech(null);
  }, []);

  useEffect(() => () => stopAudio(), [stopAudio]);

  /** Aynı metin ve ses için sesi yeniden üretmemek üzere önbellekten okur. */
  const clipFor = useCallback(
    async (text: string): Promise<SpeechClip> => {
      // Ses ayarı değişirse eski klip çalınmasın diye anahtara model ve ses de girer.
      const key = `${settings.speechModel || "voxcpm2"}\u0000${settings.speechVoice || "deniz"}\u0000${text}`;
      const cached = clipsRef.current.get(key);
      if (cached) return cached;
      const clip = await api.speakText(settings, text);
      clipsRef.current.set(key, clip);
      return clip;
    },
    [settings],
  );

  const playSpeech = useCallback(
    async (index: number) => {
      const text = speakables[index] ?? "";
      if (!text) return;
      if (speech?.index === index && speech.status === "playing") {
        stopAudio();
        return;
      }
      stopAudio();
      const seq = speechSeq.current;
      setSpeechError("");
      setSpeech({ index, status: "loading" });
      try {
        const clip = await clipFor(text);
        if (seq !== speechSeq.current) return;
        const url = URL.createObjectURL(
          new Blob([base64ToBytes(clip.audio)], { type: clip.mime }),
        );
        audioUrlRef.current = url;
        const audio = new Audio(url);
        audioRef.current = audio;
        audio.onended = () => stopAudio();
        audio.onerror = () => {
          stopAudio();
          setSpeechError(t("Ses oynatılamadı; dosyayı indirip deneyebilirsin."));
        };
        await audio.play();
        if (seq !== speechSeq.current) return;
        setSpeech({ index, status: "playing" });
      } catch (err) {
        if (seq !== speechSeq.current) return;
        stopAudio();
        setSpeechError(err instanceof Error ? err.message : String(err));
      }
    },
    [clipFor, speakables, speech, stopAudio],
  );

  const downloadSpeech = useCallback(
    async (index: number) => {
      const text = speakables[index] ?? "";
      if (!text || busyDownload !== null) return;
      setSpeechError("");
      setBusyDownload(index);
      try {
        const clip = await clipFor(text);
        const path = await save({
          defaultPath: speechFileName(session.name, index),
          filters: [{ name: t("Ses"), extensions: ["mp3"] }],
        });
        if (!path) return;
        await api.saveAudio(path, clip.audio);
      } catch (err) {
        setSpeechError(err instanceof Error ? err.message : String(err));
      } finally {
        setBusyDownload(null);
      }
    },
    [busyDownload, clipFor, session.name, speakables],
  );

  const scrollToBottom = useCallback((force = false) => {
    const el = scrollRef.current;
    if (!el) return;
    if (force || autoScroll.current) {
      requestAnimationFrame(() => {
        el.scrollTop = el.scrollHeight;
      });
    }
  }, []);

  /** Transkript yokken gösterilecek son kullanıcı mesajı (karttan gönderilmiş olabilir). */
  const seedMessage = useRef(
    session.lastRole === "user" && session.lastPreview.trim() ? session.lastPreview : "",
  );
  /** Geçmiş boş döndü: transkript henüz yazılmamış. */
  const [historyMissing, setHistoryMissing] = useState(false);

  const loadHistory = useCallback(
    (showSpinner = true) => {
      if (showSpinner) setLoading(true);
      api
        .loadHistory(session.id, session.cwd, settings)
        .then((messages) => {
          const next = toItems(messages);
          const empty = next.length === 0;
          // Süreç yeni başladıysa CLI transkripti birkaç saniye sonra yazar.
          // O ana kadar gönderilen ilk mesaj kaybolmasın diye yerel kopya eklenir.
          if (empty && seedMessage.current) {
            next.push({ role: "user", text: seedMessage.current });
          }
          setHistoryMissing(empty);
          setItems(next);
          setLoading(false);
          scrollToBottom(true);
        })
        .catch(() => {
          setHistoryMissing(true);
          setLoading(false);
        });
    },
    [session.id, session.cwd, settings, scrollToBottom],
  );

  useEffect(() => {
    loadHistory();
  }, [loadHistory]);

  // Claude süreci transkript dosyasını birkaç saniye sonra yazar. Pencere bu
  // arada açıldıysa geçmiş boş döner ve ilk kullanıcı mesajı hiç görünmezdi;
  // süreç çalıştığı sürece sessizce yeniden denenir.
  useEffect(() => {
    if (!historyMissing || !isRunning) return;
    let cancelled = false;
    let attempts = 0;
    let timer = 0;
    const retry = () => {
      if (cancelled || attempts >= 24) return;
      attempts += 1;
      api
        .loadHistory(session.id, session.cwd, settings)
        .then((messages) => {
          if (cancelled) return;
          const next = toItems(messages);
          // Transkript yazıldıysa yerel kopyanın yerine gerçek geçmiş gelir.
          if (next.some((item) => item.role === "user")) {
            setHistoryMissing(false);
            setItems(next);
            scrollToBottom();
            return;
          }
          timer = window.setTimeout(retry, 500);
        })
        .catch(() => {
          if (!cancelled) timer = window.setTimeout(retry, 500);
        });
    };
    timer = window.setTimeout(retry, 500);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [historyMissing, isRunning, session.id, session.cwd, settings, scrollToBottom]);

  useEffect(() => {
    setIsRunning(session.status === "running");
  }, [session.status]);

  // Açık pencereyken yazmaya başlayınca mesaj kutusuna gelinir.
  useEffect(() => registerTextInput(() => textareaRef.current), []);

  // Komut menüsü açıkken Esc yalnızca menüyü kapatsın.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      if (slashOpenRef.current) {
        setSlashHidden(true);
        event.preventDefault();
        return;
      }
      onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  // ------------------------------------------------------------------
  useEffect(() => {
    return onRunnerEvent((event: RunnerEvent) => {
      if (event.sessionId !== session.id) return;
      switch (event.kind) {
        case "started":
          setIsRunning(true);
          break;
        case "init":
          if (event.model) setEffectiveModel(event.model);
          break;
        case "assistant":
          setItems((prev) => finalizeAssistant(prev, event.text || ""));
          scrollToBottom();
          break;
        case "tool":
          // Claude bir araç kullanıyor (ör. Bash komutu): terminaldeki gibi
          // sohbet akışında komut satırı olarak göster.
          setItems((prev) => [
            ...prev,
            {
              role: "tool",
              text: event.detail || "",
              name: event.name,
              toolUseId: event.toolUseId,
            },
          ]);
          scrollToBottom();
          break;
        case "tool_result": {
          // Komutun kısa çıktısı, araç kimliği üzerinden satırına eklenir.
          const output = (event.text || "").trim();
          if (!output || !event.toolUseId) break;
          setItems((prev) => {
            const index = prev.findIndex(
              (item) => item.role === "tool" && item.toolUseId === event.toolUseId,
            );
            if (index < 0) return prev;
            const next = [...prev];
            next[index] = { ...next[index], result: output };
            return next;
          });
          break;
        }
        case "retrying":
          setIsRunning(true);
          setStatusNote(event.text || t("Model dolu; yeniden deneniyor…"));
          break;
        case "result":
          setIsRunning(false);
          setStatusNote("");
          if (event.isError) {
            setItems((prev) => {
              const last = prev[prev.length - 1];
              const text = event.text || t("Claude hata döndürdü.");
              // Aynı metin hem asistan hem hata olarak gelirse tekrar balon açma.
              if (last && last.role === "assistant" && last.text.trim() === text.trim()) {
                return [...prev.slice(0, -1), { role: "error", text }];
              }
              return [...prev, { role: "error", text }];
            });
          } else {
            setItems((prev) => finalizeAssistant(prev, event.text || ""));
          }
          scrollToBottom();
          break;
        case "notice": {
          // Ölümcül olmayan uyarı: çalışma sürüyor, yalnızca bilgi balonu ekle.
          const text = (event.text || "").trim();
          if (!text) break;
          setItems((prev) => {
            const last = prev[prev.length - 1];
            if (last && last.text.trim() === text) return prev;
            return [...prev, { role: "system", text }];
          });
          scrollToBottom();
          break;
        }
        case "error":
          setIsRunning(false);
          setItems((prev) => [...prev, { role: "error", text: event.text || t("Bilinmeyen hata") }]);
          scrollToBottom(true);
          break;
        case "stderr":
          if (event.text) setStatusNote(shorten(event.text, 160));
          break;
        case "exit":
          setIsRunning(false);
          if (event.code && event.code !== 0) {
            setStatusNote(t("Claude süreci kapandı (kod {0})", { 0: event.code }));
          }
          break;
        default:
          break;
      }
    });
  }, [session.id, scrollToBottom]);

  // ------------------------------------------------------------------
  const sendText = useCallback(
    (text: string) => {
      const value = text.trim();
      if (!value) return;
      setDraft("");
      if (textareaRef.current) textareaRef.current.style.height = "auto";
      setItems((prev) => [...prev, { role: "user", text: value }]);
      scrollToBottom(true);
      // Kuyruğa alınan istek için "çalışıyor" göstergesi açılmasın.
      if (onSend(value) !== false) setIsRunning(true);
    },
    [onSend, scrollToBottom],
  );

  useEffect(() => {
    if (!loading && initialMessage && !sentInitial.current) {
      sentInitial.current = true;
      sendText(initialMessage);
    }
  }, [loading, initialMessage, sendText]);

  const slashItems = useMemo(() => (slashHidden ? null : matchSlash(draft)), [
    draft,
    slashHidden,
  ]);

  useEffect(() => {
    setSlashIndex(0);
    setSlashHidden(false);
  }, [draft]);

  slashOpenRef.current = Boolean(slashItems && slashItems.length > 0);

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
        event.stopPropagation();
        setSlashHidden(true);
        return;
      }
    }

    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      sendText(draft);
    }
  };

  const grow = (event: React.ChangeEvent<HTMLTextAreaElement>) => {
    setDraft(event.target.value);
    const el = event.target;
    el.style.height = "auto";
    el.style.height = `${Math.min(160, el.scrollHeight)}px`;
  };

  const statusLabel = isRunning
    ? t("ÇALIŞIYOR")
    : session.status === "error"
      ? t("HATA")
      : session.status === "done"
        ? t("TAMAM")
        : t("HAZIR");
  const statusClass = isRunning ? "running" : session.status;

  return (
    <div className="modal-backdrop chat-backdrop">
      <div className="chat-dialog">
        <header className="chat-head">
          <div className="chat-head-left">
            <span className={`dot dot-${session.accent}`} />
            <div className="chat-head-text">
              <div className="chat-title">{session.name}</div>
              <div className="chat-sub" title={session.cwd}>
                {shorten(session.cwd || "—", 64)} · {session.model || effectiveModel || t("varsayılan model")} ·{" "}
                {session.locked ? t("şirket portalı") : session.permissionMode}
              </div>
            </div>
          </div>
          <div className="chat-head-right">
            <span className={`pill ${statusClass}`}>{statusLabel}</span>
            {isRunning ? (
              <button className="stop-btn" onClick={onStop}>
                <IconStop size={13} />
                {" "}{t("Durdur")}{" "}</button>
            ) : null}
            <button className="icon-btn" onClick={onOpenTerminal} title={t("Terminalde sürdür")}>
              <IconTerminal />
            </button>
            <button className="icon-btn" onClick={() => loadHistory(true)} title={t("Geçmişi yenile")}>
              <IconRefresh />
            </button>
            {session.locked || !canDelete ? null : (
              <button className="icon-btn danger" onClick={onDelete} title={t("Oturumu sil")}>
                <IconTrash />
              </button>
            )}
            <button className="icon-btn" onClick={onClose} title={t("Kapat")}>
              <IconClose />
            </button>
          </div>
        </header>

        <div
          className="chat-body"
          ref={scrollRef}
          onScroll={(event) => {
            const el = event.currentTarget;
            autoScroll.current = el.scrollHeight - el.scrollTop - el.clientHeight < 120;
          }}
        >
          {loading ? (
            <div className="chat-placeholder">
              <div className="spinner" />
              <span>{t("Geçmiş yükleniyor…")}</span>
            </div>
          ) : items.length === 0 ? (
            <div className="chat-placeholder">
              <div className="empty-glyph">◆</div>
              <div className="empty-title">{t("Bu oturumda henüz mesaj yok")}</div>
              <div className="empty-sub">
                {" "}{t("Aşağıya ilk mesajını yaz; Claude")}{" "}<code>{shorten(session.cwd, 40)}</code> {" "}{t("klasöründe çalışmaya başlasın.")}{" "}</div>
            </div>
          ) : (
            items.map((item, index) =>
              item.role === "tool" ? (
                <div className="tool-row" key={index}>
                  <span className="tool-glyph">⚙</span>
                  <span className="tool-name">{item.name || t("Araç")}</span>
                  {item.text ? <code className="tool-detail">{item.text}</code> : null}
                  {item.result ? (
                    <details className="tool-result">
                      <summary>{t("çıktı")}</summary>
                      <pre>
                        <code>{item.result}</code>
                      </pre>
                    </details>
                  ) : null}
                </div>
              ) : (
              <div className={`bubble-row ${item.role}`} key={index}>
                <div className={`bubble ${item.role}`}>
                  <div className="bubble-role">{ROLE_LABEL[item.role] ? t(ROLE_LABEL[item.role]) : item.role.toUpperCase()}</div>
                  <RichText text={item.text} />
                  {item.role !== "error" ? (
                    <div className="bubble-actions">
                      <button
                        className={`bubble-action${
                          speech?.index === index && speech.status === "playing" ? " active" : ""
                        }`}
                        disabled={
                          !speakables[index] ||
                          (speech?.index === index && speech.status === "loading")
                        }
                        onClick={() => void playSpeech(index)}
                        title={
                          speakables[index]
                            ? t("Bu mesajı sesli dinle")
                            : t("Seslendirilecek metin yok (yalnızca kod bloğu)")
                        }
                      >
                        {speech?.index === index && speech.status === "loading" ? (
                          <span className="mini-spinner" />
                        ) : speech?.index === index && speech.status === "playing" ? (
                          <IconStop size={12} />
                        ) : (
                          <IconVolume size={13} />
                        )}
                        {speech?.index === index && speech.status === "playing" ? t("Durdur") : t("Dinle")}
                      </button>
                      <button
                        className="bubble-action"
                        disabled={!speakables[index] || busyDownload !== null}
                        onClick={() => void downloadSpeech(index)}
                        title={t("Seslendirilen sesi MP3 olarak indir")}
                      >
                        <IconDownload size={13} />
                        {busyDownload === index ? t("İndiriliyor…") : t("İndir")}
                      </button>
                    </div>
                  ) : null}
                </div>
              </div>
              )
            )
          )}
          {isRunning ? (
            <div className="bubble-row assistant">
              <div className="typing">
                <span className="typing-dot" />
                {" "}{t("Claude çalışıyor")}{" "}</div>
            </div>
          ) : null}
        </div>

        {approval && onDecide && onAnswer ? (
          approval.questions && approval.questions.length > 0 ? (
            <QuestionPanel
              key={approval.requestId}
              request={approval}
              queued={approvalQueued}
              onAnswer={(answers) => onAnswer(approval, answers)}
              onDecline={() => onDecide(approval, "deny", t("Kullanıcı soruyu yanıtlamadı"))}
            />
          ) : (
            <PermissionPanel
              key={approval.requestId}
              request={approval}
              queued={approvalQueued}
              onDecide={(decision, message) => onDecide(approval, decision, message)}
            />
          )
        ) : null}

        <footer className="composer">
          <div className="composer-box">
            {slashItems && slashItems.length > 0 ? (
              <SlashMenu
                items={slashItems}
                active={slashIndex}
                onPick={pickSlash}
                onHover={setSlashIndex}
              />
            ) : null}
            <ModelPicker
              model={session.model}
              settings={settings}
              onChange={onModelChange}
            />

            <textarea
              ref={textareaRef}
              className="composer-input"
              placeholder={t("Mesaj yaz…  (Enter gönder · Shift+Enter yeni satır)")}
              value={draft}
              onChange={grow}
              onKeyDown={handleKey}
              rows={1}
            />
            <button
              className="send-btn"
              disabled={!draft.trim()}
              onClick={() => sendText(draft)}
              title={t("Gönder (Enter)")}
            >
              <IconSend />
            </button>
          </div>
          <div className="composer-hint">
            {speechError ||
              statusNote ||
              externalNote ||
              (isRunning
                ? t("Claude çalışıyor… yazdığın mesaj sıraya alınır · kesmek için Durdur")
                : t("Hazır · Enter ile gönder"))}
          </div>
        </footer>
      </div>
    </div>
  );
}
