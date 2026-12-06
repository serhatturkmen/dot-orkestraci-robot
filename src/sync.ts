import type { Session, Status } from "./types";

/**
 * Rust tarafındaki `session_activity` komutunun döndürdüğü transkript/süreç
 * özeti. Kart durumu gerçek Claude oturumuyla bu bilgiyle eşitlenir.
 */
export interface SessionActivity {
  id: string;
  /** Transkript dosyasının son yazılma zamanı (ms, epoch). Dosya yoksa 0. */
  modifiedMs: number;
  /** Son anlamlı transkript kaydı: `user`, `assistant` veya boş. */
  lastKind: string;
  /** Terminalde `claude -p …` olarak çalışan bir süreç var. */
  externalHeadless: boolean;
  /** Terminalde etkileşimli `claude --resume …` oturumu açık. */
  externalInteractive: boolean;
}

/**
 * Transkript bu süre içinde yazıldıysa oturum çalışıyor sayılır. Uzun araç
 * çağrılarında dosya yazımı durabildiği için pencere geniş tutulur.
 */
export const ACTIVE_WINDOW_MS = 90_000;

/**
 * Kart durumunu gerçek süreç/transkript durumuyla eşitler.
 *
 * `null` dönerse mevcut durum doğru; değiştirmeye gerek yok.
 * Amaç, dor'un başlatmadığı (terminalde sürdürülen) oturumların da doğru
 * etiketi göstermesi ve uygulama yeniden açıldığında bayat `running`
 * durumlarının temizlenmesidir.
 */
export function reconcileStatus(
  session: Session,
  live: boolean,
  activity: SessionActivity | undefined,
  nowMs: number,
): Status | null {
  // Terminal kartlarının kendi çalışma modeli var; transkriptleri yok.
  if (session.terminal) return null;

  // dor bu oturum için canlı bir süreç tutuyor: tartışmasız çalışıyor.
  if (live) return session.status === "running" ? null : "running";

  const lastKind = activity?.lastKind || "";

  // Terminalde başlatılmış headless (`claude -p`) süreç tur bitince çıkar;
  // yaşadığı sürece çalışıyor kabul edilir.
  if (activity?.externalHeadless) {
    return session.status === "running" ? null : "running";
  }

  // Etkileşimli oturum tur bitince de açık kalır. Son transkript kaydı
  // Claude'un yanıtıysa iş bitmiştir; değilse yanıt bekleniyor demektir.
  if (activity?.externalInteractive) {
    if (!lastKind) return session.status === "running" ? "idle" : null;
    const next: Status = lastKind === "assistant" ? "done" : "running";
    return session.status === next ? null : next;
  }

  // Süreç görünmüyor ama transkript yeni yazıldıysa (ör. süreç başka bir
  // kullanıcı alanında) yine de etkin say.
  const fresh = Boolean(
    activity && activity.modifiedMs > 0 && nowMs - activity.modifiedMs <= ACTIVE_WINDOW_MS,
  );
  if (fresh && lastKind !== "assistant") {
    return session.status === "running" ? null : "running";
  }

  // dor süreci yok, dışarıda da etkinlik yok: bayat `running` durumunu düzelt.
  if (session.status === "running") {
    return lastKind === "assistant" ? "done" : "idle";
  }

  // Geçmişi tamamlanmış (içe aktarılmış) oturum "beklemede" kalmasın.
  if (session.status === "idle" && lastKind === "assistant") {
    return "done";
  }

  return null;
}
