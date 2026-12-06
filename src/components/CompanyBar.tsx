import { useState } from "react";

import { fmtInt } from "../api";
import type { CompanyRun, CompanyStage } from "../types";
import { STAGE_LABEL, STAGE_ORDER, STAGE_ROLE } from "../company";
import { IconRefresh, IconSpark, IconStop, IconTrash } from "./Icons";
import { t } from "../i18n";


interface CompanyBarProps {
  run: CompanyRun | null;
  /** Yeni çalışma hazırlanırken butonlar kilitlenir. */
  preparing?: boolean;
  onStop: () => void;
  onResume: () => void;
  /** Portalı baştan oluşturur; kullanıcının yazdığı fikir iletilir. */
  onRecreate: (message: string) => void;
  onDelete: () => void;
}

const STAGE_INDEX: Record<CompanyStage, number> = {
  idle: -1,
  ceo: 0,
  po: 1,
  assign: 2,
  dev: 3,
  review: 4,
  test: 5,
  final: 6,
  done: 7,
  error: -1,
};

/** Şirket portalı sayfasının üstündeki otomatik çalışma çubuğu. */
export function CompanyBar({
  run,
  preparing = false,
  onStop,
  onResume,
  onRecreate,
  onDelete,
}: CompanyBarProps) {
  const [recreateOpen, setRecreateOpen] = useState(false);
  const [draft, setDraft] = useState("");
  const [confirmDelete, setConfirmDelete] = useState(false);

  const canRecreate = draft.trim().length > 0 && !preparing;

  const submitRecreate = () => {
    const value = draft.trim();
    if (!value || preparing) return;
    onRecreate(value);
    setDraft("");
    setRecreateOpen(false);
    setConfirmDelete(false);
  };

  const toggleRecreate = () => {
    setRecreateOpen((open) => !open);
    setConfirmDelete(false);
  };

  const controls = (
    <>
      <button
        className="ghost-btn"
        onClick={toggleRecreate}
        disabled={preparing}
        title={t("Portalı yeni bir fikirle baştan oluştur")}
      >
        <IconRefresh size={13} />
        {" "}{t("Yeniden oluştur")}{" "}</button>
      {confirmDelete ? (
        <button
          className="danger-btn company-delete-btn"
          onClick={onDelete}
          title={t("Portal silinecek; çalışma klasöründeki dosyalar korunur")}
        >
          <IconTrash size={13} />
          {" "}{t("Silinsin mi?")}{" "}</button>
      ) : (
        <button
          className="ghost-btn company-delete-btn"
          onClick={() => {
            setConfirmDelete(true);
            setRecreateOpen(false);
          }}
          disabled={preparing}
          title={t("Portalı ve ekip kartlarını panodan kaldır")}
        >
          <IconTrash size={13} />
          {" "}{t("Sil")}{" "}</button>
      )}
    </>
  );

  const recreateForm = recreateOpen ? (
    <div className="company-recreate">
      <textarea
        className="company-recreate-input"
        placeholder={t("Yeni uygulama fikrini yaz…  (Enter ile baştan oluştur · Shift+Enter yeni satır)")}
        value={draft}
        autoFocus
        rows={1}
        onChange={(event) => setDraft(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            setRecreateOpen(false);
            setDraft("");
            return;
          }
          if (event.key === "Enter" && !event.shiftKey) {
            event.preventDefault();
            submitRecreate();
          }
        }}
      />
      <button
        className="primary-btn company-recreate-btn"
        onClick={submitRecreate}
        disabled={!canRecreate}
        title={t("Fikri yazıp portalı yeniden oluştur (Enter)")}
      >
        <IconRefresh size={13} />
        {preparing ? t("Hazırlanıyor…") : t("Baştan oluştur")}
      </button>
      <button
        className="ghost-btn"
        onClick={() => {
          setRecreateOpen(false);
          setDraft("");
        }}
      >
        {" "}{t("Vazgeç")}{" "}</button>
    </div>
  ) : null;

  if (!run) {
    return (
      <div className="company-bar idle">
        <div className="company-bar-left">
          <span className="company-badge">
            <IconSpark size={13} />
            {" "}{t("ŞİRKET PORTALI")}{" "}</span>
          <span className="company-message">
            {" "}{t("Henüz bir proje yok. Aşağıdaki kutuya uygulama fikrini yaz ve ekibi başlat.")}{" "}</span>
        </div>
        <div className="company-bar-right">{controls}</div>
        {recreateForm}
      </div>
    );
  }

  // Plan aşamasından sonra görev döngüsü başlar; önceki aşamaları "bitti" say.
  const planDone = run.taskTotal > 0 || STAGE_INDEX[run.stage] >= STAGE_INDEX.assign;
  const active = STAGE_INDEX[run.stage] ?? -1;
  const done = run.status === "done";
  const failed = run.status === "error";
  // Hata, aşama korunarak kaydedilir; böylece aynı ajan sürdürülebilir.
  const resumable = run.status === "paused" || (failed && STAGE_ROLE[run.stage] !== null);
  const total = run.taskTotal || run.tasks.length;
  const showTask = total > 0 && (run.stage === "assign" || planDone);
  const tokenTotal = run.tokens
    ? run.tokens.input + run.tokens.output + run.tokens.cacheCreation + run.tokens.cacheRead
    : 0;

  return (
    <div className={`company-bar ${run.status}`}>
      <div className="company-bar-left">
        <span className="company-badge">
          <IconSpark size={13} />
          {" "}{t("ŞİRKET PORTALI")}{" "}</span>
        <div className="company-stages">
          {STAGE_ORDER.map((stage, index) => {
            let state: "done" | "active" | "todo" | "error";
            if (done) state = "done";
            else if (failed && index === active) state = "error";
            else if (stage === "po" && planDone && run.stage !== "po") state = "done";
            else if (index < active) state = "done";
            else if (index === active) state = "active";
            else state = "todo";
            return (
              <span key={stage} className={`company-stage ${state}`} title={t(STAGE_LABEL[stage])}>
                <span className="company-stage-dot" />
                {t(STAGE_LABEL[stage])}
              </span>
            );
          })}
        </div>
      </div>

      <div className="company-bar-right">
        <span className="company-message" title={run.message}>
          {showTask ? t("Görev {0}/{1}", { 0: Math.min(run.taskIndex + 1, total), 1: total }) : ""}
          {showTask && run.taskTitle ? ` · ${run.taskTitle}` : ""}
          {run.message ? ` · ${run.message}` : ""}
        </span>
        {run.status === "running" && total > 0 ? (
          <span className="company-iter">
            {" "}{t("tur")}{" "}{run.iteration}/{run.maxIterations}
          </span>
        ) : null}
        {tokenTotal > 0 ? (
          <span
            className="company-iter"
            title={t("giriş {0} · önbellek {1} · çıkış {2}", { 0: fmtInt(run.tokens?.input ?? 0), 1: fmtInt(
              (run.tokens?.cacheRead ?? 0) + (run.tokens?.cacheCreation ?? 0),
            ), 2: fmtInt(run.tokens?.output ?? 0) })}
          >
            {fmtInt(tokenTotal)} {" "}{t("token")}{" "}</span>
        ) : null}
        {run.status === "running" || run.status === "paused" ? (
          <button className="stop-btn" onClick={onStop} title={t("Otomatik çalışmayı durdur")}>
            <IconStop size={13} />
            {" "}{t("Durdur")}{" "}</button>
        ) : null}
        {resumable ? (
          <button
            className="ghost-btn"
            onClick={onResume}
            title={
              failed
                ? t("Hata alan ajanı kaldığı yerden sürdür")
                : t("Duraklatılan çalışmayı sürdür")
            }
          >
            {" "}{t("Sürdür")}{" "}</button>
        ) : null}
        {done ? <span className="company-done">{t("✓ deploya hazır")}</span> : null}
        {failed ? <span className="company-failed">{t("hata")}</span> : null}
        {controls}
      </div>

      {recreateForm}
    </div>
  );
}
