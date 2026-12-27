/**
 * Sürüm notları.
 *
 * Uygulama güncellendikten sonra, kullanıcının gördüğü son sürüm ile
 * çalışan sürüm arasındaki kayıtlar tek bir pencerede gösterilir.
 * Yeni sürüm yayınlarken buraya bir kayıt eklemek yeterlidir; kayıt
 * yoksa pencere sessizce açılmaz.
 */
export interface ReleaseNote {
  /** `1.2.0` biçiminde sürüm (başındaki `v` sayılmaz). */
  version: string;
  title: string;
  /** İsteğe bağlı tarih etiketi, örn. "Kasım 2026". */
  date?: string;
  /** Kısa, kullanıcı odaklı yenilik maddeleri. */
  highlights: string[];
  /** Ek notlar: davranış değişiklikleri, uyarılar vb. */
  notes?: string[];
}

/** En yeniden eskiye doğru sürüm notları. */
export const RELEASES: ReleaseNote[] = [
  {
    version: "1.0.2",
    title: "Sohbete özel worktree",
    date: "Aralık 2026",
    highlights: [
      "Klasörde commit'lenmemiş değişiklik varken yeni sohbet açılırsa ayrı bir git worktree'si önerilir; sohbetler birbirinin dosyalarını etkilemez.",
      "Worktree açılırken .env dosyalarının da kopyalanıp kopyalanmayacağı sorulur.",
      "Worktree'deki bir sohbet silinirken veya panodan kaldırılırken değişiklikler gösterilir ve worktree'nin silinip silinmeyeceği sorulur.",
      "Proje artık MIT lisanslı açık kaynak.",
    ],
    notes: [
      "Worktree'ler kullanıcı klasöründeki DotWorktrees altında tutulur. node_modules gibi yok sayılan klasörler kopyalanmaz; bağımlılıkları yeniden kurman gerekebilir.",
    ],
  },
  {
    version: "1.0.1",
    title: "Daha anlaşılır hatalar",
    date: "Aralık 2026",
    highlights: [
      "Claude süreci yanıt vermeden kapanırsa artık sessiz kalmıyor: nedeni (kod ve hata özeti) sohbette ve kartta görünüyor.",
      "Bir oturum başka bir süreçte (terminal, arka plan oturumu) açıksa mesaj gönderirken uyarı çıkıyor ve sohbetin altında kalıcı not görünüyor.",
    ],
    notes: [
      "Başka bir süreçte açık olan bir oturuma uygulamadan yazılan mesaj, o süreç tarafından görülmeyebilir; kapalı oturumlara devam etmek sorunsuz çalışır.",
    ],
  },
  {
    version: "1.0.0",
    title: "İlk sürüm",
    date: "Aralık 2026",
    highlights: [
      "Claude Code oturumlarını kart panosunda yönet: sürükle, boyutlandır, sayfalara ayır.",
      "İzin ve seçenekli sorular sohbet penceresinin içinde, yazı kutusunun üstünde gösterilir.",
      "Şirket portalı: bir fikir ver, 5 ekip sırayla çalışıp deploya hazır rapor çıkarsın.",
      "Windows ve Linux desteği, 6 dilde arayüz, imzalı otomatik güncelleme.",
    ],
  },
];

function versionParts(text: string): number[] {
  return text
    .trim()
    .replace(/^v/i, "")
    .split(/[^0-9]+/)
    .filter((part) => part !== "")
    .map((part) => Number.parseInt(part, 10) || 0);
}

/** `a` sürümü `b` sürümünden yeni mi? */
export function isNewerVersion(a: string, b: string): boolean {
  const left = versionParts(a);
  const right = versionParts(b);
  const length = Math.max(left.length, right.length);
  for (let index = 0; index < length; index += 1) {
    const l = left[index] ?? 0;
    const r = right[index] ?? 0;
    if (l !== r) return l > r;
  }
  return false;
}

/** Belirli bir sürümün notu (varsa). */
export function releaseFor(version: string): ReleaseNote[] {
  const wanted = versionParts(version);
  const found = RELEASES.find((release) => {
    const parts = versionParts(release.version);
    const length = Math.max(parts.length, wanted.length);
    for (let index = 0; index < length; index += 1) {
      if ((parts[index] ?? 0) !== (wanted[index] ?? 0)) return false;
    }
    return true;
  });
  return found ? [found] : [];
}

/**
 * `lastSeen` sürümünden sonra, `current` sürümüne kadar yayınlanan notlar.
 * İlk kurulumda (`lastSeen` boş) geçmiş notlar gösterilmez.
 */
export function releasesSince(lastSeen: string, current: string): ReleaseNote[] {
  const from = lastSeen.trim();
  const to = current.trim();
  if (!from || !to || !isNewerVersion(to, from)) return [];
  return RELEASES.filter(
    (release) =>
      isNewerVersion(release.version, from) && !isNewerVersion(release.version, to),
  ).sort((a, b) => (isNewerVersion(a.version, b.version) ? -1 : 1));
}
