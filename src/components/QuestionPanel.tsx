import { useState } from "react";

import type { PermissionRequest, QuestionSpec } from "../types";
import { t } from "../i18n";


interface QuestionPanelProps {
  request: PermissionRequest;
  /** Aynı oturumda bekleyen başka onay var mı? */
  queued: number;
  onAnswer: (answers: Record<string, string | string[]>) => void;
  onDecline: () => void;
}

/**
 * Claude'un AskUserQuestion aracıyla sorduğu seçenekli sorunun uygulama
 * içi hâli; sohbet penceresinin içinde (yazı kutusunun üstünde) görünür.
 *
 * Terminaldeki soru kartının karşılığıdır: seçenekler buton olarak
 * gösterilir ve seçim, terminalden seçilmiş gibi CLI'ye iletilir
 * (`updatedInput.answers`). Tek soru + tek seçimde butona basmak anında
 * yanıtlar; çok sorulu veya çok seçimli akışlarda "Gönder" onaylar.
 * Panel sohbet geçmişine yazılmaz; yanıtlanınca iz bırakmadan kaybolur.
 */
export function QuestionPanel({
  request,
  queued,
  onAnswer,
  onDecline,
}: QuestionPanelProps) {
  const questions: QuestionSpec[] = request.questions ?? [];
  const [picked, setPicked] = useState<Record<number, string | string[]>>({});
  const [other, setOther] = useState<Record<number, string>>({});

  /** Tek soru ve tek seçim: butona basmak anında yanıtlar. */
  const instant = questions.length === 1 && !questions[0].multiSelect;

  const valueOf = (index: number): string | string[] | undefined => {
    const typed = other[index]?.trim();
    if (typed) return typed;
    return picked[index];
  };

  const ready = questions.every((_, index) => valueOf(index) !== undefined);

  const submit = () => {
    if (!ready) return;
    const answers: Record<string, string | string[]> = {};
    questions.forEach((spec, index) => {
      const value = valueOf(index);
      if (value !== undefined) answers[spec.question] = value;
    });
    onAnswer(answers);
  };

  const pick = (index: number, spec: QuestionSpec, label: string) => {
    if (spec.multiSelect) {
      const current = Array.isArray(picked[index]) ? (picked[index] as string[]) : [];
      const next = current.includes(label)
        ? current.filter((item) => item !== label)
        : [...current, label];
      setPicked((prev) => ({ ...prev, [index]: next }));
      return;
    }
    if (instant) {
      onAnswer({ [spec.question]: label });
      return;
    }
    setPicked((prev) => ({ ...prev, [index]: label }));
  };

  const isSelected = (index: number, label: string) => {
    const value = picked[index];
    return Array.isArray(value) ? value.includes(label) : value === label;
  };

  return (
    <section className="approval-panel" role="group" aria-label={t("Claude bir soru soruyor")}>
      <div className="approval-head">
        <span className="approval-title">{t("Claude bir soru soruyor")}</span>
        {queued > 0 ? <span className="approval-queue">+{queued}</span> : null}
      </div>
      <div className="question-list">
        {questions.map((spec, index) => (
          <div className="question-item" key={index}>
            {spec.header ? <div className="question-header">{spec.header}</div> : null}
            <div className="question-text">{spec.question}</div>
            <div className="question-options">
              {spec.options.map((option) => (
                <button
                  key={option.label}
                  type="button"
                  className={`question-option${isSelected(index, option.label) ? " active" : ""}`}
                  onClick={() => pick(index, spec, option.label)}
                >
                  <span className="question-option-label">{option.label}</span>
                  {option.description ? (
                    <span className="question-option-desc">{option.description}</span>
                  ) : null}
                </button>
              ))}
              <label className="question-other">
                <input
                  className="input"
                  value={other[index] ?? ""}
                  placeholder={t("Diğer — kendi cevabını yaz")}
                  onChange={(event) =>
                    setOther((prev) => ({ ...prev, [index]: event.target.value }))
                  }
                  onKeyDown={(event) => {
                    if (event.key === "Enter") {
                      event.preventDefault();
                      if (instant && valueOf(index) !== undefined) submit();
                    }
                  }}
                />
              </label>
            </div>
          </div>
        ))}

        <div className="permission-hint">
          {" "}{t("Seçimin Claude'a terminalden yapılmış gibi iletilir.")}{" "}{multiSelectHint(questions)}
        </div>
      </div>

      <div className="approval-actions">
        <button className="ghost-btn lg" onClick={onDecline}>
          {" "}{t("Vazgeç")}{" "}</button>
        {instant ? null : (
          <button className="primary-btn" disabled={!ready} onClick={submit}>
            {" "}{t("Gönder")}{" "}</button>
        )}
      </div>
    </section>
  );
}

function multiSelectHint(questions: QuestionSpec[]): string {
  return questions.some((spec) => spec.multiSelect)
    ? t(" Çok seçimli sorularda birden fazla seçenek işaretleyebilirsin.")
    : "";
}
