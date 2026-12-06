import { useState } from "react";

import type { PermissionDecision, PermissionRequest } from "../types";
import { t } from "../i18n";


interface PermissionPanelProps {
  request: PermissionRequest;
  /** Aynı oturumda bekleyen başka onay var mı? */
  queued: number;
  onDecide: (decision: PermissionDecision, message?: string) => void;
}

function inputText(input: unknown): string {
  if (input == null) return "";
  if (typeof input === "string") return input;
  try {
    return JSON.stringify(input, null, 2);
  } catch {
    return String(input);
  }
}

/** Araç girdisinden en anlamlı tek satırı seçer (komut, dosya yolu vb.). */
function primaryLine(input: unknown): string {
  if (!input || typeof input !== "object") return "";
  const obj = input as Record<string, unknown>;
  for (const key of ["command", "file_path", "path", "url", "pattern", "query"]) {
    const value = obj[key];
    if (typeof value === "string" && value.trim()) return value.trim();
  }
  return "";
}

/**
 * Claude'un araç kullanma izni, sohbet penceresinin içinde (yazı kutusunun
 * üstünde) gösterilir. Açılır pencere değildir: dışarı tıklamak ya da Escape
 * onayı reddetmez, karar yalnızca düğmelerle verilir. Panel sohbet geçmişine
 * yazılmaz; karar verilince kaybolur ve geriye iz bırakmaz.
 */
export function PermissionPanel({ request, queued, onDecide }: PermissionPanelProps) {
  const [reason, setReason] = useState("");
  const headline = primaryLine(request.input);
  const detail = inputText(request.input);

  return (
    <section className="approval-panel" role="group" aria-label={t("İzin gerekiyor")}>
      <div className="approval-head">
        <span className="approval-title">{t("İzin gerekiyor")}</span>
        <span className="approval-tool">{request.tool}</span>
        {queued > 0 ? <span className="approval-queue">+{queued}</span> : null}
      </div>

      <div className="permission-body">
        <p className="permission-text">
          Claude <b>{request.tool}</b> {" "}{t("aracını kullanmak istiyor. Devam etmesine izin veriyor musun?")}{" "}</p>

        {headline ? (
          <pre className="permission-code">
            <code>{headline}</code>
          </pre>
        ) : null}

        {detail && detail !== headline ? (
          <details className="permission-details">
            <summary>{t("Araç girdisini göster")}</summary>
            <pre className="permission-code">
              <code>{detail}</code>
            </pre>
          </details>
        ) : null}

        {request.blockedPath ? (
          <div className="permission-meta">
            <span>{t("Engellenen yol")}</span>
            <span className="mono">{request.blockedPath}</span>
          </div>
        ) : null}

        <input
          className="permission-input"
          value={reason}
          aria-label={t("Reddetme gerekçesi (isteğe bağlı)")}
          placeholder={t("Reddetme gerekçesi (isteğe bağlı)")}
          onChange={(event) => setReason(event.target.value)}
        />
      </div>

      <div className="approval-actions">
        <button className="ghost-btn lg" onClick={() => onDecide("deny", reason.trim() || undefined)}>
          {" "}{t("Hayır")}{" "}</button>
        {request.suggestions.length > 0 ? (
          <button className="secondary-btn lg" onClick={() => onDecide("always")}>
            {" "}{t("Her zaman izin ver")}{" "}</button>
        ) : null}
        <button className="primary-btn" onClick={() => onDecide("allow")}>
          {" "}{t("Evet")}{" "}</button>
      </div>
    </section>
  );
}
