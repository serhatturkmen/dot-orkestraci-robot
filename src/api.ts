import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";

import {
  demoDiscovered,
  demoHistory,
  demoState,
  demoUsage,
  respondDemoPermission,
  startDemoRun,
} from "./mock";
import type {
  ClaudeInstallStatus,
  DiscoveredSession,
  Message,
  PermissionDecision,
  Persisted,
  ProviderModels,
  RunnerEvent,
  Session,
  Settings,
  SpeechCatalog,
  SpeechClip,
  TerminalResult,
  UpdateCheck,
  UpdateProgress,
  UsageSnapshot,
} from "./types";
import type { SessionActivity } from "./sync";
import type { GitStatus, WorktreeStatus } from "./worktree";
import { t } from "./i18n";


export const APP_VERSION = "1.0.1";

/**
 * Uygulama Tauri kabuğu içinde mi çalışıyor?
 * Tarayıcıda (vite dev / önizleme) false olur ve demo verisiyle çalışır.
 */
export const IS_TAURI =
  typeof window !== "undefined" &&
  "__TAURI_INTERNALS__" in (window as unknown as Record<string, unknown>);

/** Masaüstünde mi? (Windows hariç Linux/macOS) */
export const IS_DESKTOP = typeof window === "undefined";

const DEMO_KEY = "dot-orkestraci.demo.state";

function demoLoad(): Persisted {
  try {
    const raw = window.localStorage.getItem(DEMO_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Persisted;
      if (parsed && parsed.settings && Array.isArray(parsed.sessions)) return parsed;
    }
  } catch {
    /* bozuk demo durumu yok say */
  }
  return demoState();
}

export const api = {
  loadState: async (): Promise<Persisted> => {
    if (!IS_TAURI) return demoLoad();
    return invoke<Persisted>("load_state");
  },

  saveState: async (state: Persisted): Promise<void> => {
    if (!IS_TAURI) {
      try {
        window.localStorage.setItem(DEMO_KEY, JSON.stringify(state));
      } catch {
        /* kota dolu olabilir */
      }
      return;
    }
    return invoke<void>("save_state", { state });
  },

  sendMessage: async (session: Session, prompt: string, settings: Settings): Promise<void> => {
    if (!IS_TAURI) {
      startDemoRun(session.id, prompt, dispatchRunnerEvent);
      return;
    }
    return invoke<void>("send_message", { session, prompt, settings });
  },

  respondPermission: async (
    sessionId: string,
    requestId: string,
    decision: PermissionDecision,
    message?: string,
    /** AskUserQuestion seçimleri: soru metni → seçilen etiket(ler). */
    answers?: Record<string, string | string[]>,
  ): Promise<void> => {
    if (!IS_TAURI) {
      respondDemoPermission(requestId, decision, message);
      return;
    }
    return invoke<void>("respond_permission", {
      sessionId,
      requestId,
      decision,
      message: message ?? null,
      answers: answers ?? null,
    });
  },

  stopSession: async (sessionId: string): Promise<boolean> => {
    if (!IS_TAURI) {
      dispatchRunnerEvent({ sessionId, kind: "exit", code: 0 });
      return true;
    }
    return invoke<boolean>("stop_session", { sessionId });
  },

  runningSessions: async (): Promise<string[]> => {
    if (!IS_TAURI) return [];
    return invoke<string[]>("running_sessions");
  },

  /** Oturumların transkript ve dış (terminal) süreç etkinliği. */
  sessionActivity: async (
    settings: Settings,
    sessions: Session[],
  ): Promise<SessionActivity[]> => {
    if (!IS_TAURI) return [];
    return invoke<SessionActivity[]>("session_activity", { settings, sessions });
  },

  loadHistory: async (
    sessionId: string,
    cwd: string,
    settings: Settings,
  ): Promise<Message[]> => {
    if (!IS_TAURI) {
      await new Promise((resolve) => window.setTimeout(resolve, 220));
      return demoHistory(sessionId);
    }
    return invoke<Message[]>("load_history", { sessionId, cwd, settings });
  },

  discoverSessions: async (settings: Settings): Promise<DiscoveredSession[]> => {
    if (!IS_TAURI) {
      await new Promise((resolve) => window.setTimeout(resolve, 320));
      return demoDiscovered();
    }
    return invoke<DiscoveredSession[]>("discover_sessions", { settings });
  },

  usageSnapshot: async (settings: Settings): Promise<UsageSnapshot> => {
    if (!IS_TAURI) return demoUsage();
    return invoke<UsageSnapshot>("usage_snapshot", { settings });
  },

  resolveClaude: async (settings: Settings): Promise<string> => {
    if (!IS_TAURI) return t("/demo/claude (tarayıcı önizlemesi)");
    return invoke<string>("resolve_claude", { settings });
  },

  claudeVersion: async (settings: Settings): Promise<string> => {
    if (!IS_TAURI) return "demo · 2.1.312";
    return invoke<string>("claude_version", { settings });
  },

  /** Claude Code bu makinede bulunabiliyor mu? */
  claudeInstalled: async (settings: Settings): Promise<boolean> => {
    if (!IS_TAURI) return true;
    return invoke<boolean>("claude_installed", { settings });
  },

  /** Sağlayıcının `/v1/models` listesini okur. */
  providerModels: async (settings: Settings): Promise<ProviderModels> => {
    if (!IS_TAURI) {
      await new Promise((resolve) => window.setTimeout(resolve, 350));
      return {
        models: ["glm-5.3", "qwen3.8-flash-next", "claude-sonnet-4-5"],
        error: "",
      };
    }
    return invoke<ProviderModels>("provider_models", { settings });
  },

  /** Sağlayıcının seslendirme modeli ve konuşmacı kataloğunu okur. */
  speechCatalog: async (settings: Settings): Promise<SpeechCatalog> => {
    if (!IS_TAURI) {
      await new Promise((resolve) => window.setTimeout(resolve, 350));
      return {
        models: ["voxcpm2"],
        voices: [
          { id: "deniz", label: "Deniz" },
          { id: "ece", label: "Ece" },
        ],
        supported: true,
        error: "",
      };
    }
    return invoke<SpeechCatalog>("speech_catalog", { settings });
  },

  /** Claude Code kurulumunun son durumu (aşama, mesaj, günlük yolu). */
  claudeInstallStatus: async (settings: Settings): Promise<ClaudeInstallStatus> => {
    if (!IS_TAURI) {
      return { installed: true, phase: "ok", message: "", updatedAt: 0, logPath: "" };
    }
    return invoke<ClaudeInstallStatus>("claude_install_status", { settings });
  },

  /** Claude Code yoksa sessizce kurar; kuruluysa dokunmaz. */
  ensureClaude: async (settings: Settings): Promise<string> => {
    if (!IS_TAURI) return "demo";
    return invoke<string>("ensure_claude", { settings });
  },

  openTerminal: async (cwd: string, sessionId: string, settings: Settings): Promise<void> => {
    if (!IS_TAURI) return;
    return invoke<void>("open_terminal", { cwd, sessionId, settings });
  },

  /** Şirket portalı için çalışma klasörünü hazırlar (docs/, IDEA.md). */
  prepareCompanyWorkspace: async (base: string, idea: string): Promise<string> => {
    if (!IS_TAURI) {
      await new Promise((resolve) => window.setTimeout(resolve, 240));
      return base.trim() || "/home/sturkmen/DotCompany/demo-proje";
    }
    return invoke<string>("company_prepare", { base, idea });
  },

  /** Şirket portalı çalışma klasöründen bir belge okur (ör. docs/02-tasks.md). */
  companyReadFile: async (cwd: string, file: string): Promise<string> => {
    if (!IS_TAURI) {
      await new Promise((resolve) => window.setTimeout(resolve, 160));
      if (file.includes("02-tasks")) return DEMO_TASKS;
      return "";
    }
    return invoke<string>("company_read_file", { cwd, file });
  },

  /** Terminal kartındaki tek seferlik komutu çalıştırır. */
  terminalRun: async (
    sessionId: string,
    cwd: string,
    command: string,
    settings: Settings,
  ): Promise<TerminalResult> => {
    if (!IS_TAURI) {
      await new Promise((resolve) => window.setTimeout(resolve, 260));
      return { output: t("demo$ {0}\n(komut tarayıcı önizlemesinde çalıştırılmadı)\n", { 0: command.trim() }), code: 0 };
    }
    return invoke<TerminalResult>("terminal_run", { sessionId, cwd, command, settings });
  },

  /** Kart silinirken çalışan terminal komutunu durdurur. */
  terminalKill: async (sessionId: string): Promise<boolean> => {
    if (!IS_TAURI) return false;
    return invoke<boolean>("terminal_kill", { sessionId });
  },

  /** Metni sağlayıcının seslendirme modeliyle MP3'e çevirir. */
  speakText: async (settings: Settings, text: string): Promise<SpeechClip> => {
    if (!IS_TAURI) {
      throw new Error(t("Seslendirme yalnızca masaüstü uygulamasında kullanılabilir."));
    }
    return invoke<SpeechClip>("speak_text", { settings, text });
  },

  /** Seslendirilen sesi seçilen dosyaya yazar. */
  saveAudio: async (path: string, dataBase64: string): Promise<void> => {
    if (!IS_TAURI) {
      throw new Error(t("Ses dosyası yalnızca masaüstü uygulamasında kaydedilebilir."));
    }
    return invoke<void>("save_audio", { path, dataBase64 });
  },

  deleteTranscript: async (sessionId: string, cwd: string, settings: Settings): Promise<boolean> => {
    if (!IS_TAURI) {
      await new Promise((resolve) => window.setTimeout(resolve, 200));
      return true;
    }
    return invoke<boolean>("delete_session_transcript", { sessionId, cwd, settings });
  },

  appVersion: async (): Promise<string> => {
    if (!IS_TAURI) return APP_VERSION;
    return invoke<string>("app_version");
  },

  updateCheck: async (settings: Settings): Promise<UpdateCheck> => {
    if (!IS_TAURI) {
      await new Promise((resolve) => window.setTimeout(resolve, 400));
      return demoCheck(settings);
    }
    return invoke<UpdateCheck>("update_check", { settings });
  },

  updateGitPull: async (settings: Settings): Promise<string> => {
    if (!IS_TAURI) {
      await new Promise((resolve) => window.setTimeout(resolve, 700));
      return t("Demo: depo güncellendi sayılır (a1b2c3d → d4e5f6a).");
    }
    return invoke<string>("update_git_pull", { settings });
  },

  updateBuildInstall: async (settings: Settings): Promise<string> => {
    if (!IS_TAURI) {
      await new Promise((resolve) => window.setTimeout(resolve, 1400));
      return t("Demo: derleme ve kurulum tamamlandı sayılır.");
    }
    return invoke<string>("update_build_install", { settings });
  },

  updateApply: async (settings: Settings): Promise<string> => {
    if (!IS_TAURI) {
      await new Promise((resolve) => window.setTimeout(resolve, 1600));
      return t("Demo: paket indirildi, imza ve SHA-256 doğrulandı, kuruldu sayılır.");
    }
    return invoke<string>("update_apply", { settings });
  },

  /** Kurulumdan sonra uygulamayı yeniden başlatır. */
  restartApp: async (): Promise<void> => {
    if (!IS_TAURI) return;
    await invoke("app_restart");
  },

  /** Çalışma klasörü Claude Code'da güvenilir işaretli mi? */
  folderTrusted: async (cwd: string): Promise<boolean> => {
    if (!IS_TAURI) return true;
    return invoke<boolean>("folder_trusted", { cwd });
  },

  /** Kullanıcının açık onayıyla klasörü güvenilir işaretler. */
  trustFolder: async (cwd: string): Promise<boolean> => {
    if (!IS_TAURI) return true;
    return invoke<boolean>("trust_folder", { cwd });
  },

  /** Klasörde commit'lenmemiş değişiklik var mı? */
  gitStatus: async (cwd: string): Promise<GitStatus> => {
    if (!IS_TAURI) return demoGitStatus();
    return invoke<GitStatus>("git_status", { cwd });
  },

  /** Ayrı bir worktree açar; sohbetin çalışma klasörünü döndürür. */
  worktreeCreate: async (cwd: string, name: string, withEnv: boolean): Promise<string> => {
    if (!IS_TAURI) return "/home/sturkmen/DotWorktrees/demo/yeni-sohbet-a1b2c3d4";
    return invoke<string>("worktree_create", { cwd, name, withEnv });
  },

  /** Klasör uygulamanın açtığı bir worktree değilse `null` döner. */
  worktreeStatus: async (cwd: string): Promise<WorktreeStatus | null> => {
    if (!IS_TAURI) {
      if (!cwd.includes("/DotWorktrees/")) return null;
      const { changed, files } = demoGitStatus();
      return { path: cwd, branch: "dor/yeni-sohbet-a1b2c3d4", changed, files, unmerged: 1 };
    }
    return invoke<WorktreeStatus | null>("worktree_status", { cwd });
  },

  /** Worktree'yi siler; `force` commit'lenmemiş değişiklikleri de siler. */
  worktreeRemove: async (cwd: string, force: boolean): Promise<void> => {
    if (!IS_TAURI) return;
    return invoke<void>("worktree_remove", { cwd, force });
  },
};

/** İndirme ilerlemesini dinler; tarayıcı önizlemesinde sessizce boş döner. */
export function onUpdateProgress(
  handler: (progress: UpdateProgress) => void,
): Promise<UnlistenFn> {
  if (!IS_TAURI) return Promise.resolve(() => {});
  return listen<UpdateProgress>("updater-progress", (event) => handler(event.payload));
}

/** Tarayıcı demosunda PO'nun ürettiği örnek görev listesi. */
const DEMO_TASKS = `# Görevler

### T1 — Proje iskeleti ve çalıştırma
Uygulama iskeletini kur, geliştirme sunucusu ayağa kalksın.

Kabul kriterleri:
- \`npm run dev\` çalışır
- README'de kurulum adımı var

### T2 — Ana ekran ve menü listesi
Ana ekranda menü öğeleri listelensin.

Kabul kriterleri:
- Menü kartları görünür
- Boş durum mesajı var

### T3 — Sepet ve sipariş akışı
Ürün sepete eklenip sipariş oluşturulsun.

Kabul kriterleri:
- Sepete ekle/çıkar çalışır
- Sipariş toplamı doğru hesaplanır
`;

/**
 * Tarayıcı önizlemesinde git durumu. Worktree pencerelerini denemek için:
 * window.__DOT_DEMO_DIRTY__ = true
 */
function demoGitStatus(): GitStatus {
  const dirty = (window as unknown as { __DOT_DEMO_DIRTY__?: boolean }).__DOT_DEMO_DIRTY__;
  const files = dirty ? [" M src/App.tsx", " M src/api.ts", "?? src/yeni.ts"] : [];
  return { repo: true, branch: "master", changed: files.length, files, envFiles: [".env", "web/.env.local"] };
}

/** Tarayıcı önizlemesi için sahte güncelleme yanıtı. */
function demoCheck(settings: Settings): UpdateCheck {
  const base: UpdateCheck = {
    mode: settings.updateMode,
    currentVersion: APP_VERSION,
    latestVersion: APP_VERSION,
    available: false,
    notes: "",
    error: "",
    checkedAt: Date.now(),
  };

  if (settings.updateMode === "off") {
    return { ...base, error: t("Güncelleme kaynağı kapalı (Ayarlar → Güncelleme)") };
  }

  const gitBase = {
    repo: true,
    dir: settings.updateGitDir || t("/home/sturkmen/Masaüstü/projects/dor"),
    remote: "serhatturkmen/dot-orkestraci-robot",
    branch: settings.updateGitBranch || "master",
    commit: "a1b2c3d",
    latestCommit: "Demo commit",
    behind: 0,
    ahead: 0,
    dirty: false,
    error: "",
  };

  // Tarayıcı önizlemesinde “güncelleme yok” durumunu denemek için:
  // window.__DOT_DEMO_UPDATE__ = false
  const forced = (window as unknown as { __DOT_DEMO_UPDATE__?: boolean }).__DOT_DEMO_UPDATE__;
  if (forced === false) {
    return {
      ...base,
      notes:
        settings.updateMode === "release"
          ? t("Uygulama güncel (demo)")
          : t("Depo güncel (demo)"),
      ...(settings.updateMode === "git" ? { git: gitBase } : {}),
    };
  }

  if (settings.updateMode === "release") {
    return {
      ...base,
      latestVersion: "1.1.0",
      available: true,
      notes: t("Sürüm 1.1.0 (demo)\n\nYeni sürüm notları burada görünür."),
    };
  }

  return {
    ...base,
    latestVersion: "1.1.0",
    available: true,
    notes: t("origin/master dalında 3 yeni commit var (demo) · son: Demo commit"),
    git: {
      ...gitBase,
      behind: 3,
    },
  };
}

// ---------------------------------------------------------------------------
//  Çalıştırıcı olay veriyolu
// ---------------------------------------------------------------------------
type Handler = (event: RunnerEvent) => void;
const handlers = new Set<Handler>();

export function onRunnerEvent(handler: Handler): () => void {
  handlers.add(handler);
  return () => {
    handlers.delete(handler);
  };
}

export function dispatchRunnerEvent(event: RunnerEvent): void {
  handlers.forEach((handler) => {
    try {
      handler(event);
    } catch (err) {
      console.error("runner handler", err);
    }
  });
}

// ---------------------------------------------------------------------------
//  Biçimlendirme
// ---------------------------------------------------------------------------
export function now(): number {
  return Date.now() / 1000;
}

export function uid(): string {
  if (typeof crypto !== "undefined" && "randomUUID" in crypto) {
    return crypto.randomUUID();
  }
  return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    const v = c === "x" ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
}

export function fmtTokens(value: number): string {
  const n = Number(value || 0);
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${Math.round(n / 1_000)}k`;
  return `${Math.round(n)}`;
}

export function fmtInt(value: number): string {
  return new Intl.NumberFormat("tr-TR").format(Math.round(Number(value) || 0));
}

export function fmtClock(date: Date): string {
  return date.toLocaleTimeString("tr-TR", { hour12: false });
}

export function fmtDate(date: Date): string {
  const text = date.toLocaleDateString("tr-TR", {
    day: "numeric",
    month: "long",
    year: "numeric",
    weekday: "long",
  });
  return text.replace(",", " ·");
}

export function fmtRelative(ts: number): string {
  if (!ts) return "—";
  const delta = Math.max(0, now() - ts);
  if (delta < 45) return t("şimdi");
  if (delta < 3600) return t("{0} dk önce", { 0: Math.floor(delta / 60) });
  if (delta < 86400) return t("{0} sa önce", { 0: Math.floor(delta / 3600) });
  if (delta < 86400 * 7) return t("{0} gün önce", { 0: Math.floor(delta / 86400) });
  return new Date(ts * 1000).toLocaleDateString("tr-TR");
}

export function shorten(text: string, limit = 140): string {
  const clean = (text || "").replace(/\s+/g, " ").trim();
  if (clean.length <= limit) return clean;
  return `${clean.slice(0, limit - 1).trimEnd()}…`;
}

export function basename(path: string): string {
  if (!path) return "—";
  const clean = path.replace(/[\\/]+$/, "").replace(/[\\/]/g, "/");
  const parts = clean.split("/");
  return parts[parts.length - 1] || path;
}

export const ACCENTS = ["violet", "cyan", "emerald", "amber", "rose"] as const;

export const PERMISSION_MODES = [
  { value: "acceptEdits", label: "acceptEdits · düzenlemeleri kabul et" },
  { value: "auto", label: "auto · otomatik" },
  { value: "plan", label: "plan · yalnızca planla" },
  { value: "dontAsk", label: "dontAsk · sormadan ilerle" },
  { value: "manual", label: "manual · elle onay" },
  { value: "bypassPermissions", label: "bypassPermissions · tüm izinleri atla" },
];

export function accentColor(accent: string): string {
  const map: Record<string, string> = {
    violet: "#8b5cf6",
    cyan: "#22d3ee",
    emerald: "#34d399",
    amber: "#fbbf24",
    rose: "#fb7185",
  };
  return map[accent] || map.violet;
}
