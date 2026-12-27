/** Yeni sohbetin açılacağı klasörün git durumu. */
export interface GitStatus {
  /** Worktree açılabilir mi? (git deposu ve en az bir commit var) */
  repo: boolean;
  branch: string;
  /** Commit'lenmemiş dosya sayısı. */
  changed: number;
  /** İlk dosyalar, `git status` biçiminde (ör. ` M src/App.tsx`). */
  files: string[];
  /** Git'in yok saydığı `.env` dosyaları (depo köküne göre). */
  envFiles: string[];
}

/** Uygulamanın açtığı bir worktree'nin durumu. */
export interface WorktreeStatus {
  path: string;
  branch: string;
  changed: number;
  files: string[];
  /** Başka hiçbir dalda bulunmayan commit sayısı. */
  unmerged: number;
}

function normalize(path: string): string {
  return path.trim().replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
}

/**
 * Worktree'yi `id` dışında kullanan bir kart var mı?
 *
 * Kopyalanan kartlar aynı klasörü paylaşır; biri silinince diğerinin çalışma
 * klasörü yok edilmemelidir. Büyük/küçük harf yok sayılır: yanlış eşleşme en
 * fazla klasörün korunmasına yol açar.
 */
export function worktreeInUse(
  sessions: { id: string; cwd: string }[],
  id: string,
  worktreePath: string,
): boolean {
  const root = normalize(worktreePath);
  return sessions.some((session) => {
    if (session.id === id) return false;
    const cwd = normalize(session.cwd);
    return cwd === root || cwd.startsWith(`${root}/`);
  });
}
