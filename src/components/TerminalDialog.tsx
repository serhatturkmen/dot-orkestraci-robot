import { useEffect, useRef, useState } from "react";

import { api, shorten } from "../api";
import { registerTextInput } from "../focus";
import type { Session, Settings } from "../types";
import { IconClose, IconSend } from "./Icons";
import { t } from "../i18n";


interface TerminalDialogProps {
  session: Session;
  settings: Settings;
  /** Yeni açılan terminal kartında otomatik çalıştırılacak komut. */
  initialCommand?: string;
  onClose: () => void;
  onAppend: (lines: string[]) => void;
}

/** Terminal kartının çift tıklanınca açılan tek seferlik komut penceresi. */
export function TerminalDialog({
  session,
  settings,
  initialCommand,
  onClose,
  onAppend,
}: TerminalDialogProps) {
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const [history, setHistory] = useState<string[]>([]);
  const bodyRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const startedInitial = useRef(false);

  const log = session.terminalLog || [];

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  // Açık pencereyken yazmaya başlayınca komut alanına gelinir.
  useEffect(() => registerTextInput(() => inputRef.current), []);

  useEffect(() => {
    const el = bodyRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [log.length, history.length, busy]);

  const execute = async (command: string) => {
    if (!command || busy) return;
    setDraft("");
    setBusy(true);
    setHistory((prev) => [...prev, command]);
    onAppend([`$ ${command}`]);
    try {
      const result = await api.terminalRun(session.id, session.cwd, command, settings);
      // Çıktı boşsa `"".split("\n")` boş bir satır üretir; log'a boş mesaj
      // düşmemesi için yalnızca gerçekten metin varsa satırlara bölünür.
      const text = (result.output || "").replace(/\s+$/, "");
      const lines = text ? text.split("\n") : [];
      const tail = result.code !== 0 ? [t("(çıkış kodu {0})", { 0: result.code })] : [];
      onAppend(lines.length === 0 && tail.length === 0 ? [t("(çıktı yok)")] : [...lines, ...tail]);
    } catch (err) {
      onAppend([t("Komut çalıştırılamadı: {0}", { 0: String(err) })]);
    } finally {
      setBusy(false);
    }
  };

  const run = () => execute(draft.trim());

  // Yeni terminal kartı komutla açıldıysa ilk komutu hemen çalıştır.
  useEffect(() => {
    if (startedInitial.current) return;
    const command = (initialCommand || "").trim();
    if (!command || log.length > 0) return;
    startedInitial.current = true;
    void execute(command);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialCommand]);

  // ANSI renk kodlarını basitçe temizle (parlaklık ipuçları için).
  const renderLine = (line: string) => line.replace(/\u001b\[[0-9;]*m/g, "");

  return (
    <div className="modal-backdrop chat-backdrop">
      <div className="chat-dialog terminal-dialog">
        <header className="chat-head">
          <div className="chat-head-left">
            <span className="dot dot-emerald" />
            <div className="chat-head-text">
              <div className="chat-title">{session.name}</div>
              <div className="chat-sub" title={session.cwd}>
                {shorten(session.cwd || "—", 72)} {" "}{t("· terminal")}{" "}</div>
            </div>
          </div>
          <div className="chat-head-right">
            <span className="pill">{busy ? t("ÇALIŞIYOR") : "HAZIR"}</span>
            <button className="icon-btn" onClick={onClose} title={t("Kapat")}>
              <IconClose />
            </button>
          </div>
        </header>

        <div className="terminal-body" ref={bodyRef}>
          {log.length === 0 ? (
            <div className="terminal-hint">
              {" "}{t("Aşağıya bir komut yaz. Komutlar")}{" "}<code>{shorten(session.cwd || "—", 48)}</code>{" "}
              {" "}{t("klasöründe tek seferlik çalıştırılır.")}{" "}</div>
          ) : (
            log.map((line, index) => (
              <div className="terminal-line" key={index}>
                {renderLine(line) || "\u00a0"}
              </div>
            ))
          )}
          {busy ? (
            <div className="terminal-line terminal-busy">
              <span className="terminal-caret" /> {" "}{t("çalışıyor…")}{" "}</div>
          ) : null}
        </div>

        <footer className="composer terminal-composer">
          <div className="composer-box">
            <span className="terminal-prompt">$</span>
            <input
              ref={inputRef}
              className="composer-input terminal-input"
              placeholder={t("komut yaz…  (Enter çalıştır)")}
              value={draft}
              onChange={(event) => setDraft(event.target.value)}
              onKeyDown={(event) => {
                event.stopPropagation();
                if (event.key === "Enter") {
                  event.preventDefault();
                  void run();
                }
                if (event.key === "Escape") onClose();
              }}
              disabled={busy}
            />
            <button
              className="send-btn"
              onClick={() => void run()}
              disabled={busy || !draft.trim()}
              title={t("Çalıştır (Enter)")}
            >
              <IconSend />
            </button>
          </div>
          <div className="composer-hint">
            {history.length ? `son komut: ${shorten(history[history.length - 1], 64)}` : t("Hazır · Enter ile çalıştır")}
          </div>
        </footer>
      </div>
    </div>
  );
}
