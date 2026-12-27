import { t } from "../i18n";

interface ChangedFilesProps {
  files: string[];
  /** Toplam sayı; liste kısaltılmış olabilir. */
  total: number;
}

/** Commit'lenmemiş dosyaların kısa listesi. */
export function ChangedFiles({ files, total }: ChangedFilesProps) {
  const hidden = total - files.length;
  return (
    <pre className="permission-code worktree-files">
      <code>
        {files.join("\n")}
        {hidden > 0 ? `\n${t("… ve {0} dosya daha", { 0: hidden })}` : ""}
      </code>
    </pre>
  );
}
