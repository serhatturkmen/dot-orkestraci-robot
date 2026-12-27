import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { listen } from "@tauri-apps/api/event";

import {
  IS_TAURI,
  api,
  dispatchRunnerEvent,
  fmtInt,
  fmtTokens,
  now,
  onRunnerEvent,
  onUpdateProgress,
  shorten,
  uid,
} from "./api";
import type {
  AgentRole,
  BoardPage,
  CompanyRun,
  ClaudeInstallStatus,
  PageTheme,
  DiscoveredSession,
  PermissionDecision,
  PermissionRequest,
  Persisted,
  RunnerEvent,
  Session,
  Settings,
  UsageSnapshot,
} from "./types";
import { ChatDialog } from "./components/ChatDialog";
import { CompanyBar } from "./components/CompanyBar";
import { TerminalDialog } from "./components/TerminalDialog";
import { DeleteSessionDialog } from "./components/DeleteSessionDialog";
import { ImportDialog } from "./components/ImportDialog";
import { NewSessionDialog, type NewSessionData } from "./components/NewSessionDialog";
import { PageBar } from "./components/PageBar";
import { TrustDialog } from "./components/TrustDialog";
import { WorktreePromptDialog } from "./components/WorktreePromptDialog";
import { WorktreeRemoveDialog } from "./components/WorktreeRemoveDialog";
import { worktreeInUse, type GitStatus, type WorktreeStatus } from "./worktree";
import { QuickComposer } from "./components/QuickComposer";
import type { ComposerMode } from "./components/ModePicker";
import { SessionCard } from "./components/SessionCard";
import { SettingsDialog } from "./components/SettingsDialog";
import { LanguageGate } from "./components/LanguageGate";
import { TopBar, type UpdatePhase } from "./components/TopBar";
import { ReleaseNotesPage } from "./components/ReleaseNotesPage";
import { focusActiveTextInput, isTypingTarget } from "./focus";
import { reconcileStatus } from "./sync";
import { releaseFor, releasesSince, type ReleaseNote } from "./releases";
import { IconImport, IconPlus, IconSpark } from "./components/Icons";
import {
  type ArrowDirection,
  CARD_GAP,
  CARD_H,
  CARD_MARGIN,
  CARD_W,
  GRID_STEP,
  MIN_H,
  MIN_W,
  alignLayout,
  cardBounds,
  clampRect,
  findFreeSpot,
  firstInReadingOrder,
  nearestFreeSpot,
  neighborInDirection,
  normalizeLayout,
  pageLayout,
  rebaseToTopLeft,
  repairOverflow,
  resizeLimits,
  snapIntoBounds,
  tidyLayout,
  snapToGrid,
  companyLayout,
  type CompanyRole,
} from "./layout";
import { newPageId, nextPageName, nextPageTheme, normalizePages } from "./pages";
import {
  COMPANY_HANDOFF_ROLES,
  COMPANY_ROLE_ORDER,
  ROLE_META,
  STAGE_ROLE,
  appendCompanyRequest,
  buildCompanyPrompt,
  companyAgentSession,
  companyHandoffPath,
  createCompanyRun,
  nextCompanyState,
  parseTasks,
  parseVerdict,
  portalPageName,
  resetCompanySession,
} from "./company";
import { initLanguage, isLanguage, setLanguage, t, useLanguage, type Language } from "./i18n";


/** Tuval kenarında bırakılacak dış boşluk (~1 cm). */
const CANVAS_PAD = CARD_MARGIN;

function sessionFromDiscovered(
  item: DiscoveredSession,
  index: number,
  defaultPermission: string,
): Session {
  return {
    id: item.id,
    name: shorten(item.title, 46) || t("İçe aktarılan oturum"),
    cwd: item.cwd,
    model: item.model,
    permissionMode: defaultPermission,
    accent: (["violet", "cyan", "emerald", "amber", "rose"] as const)[index % 5],
    page: "",
    x: CARD_MARGIN,
    y: CARD_MARGIN,
    w: CARD_W,
    h: CARD_H,
    createdAt: item.lastActivity,
    lastActivity: item.lastActivity,
    status: "idle",
    started: true,
    unread: 0,
    lastPreview: "",
    lastRole: "",
    outputs: item.outputs,
    pinned: false,
    agentRole: "",
    locked: false,
    terminal: false,
    terminalLog: [],
  };
}

/** Şirket portalına ait oturumlar (ajanlar dâhil) silinemez. */
function isPortalSession(session: Session, pages: BoardPage[]): boolean {
  if (session.locked && session.agentRole) return true;
  return pages.some((page) => page.id === session.page && page.kind === "company");
}

/** Terminal/sohbet kartları için normal bir pano sayfası seçer. */
function resolveBoardPage(current: Persisted): { pageId: string; pages: BoardPage[] } {
  const usable = (page: BoardPage) => page.kind !== "company" && page.kind !== "release";
  const active = current.pages.find((page) => page.id === current.activePage);
  if (active && usable(active)) {
    return { pageId: active.id, pages: current.pages };
  }
  const existing = current.pages.find(usable);
  if (existing) return { pageId: existing.id, pages: current.pages };
  const created: BoardPage = {
    id: newPageId(),
    name: nextPageName(current.pages.map((page) => page.name)),
    theme: nextPageTheme(current.pages),
    kind: "board",
    createdAt: now(),
  };
  return { pageId: created.id, pages: [...current.pages, created] };
}

export default function App() {
  // Dil değişiminde tüm ağacın yeniden çizilmesini sağlar.
  useLanguage();
  const [state, setState] = useState<Persisted | null>(null);
  const [usage, setUsage] = useState<UsageSnapshot | null>(null);
  const [usageNonce, setUsageNonce] = useState(0);
  const [running, setRunning] = useState<Set<string>>(new Set());
  /** Claude çalışırken yazılan mesajlar; süreç bitince sırayla gönderilir. */
  const queuedMessages = useRef<Map<string, string[]>>(new Map());
  /** Süreci başlatılmış oturumlar; state güncellenmeden önce de çift
   *  gönderimi engellemek için tutulur. */
  const activeSessions = useRef<Set<string>>(new Set());
  const [chatId, setChatId] = useState<string | null>(null);
  const [terminalId, setTerminalId] = useState<string | null>(null);
  const [companyPreparing, setCompanyPreparing] = useState(false);
  /** Ok tuşlarıyla gezinmede seçili kart. */
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [pendingFirst, setPendingFirst] = useState<Record<string, string>>({});
  const [approvals, setApprovals] = useState<PermissionRequest[]>([]);
  /** Başka bir süreçte (terminal, arka plan oturumu vb.) açık olan oturumlar. */
  const [externalLive, setExternalLive] = useState<Set<string>>(new Set());
  const externalLiveRef = useRef<Set<string>>(new Set());
  const [modal, setModal] = useState<"new" | "settings" | "import" | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<Session | null>(null);
  /** Bekleyen klasör güven onayı; kararı bekleyen oturum açma akışı. */
  const [trustPrompt, setTrustPrompt] = useState<{
    cwd: string;
    resolve: (ok: boolean) => void;
  } | null>(null);
  /** Bekleyen "worktree oluşturulsun mu?" sorusu. */
  const [worktreePrompt, setWorktreePrompt] = useState<{
    cwd: string;
    name: string;
    status: GitStatus;
    resolve: (cwd: string | null) => void;
  } | null>(null);
  /** Worktree'si için karar bekleyen silme/arşivleme işlemi. */
  const [worktreeRemoval, setWorktreeRemoval] = useState<{
    session: Session;
    archive: boolean;
    status: WorktreeStatus;
  } | null>(null);
  /** Güven/worktree soruları sürerken ikinci bir sohbet açılmasın. */
  const openingSession = useRef(false);
  const [updatePhase, setUpdatePhase] = useState<UpdatePhase>("idle");
  /** Güvenli sunucu güncellemesinde indirme yüzdesi (0–100). */
  const [updatePercent, setUpdatePercent] = useState<number | null>(null);
  /** Güncelleme sonrası gösterilecek sürüm notları (bir kez). */
  const [releaseNotes, setReleaseNotes] = useState<{
    version: string;
    releases: ReleaseNote[];
  } | null>(null);
  const updateBusy = useRef(false);
  const mainRef = useRef<HTMLElement>(null);
  const [viewport, setViewport] = useState({ width: 0, height: 0 });

  /** Tuval boyutu (render sırasında güncellenir). */
  const layoutRef = useRef({ width: 0, height: 0 });
  const [booted, setBooted] = useState(false);
  const [discovered, setDiscovered] = useState<DiscoveredSession[]>([]);
  const [discoverLoading, setDiscoverLoading] = useState(false);
  const [toast, setToast] = useState<{ text: string; tone: "info" | "error" } | null>(null);
  /**
   * Claude Code kurulum durumu. Kurulum arka planda ve sessizce çalışır; bu
   * durum yalnızca ilerlemeyi/başarısızlığı görünür kılmak içindir.
   */
  const [claudeStatus, setClaudeStatus] = useState<ClaudeInstallStatus | null>(null);
  const [claudeRetrying, setClaudeRetrying] = useState(false);

  // Görünür pano alanını ölç: tuval en az bu kadar olmalı, fazlası kaydırma yaratır.
  useEffect(() => {
    const el = mainRef.current;
    if (!el) return;
    const update = () => setViewport({ width: el.clientWidth, height: el.clientHeight });
    update();
    if (typeof ResizeObserver === "undefined") {
      window.addEventListener("resize", update);
      return () => window.removeEventListener("resize", update);
    }
    const observer = new ResizeObserver(update);
    observer.observe(el);
    return () => observer.disconnect();
  }, [booted]);

  // Güvenli sunucu güncellemesinin indirme ilerlemesi (Rust → arayüz).
  useEffect(() => {
    let alive = true;
    let unlisten: (() => void) | null = null;
    onUpdateProgress((progress) => {
      const value = progress.percent;
      setUpdatePercent(
        typeof value === "number" ? Math.max(0, Math.min(100, value)) : null,
      );
    })
      .then((fn) => {
        if (alive) unlisten = fn;
        else fn();
      })
      .catch((err) => console.warn("güncelleme ilerlemesi", err));
    return () => {
      alive = false;
      unlisten?.();
    };
  }, []);

  const saveTimer = useRef<number | null>(null);
  /** Son başarılı kayıt zamanı: yoğun akışta kayıt sürekli ertelenmesin. */
  const lastSaveAt = useRef(0);
  const toastTimer = useRef<number | null>(null);
  const stateRef = useRef<Persisted | null>(null);
  /** Güncel çalışan oturumlar; callback'lerde bayat closure kullanmamak için. */
  const runningRef = useRef<Set<string>>(new Set());
  const firstSave = useRef(true);
  /** Şirket ajanlarının son akış metinleri (karar işareti için). */
  const companyBuffers = useRef<Record<string, string>>({});
  /** handleEvent'ten çağrılan şirket ilerletme kancası. */
  const companyAdvanceRef = useRef<(sessionId: string, text: string) => void>(() => undefined);
  /** Şirket ajanlarının izin isteklerini otomatik onaylar. */
  const companyAllowRef = useRef<
    (sessionId: string, requestId: string, isQuestion?: boolean) => boolean
  >(() => false);
  /** Şirket ajanı hata verdiğinde akışı durdurur. */
  const companyFailRef = useRef<(sessionId: string, text?: string) => void>(() => undefined);

  stateRef.current = state;
  runningRef.current = running;

  const showToast = useCallback((message: string, tone: "info" | "error" = "info") => {
    setToast({ text: message, tone });
    if (toastTimer.current) window.clearTimeout(toastTimer.current);
    // Hata bildirimleri biraz daha uzun kalsın ki okunabilsin.
    toastTimer.current = window.setTimeout(() => setToast(null), tone === "error" ? 6000 : 3600);
  }, []);

  /**
   * Claude Code kurulumunun durumunu okur.
   *
   * Kurulum uygulama açılışında arka planda başlar; bu yoklama sayesinde
   * kullanıcı "kuruluyor" ve "başarısız" durumlarını görebilir. Kurulum
   * sürerken 4 saniyede bir, bittiğinde durur.
   */
  const refreshClaudeStatus = useCallback(async (settings?: Settings) => {
    const current = settings ?? stateRef.current?.settings;
    if (!current) return;
    try {
      const status = await api.claudeInstallStatus(current);
      setClaudeStatus(status);
    } catch (err) {
      console.warn("claude durumu", err);
    }
  }, []);

  useEffect(() => {
    if (!booted) return;
    void refreshClaudeStatus();
  }, [booted, refreshClaudeStatus]);

  // Yalnızca kurulum sürerken yokla; bittiğinde/başarısız olduğunda dur.
  useEffect(() => {
    if (!booted || claudeStatus?.phase !== "installing") return;
    const timer = window.setInterval(() => {
      void refreshClaudeStatus();
    }, 3000);
    return () => window.clearInterval(timer);
  }, [booted, claudeStatus?.phase, refreshClaudeStatus]);

  /** Kurulum başarısız olduğunda kullanıcı isteğiyle yeniden dener. */
  const retryClaudeInstall = useCallback(async () => {
    const settings = stateRef.current?.settings;
    if (!settings || claudeRetrying) return;
    setClaudeRetrying(true);
    try {
      const message = await api.ensureClaude(settings);
      showToast(message);
      await refreshClaudeStatus(settings);
    } catch (err) {
      showToast(t("Claude Code kurulamadı: {0}", { 0: String(err) }), "error");
      await refreshClaudeStatus(settings);
    } finally {
      setClaudeRetrying(false);
    }
  }, [claudeRetrying, refreshClaudeStatus, showToast]);

  /** Güncelleme var mı diye bakar; butonun yeşil dönmesini yönetir. */
  const checkForUpdate = useCallback(
    async (options?: { settings?: Settings; silent?: boolean }) => {
      const settings = options?.settings ?? stateRef.current?.settings;
      const silent = options?.silent ?? false;
      if (!settings || updateBusy.current) return;
      if (settings.updateMode === "off") {
        if (!silent) showToast(t("Güncelleme kapalı (Ayarlar → Güncelleme)."));
        return;
      }

      updateBusy.current = true;
      setUpdatePhase("checking");
      setUpdatePercent(null);
      try {
        const result = await api.updateCheck(settings);
        if (result.error) {
          setUpdatePhase("idle");
          if (!silent) showToast(result.error, "error");
          return;
        }
        setUpdatePhase(result.available ? "ready" : "idle");
        if (!silent) {
          showToast(
            result.available
              ? t("Yeni sürüm hazır. Kurmak için yeşil indirme okuna bas.")
              : t("Uygulama güncel."),
          );
        }
      } catch (err) {
        setUpdatePhase("idle");
        if (!silent) showToast(t("Güncelleme kontrol edilemedi: {0}", { 0: String(err) }), "error");
      } finally {
        updateBusy.current = false;
      }
    },
    [showToast],
  );

  /** Release modunda imzalı paketi indirir; git modunda çekip derler ve kurar. */
  const installUpdate = useCallback(async () => {
    const settings = stateRef.current?.settings;
    if (!settings || updateBusy.current) return;

    updateBusy.current = true;
    setUpdatePhase("updating");
    setUpdatePercent(0);
    showToast(t("Güncelleniyor… Paket indirilip imza ve SHA-256 ile doğrulanacak."));
    try {
      await api.updateApply(settings);
      setUpdatePhase("idle");
      setUpdatePercent(100);
      showToast(t("Güncelleme kuruldu. Uygulama yeniden başlatılıyor…"));
      window.setTimeout(() => {
        api.restartApp().catch(() => {
          showToast(t("Yeniden başlatılamadı; uygulamayı elle aç."), "error");
        });
      }, 1200);
    } catch (err) {
      setUpdatePhase("ready");
      setUpdatePercent(null);
      showToast(t("Güncelleme başarısız: {0}", { 0: String(err) }), "error");
    } finally {
      updateBusy.current = false;
    }
  }, [showToast]);

  /** Yenilikler sayfası kapatıldığında görülen sürümü damgala ve sayfayı kaldır. */
  const dismissReleaseNotes = useCallback(() => {
    const version = releaseNotes?.version;
    setReleaseNotes(null);
    setState((prev) => {
      if (!prev) return prev;
      const pages = prev.pages.filter((page) => page.kind !== "release");
      const activePage = pages.some((page) => page.id === prev.activePage)
        ? prev.activePage
        : pages[0]?.id ?? prev.activePage;
      return {
        ...prev,
        pages,
        activePage,
        settings: version
          ? { ...prev.settings, updateLastSeenVersion: version }
          : prev.settings,
      };
    });
  }, [releaseNotes]);

  const handleUpdateClick = useCallback(() => {
    if (updatePhase === "ready") {
      void installUpdate();
    } else if (updatePhase === "idle") {
      void checkForUpdate();
    }
  }, [checkForUpdate, installUpdate, updatePhase]);

  const updateSession = useCallback(
    (id: string, patch: Partial<Session> | ((session: Session) => Session)) => {
      setState((prev) => {
        if (!prev) return prev;
        return {
          ...prev,
          sessions: prev.sessions.map((session) => {
            if (session.id !== id) return session;
            return typeof patch === "function" ? patch(session) : { ...session, ...patch };
          }),
        };
      });
    },
    [],
  );

  /** Başarısız bir çalışmayı kullanıcıya bildirir; art arda gelen aynı hatayı tekrarlamaz. */
  const lastFailure = useRef<{ id: string; at: number } | null>(null);
  const notifyFailure = useCallback(
    (id: string, text: string | undefined, fallback: string) => {
      const at = Date.now();
      const last = lastFailure.current;
      if (last && last.id === id && at - last.at < 1500) return;
      lastFailure.current = { id, at };
      const name = stateRef.current?.sessions.find((item) => item.id === id)?.name;
      const reason = shorten((text || "").replace(/\s+/g, " ").trim(), 140) || fallback;
      showToast(`${name ?? "Oturum"} · ${reason}`, "error");
    },
    [showToast],
  );

  const handleEvent = useCallback(
    (event: RunnerEvent) => {
      const id = event.sessionId;
      switch (event.kind) {
        case "started":
          setRunning((prev) => new Set(prev).add(id));
          updateSession(id, (session) => ({
            ...session,
            status: "running",
            started: true,
            lastActivity: now(),
          }));
          break;
        case "assistant":
          companyBuffers.current[id] = event.text || "";
          updateSession(id, (session) => ({
            ...session,
            outputs: session.outputs + 1,
            lastPreview: event.text || session.lastPreview,
            lastRole: "assistant",
            lastActivity: now(),
          }));
          break;
        case "tool":
          // Claude bir araç kullanıyor (ör. Bash komutu): kart önizlemesi
          // terminaldeki gibi o anki komutu göstersin.
          updateSession(id, (session) => ({
            ...session,
            lastPreview: `⚙ ${event.detail || event.name || t("araç")}`,
            lastActivity: now(),
          }));
          break;
        case "permission_request":
          if (event.requestId) {
            const isQuestion = Boolean(event.questions && event.questions.length > 0);
            // Şirket portalı tam otomatiktir: ajanların izinleri sessizce
            // onaylanır; seçenekli sorular yanıtlanamayacağı için açıklamalı
            // reddedilir (ajan alternatif yolla devam eder).
            if (companyAllowRef.current(id, event.requestId, isQuestion)) break;
            const request: PermissionRequest = {
              sessionId: id,
              requestId: event.requestId,
              tool: event.tool || event.name || t("Araç"),
              detail: event.detail || "",
              input: event.input,
              blockedPath: event.blockedPath || undefined,
              suggestions: event.suggestions || [],
              questions: isQuestion ? event.questions : undefined,
            };
            setApprovals((prev) =>
              prev.some((item) => item.requestId === request.requestId) ? prev : [...prev, request],
            );
            // Soru kartta gösterilmez; yalnızca oturumun karar beklediği
            // belirtilir. Soru, sohbet penceresi açılınca orada görünür.
            updateSession(id, (session) => ({
              ...session,
              lastPreview: t("⏳ Onay bekliyor — sohbeti açıp karar ver"),
              lastActivity: now(),
            }));
          }
          break;
        case "retrying":
          // Sağlayıcı geçici olarak dolu; oturum çalışmaya devam ediyor.
          updateSession(id, (session) => ({
            ...session,
            status: "running",
            lastPreview: event.text || session.lastPreview,
            lastActivity: now(),
          }));
          break;
        case "result":
          setApprovals((prev) => prev.filter((item) => item.sessionId !== id));
          updateSession(id, (session) => ({
            ...session,
            status: event.isError ? "error" : "done",
            lastPreview: event.isError ? event.text || "Hata" : event.text || session.lastPreview,
            lastActivity: now(),
          }));
          // Kart başka sayfada olabilir; kullanıcı sessizce başarısız kalmasın.
          if (event.isError) notifyFailure(id, event.text, t("Claude görevi tamamlayamadı"));
          setUsageNonce((value) => value + 1);
          {
            const text = event.text || companyBuffers.current[id] || "";
            const target = stateRef.current?.sessions.find((item) => item.id === id);
            // Portalın toplam token kullanımını biriktir (görev başına maliyeti
            // görebilmek için).
            if (target?.locked && target.agentRole && event.usage) {
              const usage = event.usage;
              setState((prev) =>
                prev
                  ? {
                      ...prev,
                      companies: (prev.companies ?? []).map((item) =>
                        item.page === target.page
                          ? {
                              ...item,
                              tokens: {
                                input: (item.tokens?.input ?? 0) + (usage.input ?? 0),
                                output: (item.tokens?.output ?? 0) + (usage.output ?? 0),
                                cacheCreation:
                                  (item.tokens?.cacheCreation ?? 0) +
                                  (usage.cacheCreation ?? 0),
                                cacheRead: (item.tokens?.cacheRead ?? 0) + (usage.cacheRead ?? 0),
                              },
                            }
                          : item,
                      ),
                    }
                  : prev,
              );
            }
            // Şirket ajanı hata döndürdüyse akış ilerlemesin; nedeni göster.
            if (event.isError && target?.locked && target.agentRole) {
              companyFailRef.current(id, text);
            } else {
              companyAdvanceRef.current(id, text);
            }
          }
          break;
        case "notice":
          // Ölümcül olmayan uyarı (ör. reddedilen izin): Claude alternatif
          // yollarla devam eder, bu yüzden durum "HATA"ya düşürülmez.
          updateSession(id, (session) => ({
            ...session,
            lastPreview: event.text || session.lastPreview,
            lastActivity: now(),
          }));
          break;
        case "error":
          updateSession(id, (session) => ({
            ...session,
            status: "error",
            lastPreview: event.text || "Hata",
            lastActivity: now(),
          }));
          notifyFailure(id, event.text, t("Bir hata oluştu"));
          companyFailRef.current(id, event.text);
          break;
        case "exit":
          activeSessions.current.delete(id);
          setApprovals((prev) => prev.filter((item) => item.sessionId !== id));
          setRunning((prev) => {
            const next = new Set(prev);
            next.delete(id);
            return next;
          });
          updateSession(id, (session) => ({
            ...session,
            status: session.status === "running" ? "done" : session.status,
          }));
          setUsageNonce((value) => value + 1);
          break;
        default:
          break;
      }
    },
    [notifyFailure, updateSession],
  );

  // ---- ilk yükleme ---------------------------------------------------
  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const loaded = await api.loadState();
        if (!alive) return;
        // Kayıtlı dili uygula; boşsa ilk açılışta dil kapısı gösterilir.
        initLanguage(loaded.settings?.language);
        // Eski varsayılan ızgara aralığı (8 px) çok sıktı; 32 px'e taşı.
        if (loaded.settings && loaded.settings.snap === 8) {
          loaded.settings = { ...loaded.settings, snap: 32 };
        }
        // Güncelleme ayarlarını göç ettir.
        // Eski kurulumlarda güvenli sunucu adresi alanı yoktur; boş bırakılır
        // (derleme/çalışma ortamındaki DOT_UPDATE_SERVER kullanılabilir).
        const rawSettings = loaded.settings as Settings & {
          updateMode?: string;
          updateGitToken?: string;
          updateReleaseRepo?: string;
          updateServerUrl?: string;
        };
        const rawMode = String(rawSettings.updateMode ?? "");
        const rawBranch = String(rawSettings.updateGitBranch ?? "").trim();
        const legacyUpdateSettings = typeof rawSettings.updateReleaseRepo !== "string";
        const updateMigrated =
          legacyUpdateSettings ||
          rawMode === "manifest" ||
          rawBranch === "main" ||
          rawBranch === "" ||
          typeof rawSettings.updateGitToken !== "string" ||
          typeof rawSettings.updateServerUrl !== "string";
        if (updateMigrated) {
          loaded.settings = {
            ...loaded.settings,
            updateMode: rawMode === "off" ? "off" : "release",
            updateServerUrl:
              typeof rawSettings.updateServerUrl === "string"
                ? rawSettings.updateServerUrl
                : "",
            updateReleaseRepo:
              typeof rawSettings.updateReleaseRepo === "string"
                ? rawSettings.updateReleaseRepo
                : "serhatturkmen/dot-orkestraci-robot",
            updateGitBranch: rawBranch === "main" || rawBranch === "" ? "master" : rawBranch,
            updateGitToken:
              typeof rawSettings.updateGitToken === "string" ? rawSettings.updateGitToken : "",
          };
        }
        const paged = normalizePages(loaded);
        const pageIds = new Set(paged.pages.map((page) => page.id));
        const hadCompanies = Array.isArray(loaded.companies);
        const hadLegacyCompany = Boolean(paged.company);
        const hadRunningCompany =
          paged.company?.status === "running" ||
          (Array.isArray(paged.companies) &&
            paged.companies.some((run) => run?.status === "running"));
        // Eski tek portal kaydını sayfa bazlı listeye taşı.
        const migratedRuns: CompanyRun[] = Array.isArray(paged.companies)
          ? paged.companies.filter((run) => run && run.id && pageIds.has(run.page))
          : [];
        const legacyCompany = paged.company;
        if (migratedRuns.length === 0 && legacyCompany) {
          const companyPage = paged.pages.find((page) => page.kind === "company");
          if (companyPage) migratedRuns.push({ ...legacyCompany, page: companyPage.id });
        }
        // Uygulama kapanırken yarıda kalan şirket çalışması otomatik sürmez;
        // kullanıcı isterse "Sürdür" ile kaldığı yerden devam ettirir.
        paged.companies = migratedRuns.map((run): CompanyRun =>
          run.status === "running"
            ? {
                ...run,
                status: "paused",
                message: t("Çalışma kesintiye uğradı; Sürdür ile kaldığı yerden devam et."),
              }
            : run,
        );
        // Listeye taşındıktan sonra eski alan kullanılmaz.
        paged.company = null;
        const step = paged.settings.snap > 1 ? paged.settings.snap : GRID_STEP;
        const availableWidth = window.innerWidth || 1480;
        // Kart genişliği 3 sütun sığacak şekilde sınırlanır (yatay kaydırma olmasın).
        const maxCardW = Math.max(
          MIN_W,
          Math.floor((availableWidth - CARD_MARGIN * 2 - CARD_GAP * 2) / 3 / step) * step,
        );
        // Kart yerleşimini sayfa bazında onar: ızgaraya hizala, taşmayı çöz.
        const fixedSessions = paged.pages.flatMap((page) =>
          repairOverflow(
            alignLayout(
              rebaseToTopLeft(
                paged.sessions
                  .filter((session) => session.page === page.id)
                  .map((session) => ({ ...session, w: Math.min(session.w, maxCardW) })),
                CARD_MARGIN,
                step,
              ),
              step,
              CARD_MARGIN,
            ),
            availableWidth,
          ),
        );
        const normalized: Persisted = { ...paged, sessions: fixedSessions };

        // Sürüm değiştiyse yenilikler penceresini hazırla. İlk kurulumda
        // geçmiş notlar gösterilmez; çalışan sürüm sessizce damgalanır.
        let versionStamped = false;
        let releasePageAdded = false;
        try {
          const currentVersion = (await api.appVersion()).trim();
          if (!alive) return;
          if (currentVersion) {
            const seen = (normalized.settings.updateLastSeenVersion || "").trim();
            // Bu alan ilk kez eklenirken mevcut kurulumlarda boş gelir. Daha
            // önce kullanılmış bir kurulumu ilk kurulumdan ayırarak yalnızca
            // çalışan sürümün notunu bir kez göster.
            const existingInstall =
              loaded.sessions.length > 0 ||
              (Array.isArray(loaded.pages) && loaded.pages.length > 0);
            const notes = seen
              ? releasesSince(seen, currentVersion)
              : existingInstall
                ? releaseFor(currentVersion)
                : [];
            if (notes.length > 0) {
              // Yenilikler kalıcı bir sayfa olarak açılır; eski bir yenilikler
              // sayfası kalmışsa temizlenip yenisi eklenir.
              const boardPages = normalized.pages.filter((page) => page.kind !== "release");
              const releasePage: BoardPage = {
                id: newPageId(),
                name: "Yenilikler",
                theme: nextPageTheme(boardPages),
                kind: "release",
                createdAt: now(),
              };
              normalized.pages = [...boardPages, releasePage];
              normalized.activePage = releasePage.id;
              releasePageAdded = true;
              setReleaseNotes({ version: currentVersion, releases: notes });
            } else if (seen !== currentVersion) {
              normalized.settings = {
                ...normalized.settings,
                updateLastSeenVersion: currentVersion,
              };
              versionStamped = true;
            }
          }
        } catch (err) {
          console.warn("sürüm notları", err);
        }

        setState(normalized);
        setBooted(true);
        // Göç (sayfalar) veya yerleşim onarımı yapıldıysa hemen diske yaz.
        const migrated =
          updateMigrated ||
          !Array.isArray(loaded.pages) ||
          loaded.pages.length === 0 ||
          loaded.pages.some((page) => !page.theme) ||
          !hadCompanies ||
          hadLegacyCompany ||
          hadRunningCompany;
        const repaired = fixedSessions.some((session, index) => {
          const before = loaded.sessions[index];
          return (
            !before ||
            before.x !== session.x ||
            before.y !== session.y ||
            before.w !== session.w ||
            before.h !== session.h ||
            before.page !== session.page
          );
        });
        if (migrated || repaired || versionStamped || releasePageAdded) {
          api.saveState(normalized).catch((err) => console.warn("kaydetme", err));
        }

        // Açılışta sessizce GitHub kontrolü (pop-up yok, buton durumu değişir).
        if (normalized.settings.updateMode !== "off" && normalized.settings.updateAutoCheck) {
          void checkForUpdate({ settings: normalized.settings, silent: true });
        }

        if (loaded.sessions.length === 0 && loaded.settings.autoImport) {
          try {
            const found = await api.discoverSessions(loaded.settings);
            if (!alive || found.length === 0) return;
            const page =
              normalized.pages.find((item) => item.kind === "board")?.id ??
              normalized.activePage;
            const placed: Session[] = [];
            found.slice(0, 6).forEach((item, index) => {
              const session = sessionFromDiscovered(
                item,
                index,
                loaded.settings.defaultPermissionMode,
              );
              session.page = page;
              const spot = findFreeSpot(placed, session.w, session.h);
              session.x = spot.x;
              session.y = spot.y;
              placed.push(session);
            });
            setState((prev) => (prev ? { ...prev, sessions: placed } : prev));
          } catch (err) {
            console.warn("içe aktarma", err);
          }
        }
      } catch (err) {
        console.error(err);
        showToast(t("Durum yüklenemedi: {0}", { 0: String(err) }), "error");
        setBooted(true);
      }
    })();
    return () => {
      alive = false;
    };
  }, [checkForUpdate, showToast]);

  // ---- olaylar + çalışan süreçler ------------------------------------
  useEffect(() => {
    // Hem Tauri olayları hem tarayıcı demosu aynı veriyolundan geçer.
    const stopBus = onRunnerEvent(handleEvent);
    if (!IS_TAURI) return stopBus;

    let unlisten: (() => void) | undefined;
    api
      .runningSessions()
      .then((ids) => setRunning(new Set(ids)))
      .catch(() => undefined);

    listen<RunnerEvent>("runner://event", (event) => {
      dispatchRunnerEvent(event.payload);
    })
      .then((fn) => {
        unlisten = fn;
      })
      .catch((err) => {
        console.warn("olay dinleyici", err);
        showToast(t("Olay dinleyicisi kurulamadı: {0}", { 0: String(err) }), "error");
      });

    return () => {
      stopBus();
      unlisten?.();
    };
  }, [handleEvent, showToast]);

  // ---- durum eşitleme -------------------------------------------------
  // Claude oturumu uygulama dışında (terminalde) sürdürülebilir ya da süreç
  // sessizce sonlanmış olabilir. Gerçek etkinliği periyodik okuyup kart
  // durumlarını buna göre düzeltiyoruz; aksi hâlde kart "ÇALIŞIYOR" veya
  // "BEKLEMEDE" yazısında takılı kalıyordu.
  useEffect(() => {
    if (!IS_TAURI || !booted) return;
    let alive = true;
    let busy = false;

    const sync = async () => {
      const current = stateRef.current;
      if (!current || busy) return;
      busy = true;
      try {
        const live = new Set(await api.runningSessions());
        if (!alive) return;
        setRunning((prev) => {
          const same = prev.size === live.size && [...live].every((id) => prev.has(id));
          return same ? prev : live;
        });

        const sessions = current.sessions.filter((item) => !item.terminal);
        if (sessions.length === 0) return;
        const activities = await api.sessionActivity(current.settings, sessions);
        if (!alive) return;
        const byId = new Map(activities.map((item) => [item.id, item]));
        // Uygulamanın kendi başlatmadığı bir süreç oturumu açık tutuyorsa not et.
        const external = new Set(
          activities
            .filter((item) => (item.externalInteractive || item.externalHeadless) && !live.has(item.id))
            .map((item) => item.id),
        );
        externalLiveRef.current = external;
        setExternalLive((prev) =>
          prev.size === external.size && [...external].every((id) => prev.has(id)) ? prev : external,
        );
        const at = Date.now();
        setState((prev) => {
          if (!prev) return prev;
          let changed = false;
          const next = prev.sessions.map((session) => {
            const status = reconcileStatus(
              session,
              live.has(session.id),
              byId.get(session.id),
              at,
            );
            if (!status || status === session.status) return session;
            changed = true;
            return { ...session, status };
          });
          return changed ? { ...prev, sessions: next } : prev;
        });
      } catch (err) {
        console.warn("durum eşitleme", err);
      } finally {
        busy = false;
      }
    };

    void sync();
    const timer = window.setInterval(sync, 5000);
    return () => {
      alive = false;
      window.clearInterval(timer);
    };
  }, [booted]);

  // ---- kalıcılık ------------------------------------------------------
  useEffect(() => {
    if (!state) return;
    if (firstSave.current) {
      firstSave.current = false;
      return;
    }
    if (saveTimer.current) window.clearTimeout(saveTimer.current);
    const flush = () => {
      saveTimer.current = null;
      lastSaveAt.current = Date.now();
      api.saveState(state).catch((err) => {
        console.warn("kaydetme", err);
        showToast(t("Değişiklikler kaydedilemedi: {0}", { 0: String(err) }), "error");
      });
    };
    // Normalde 450 ms debounce; ama sürekli akan çıktı kaydı süresiz
    // geciktirmesin diye en geç 3 saniyede bir diske yaz.
    const stale = Date.now() - lastSaveAt.current > 3000;
    saveTimer.current = window.setTimeout(flush, stale ? 0 : 450);
  }, [showToast, state]);

  // ---- kullanım -------------------------------------------------------
  const usageKey = state
    ? [
        state.settings.usageRefreshS,
        state.settings.usageMode,
        state.settings.usageCommand,
        state.settings.dailyBudgetTokens,
        state.settings.projectsDir,
        // Sağlayıcı (örn. Evren) değişince kullanım kaynağı da değişir.
        JSON.stringify(state.settings.envExtra || {}),
      ].join("|")
    : "";

  useEffect(() => {
    if (!state) return;
    let alive = true;
    const settings = state.settings;
    const refresh = async () => {
      try {
        const snapshot = await api.usageSnapshot(settings);
        if (alive) setUsage(snapshot);
      } catch (err) {
        console.warn("kullanım", err);
      }
    };
    refresh();
    const timer = window.setInterval(refresh, Math.max(5, settings.usageRefreshS) * 1000);
    return () => {
      alive = false;
      window.clearInterval(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [usageKey, usageNonce]);

  // ---- tema -----------------------------------------------------------
  useEffect(() => {
    if (!state) return;
    const apply = () => {
      const theme = state.settings.theme;
      const resolved =
        theme === "system"
          ? window.matchMedia("(prefers-color-scheme: light)").matches
            ? "light"
            : "dark"
          : theme;
      document.documentElement.dataset.theme = resolved;
    };
    apply();
    const media = window.matchMedia("(prefers-color-scheme: light)");
    media.addEventListener("change", apply);
    return () => media.removeEventListener("change", apply);
  }, [state?.settings.theme]);

  // ---- kısayollar -----------------------------------------------------
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const meta = event.ctrlKey || event.metaKey;
      if (meta && event.key.toLowerCase() === "n") {
        event.preventDefault();
        setModal("new");
      }
      if (meta && event.key === ",") {
        event.preventDefault();
        setModal("settings");
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  // ---- yazmaya başlayınca görünür input'a odaklan --------------------
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing) return;
      if (event.ctrlKey || event.metaKey || event.altKey) return;
      // Yalnızca tek karakter üreten tuşlar (harf, rakam, noktalama, boşluk).
      if (event.key.length !== 1) return;
      // Yazı alanı zaten odaklıysa dokunma; karakter oraya gitsin.
      if (isTypingTarget(event.target)) return;
      // Form pencereleri (ayarlar, yeni oturum, izin, silme…) açıkken karışma.
      if (document.querySelector("[data-modal]")) return;
      // Boşluk odaklı bir düğmeyi tetikleyebilir; o davranışı çalma.
      const target = event.target as HTMLElement | null;
      if (event.key === " " && target?.closest("button, a")) return;
      // Varsayılan davranış korunur: odaklanan alana karakter düşer.
      focusActiveTextInput();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  // ---- eylemler -------------------------------------------------------
  const allSessions = state?.sessions ?? [];
  const pages = state?.pages ?? [];
  const settings = state?.settings;
  const activePage = state?.activePage || pages[0]?.id || "";
  const sessions = useMemo(
    () => allSessions.filter((session) => session.page === activePage),
    [allSessions, activePage],
  );

  const pageCounts = useMemo(() => {
    const counts: Record<string, number> = {};
    for (const session of allSessions) {
      counts[session.page] = (counts[session.page] ?? 0) + 1;
    }
    return counts;
  }, [allSessions]);

  // ---- ok tuşlarıyla kartlar arasında gezinme -------------------------
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey) return;
      const target = event.target as HTMLElement | null;
      // Metin alanlarında oklar imleci taşır; gezinmeye karışmayalım.
      if (
        target &&
        (target.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName))
      ) {
        return;
      }
      // Açık bir pencere varken panodaki gezinme devre dışı.
      if (modal || chatId || deleteTarget || releaseNotes) return;

      const direction: ArrowDirection | null =
        event.key === "ArrowLeft"
          ? "left"
          : event.key === "ArrowRight"
            ? "right"
            : event.key === "ArrowUp"
              ? "up"
              : event.key === "ArrowDown"
                ? "down"
                : null;

      if (direction) {
        if (sessions.length === 0) return;
        event.preventDefault();
        setSelectedId((current) => {
          const hasAnchor =
            current != null && sessions.some((session) => session.id === current);
          if (!hasAnchor) {
            const first = firstInReadingOrder(sessions);
            return first ? first.id : null;
          }
          const next = neighborInDirection(sessions, current as string, direction);
          return next ? next.id : current;
        });
        return;
      }

      if (event.key === "Escape") {
        setSelectedId(null);
        return;
      }

      if (
        event.key === "Enter" &&
        selectedId != null &&
        !target?.closest("button, a") &&
        sessions.some((session) => session.id === selectedId)
      ) {
        event.preventDefault();
        const chosen = stateRef.current?.sessions.find((item) => item.id === selectedId);
        if (chosen?.terminal) setTerminalId(selectedId);
        else setChatId(selectedId);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [chatId, deleteTarget, modal, releaseNotes, selectedId, sessions]);

  // Seçili kart sayfada yoksa (silindi, sayfa değişti) seçimi bırak.
  useEffect(() => {
    if (selectedId && !sessions.some((session) => session.id === selectedId)) {
      setSelectedId(null);
    }
  }, [selectedId, sessions]);

  // Seçim okla taşındığında kartı görünür alana getir.
  useEffect(() => {
    if (!selectedId) return;
    const el = document.querySelector<HTMLElement>(
      `[data-session-id="${CSS.escape(selectedId)}"]`,
    );
    el?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [selectedId]);

  const setActivePage = (id: string) => {
    setState((prev) => (prev ? { ...prev, activePage: id } : prev));
    mainRef.current?.scrollTo({ top: 0, left: 0 });
  };

  const addPage = () => {
    const page: BoardPage = {
      id: newPageId(),
      name: nextPageName(pages.map((item) => item.name)),
      theme: nextPageTheme(pages),
      kind: "board",
      createdAt: now(),
    };
    setState((prev) => (prev ? { ...prev, pages: [...prev.pages, page], activePage: page.id } : prev));
    mainRef.current?.scrollTo({ top: 0, left: 0 });
    showToast(`${page.name} eklendi`);
  };

  const renamePage = (id: string, name: string) => {
    const value = name.trim();
    if (!value) return;
    setState((prev) =>
      prev
        ? { ...prev, pages: prev.pages.map((page) => (page.id === id ? { ...page, name: value } : page)) }
        : prev,
    );
  };

  const setPageTheme = (id: string, theme: PageTheme) => {
    setState((prev) =>
      prev
        ? {
            ...prev,
            pages: prev.pages.map((page) => (page.id === id ? { ...page, theme } : page)),
          }
        : prev,
    );
  };

  /** Kartı başka bir sayfaya taşır (sağ tık menüsünden). */
  const moveSessionToPage = (session: Session, pageId: string) => {
    if (pageId === session.page) return;
    const target = stateRef.current?.pages.find((page) => page.id === pageId);
    setState((prev) => {
      if (!prev) return prev;
      const siblings = prev.sessions.filter(
        (item) => item.page === pageId && item.id !== session.id,
      );
      const spot = findFreeSpot(siblings, session.w, session.h);
      return {
        ...prev,
        sessions: prev.sessions.map((item) =>
          item.id === session.id ? { ...item, page: pageId, x: spot.x, y: spot.y } : item,
        ),
      };
    });
    showToast(target ? `${session.name} → ${target.name}` : t("Kart taşındı"));
  };

  const deletePage = (id: string) => {
    if (!state) return;
    const target = pages.find((page) => page.id === id);
    if (target?.kind === "company") {
      showToast(t("Şirket portalı sayfası silinemez"));
      return;
    }
    if (pages.length <= 1) {
      showToast(t("En az bir sayfa kalmalı"));
      return;
    }
    const count = pageCounts[id] ?? 0;
    if (count > 0) {
      showToast(t("Bu sayfada {0} kart var; önce kartları kaldır", { 0: count }));
      return;
    }
    const index = pages.findIndex((page) => page.id === id);
    const next = pages[index + 1] || pages[index - 1];
    setState((prev) =>
      prev
        ? {
            ...prev,
            pages: prev.pages.filter((page) => page.id !== id),
            activePage: prev.activePage === id && next ? next.id : prev.activePage,
          }
        : prev,
    );
    showToast(t("Sayfa silindi"));
  };

  /** Aktif sayfadaki kartları nizami ızgara düzenine dizer. */
  const tidyPage = () => {
    const current = stateRef.current;
    if (!current) return;
    const page = current.activePage || current.pages[0]?.id || "";
    const step = current.settings.snap > 1 ? current.settings.snap : GRID_STEP;
    const onPage = current.sessions.filter((session) => session.page === page);
    if (onPage.length === 0) return;
    const width = mainRef.current?.clientWidth || window.innerWidth || 1480;
    const tidied = tidyLayout(onPage, width, step, CANVAS_PAD, CARD_GAP);
    const byId = new Map<string, Session>(tidied.map((session) => [session.id, session]));
    setState((prev) =>
      prev
        ? {
            ...prev,
            sessions: prev.sessions.map((session) => byId.get(session.id) ?? session),
          }
        : prev,
    );
    showToast(t("Kartlar hizalandı"));
  };

  const addSession = useCallback((session: Session) => {
    setState((prev) => (prev ? { ...prev, sessions: [...prev.sessions, session] } : prev));
  }, []);

  /** Seçilen/kullanılan çalışma klasörünü varsayılan yapar; yeni oturumlar onunla açılır. */
  const rememberCwd = useCallback((cwd: string) => {
    const next = cwd.trim();
    if (!next) return;
    setState((prev) =>
      prev && prev.settings.defaultCwd !== next
        ? { ...prev, settings: { ...prev.settings, defaultCwd: next } }
        : prev,
    );
  }, []);

  /**
   * Yeni oturum açılacak klasör için Claude Code güven onayı ister.
   *
   * Klasör `~/.claude.json` içinde güvenilir işaretliyse hemen `true` döner;
   * değilse terminaldeki "hızlı güvenlik kontrolü"nün uygulama içi hâli
   * gösterilir ve kullanıcı onaylarsa `true` döner. Reddedilirse oturum
   * açılmaz. Durum okunamıyorsa akış bloklanmaz; spawn sırasındaki yedek
   * onboarding yazımı devreye girer.
   */
  const ensureTrusted = useCallback((cwd: string): Promise<boolean> => {
    const check = async () => {
      try {
        if (await api.folderTrusted(cwd)) return true;
      } catch (err) {
        console.warn("klasör güven durumu okunamadı", err);
        return true;
      }
      return new Promise<boolean>((resolve) => setTrustPrompt({ cwd, resolve }));
    };
    return check();
  }, []);

  /**
   * Yeni sohbetin çalışacağı klasörü belirler.
   *
   * Önce klasör güven onayı alınır; ardından depoda commit'lenmemiş değişiklik
   * varsa sohbetin ayrı bir worktree'de açılması önerilir. Kullanıcı
   * vazgeçerse `null` döner ve sohbet açılmaz. Git durumu okunamıyorsa akış
   * bloklanmaz.
   */
  const resolveWorkdir = useCallback(
    async (cwd: string, name: string): Promise<string | null> => {
      if (openingSession.current) return null;
      openingSession.current = true;
      try {
        if (!(await ensureTrusted(cwd))) return null;
        const dir = cwd || stateRef.current?.settings.defaultCwd || "";
        if (!dir) return dir;
        let status: GitStatus;
        try {
          status = await api.gitStatus(dir);
        } catch (err) {
          console.warn("git durumu okunamadı", err);
          return dir;
        }
        if (!status.repo || status.changed === 0) return dir;
        return await new Promise<string | null>((resolve) =>
          setWorktreePrompt({ cwd: dir, name, status, resolve }),
        );
      } finally {
        openingSession.current = false;
      }
    },
    [ensureTrusted],
  );

  const createSession = (data: NewSessionData) => {
    if (!state) return;
    void (async () => {
      const workdir = await resolveWorkdir(data.cwd, data.name);
      if (workdir === null) return;
      // Varsayılan klasör worktree değil, kullanıcının seçtiği klasör kalır.
      rememberCwd(data.cwd);
      // Portal sayfasında Claude oturumu açılamaz; yeni kart pano sayfasına gider.
      const { pageId, pages: nextPages } = resolveBoardPage(state);
      const onPage = state.sessions.filter((session) => session.page === pageId);
      const spot = findFreeSpot(onPage, CARD_W, CARD_H);
      const session: Session = {
        id: uid(),
        name: data.name,
        cwd: workdir,
        model: data.model,
        permissionMode: data.permissionMode,
        accent: data.accent,
        page: pageId,
        x: spot.x,
        y: spot.y,
        w: CARD_W,
        h: CARD_H,
        createdAt: now(),
        lastActivity: now(),
        status: "idle",
        started: false,
        unread: 0,
        lastPreview: "",
        lastRole: "",
        outputs: 0,
        pinned: false,
        agentRole: "",
        locked: false,
        terminal: false,
        terminalLog: [],
      };
      setState((prev) =>
        prev
          ? {
              ...prev,
              pages: nextPages,
              sessions: [...prev.sessions, session],
              activePage: pageId,
            }
          : prev,
      );
      setModal(null);
      setChatId(session.id);
      if (data.firstMessage.trim()) {
        setPendingFirst((prev) => ({ ...prev, [session.id]: data.firstMessage }));
      }
    })();
  };

  const sendMessage = useCallback(
    async (session: Session, text: string) => {
      const current = stateRef.current;
      if (!current) return;
      // Claude çalışırken yeni süreç başlatılmaz; mesaj sıraya alınır ve
      // mevcut tur bitince otomatik gönderilir.
      // `running` state'i bir sonraki render'a kadar bayat olabilir; şirket
      // akışı 500 ms sonra aynı ajana yeniden gönderdiğinde bunu yanlışlıkla
      // "hâlâ çalışıyor" sanmamak için güncel ref kullanılır.
      if (runningRef.current.has(session.id) || activeSessions.current.has(session.id)) {
        const queue = queuedMessages.current.get(session.id) ?? [];
        queue.push(text);
        queuedMessages.current.set(session.id, queue);
        updateSession(session.id, (item) => ({
          ...item,
          lastPreview: text,
          lastRole: "user",
          lastActivity: now(),
        }));
        return;
      }
      // Oturum başka bir süreçte açıksa mesaj ayrı bir süreçle gönderilir; açık
      // olan süreç bunu görmez. Engellemeden uyar.
      if (externalLiveRef.current.has(session.id)) {
        showToast(
          t("Bu oturum başka bir süreçte açık. Mesajın ayrı bir süreçle gönderilir; açık oturum bunu görmeyebilir."),
        );
      }
      activeSessions.current.add(session.id);
      setRunning((prev) => new Set(prev).add(session.id));
      updateSession(session.id, (item) => ({
        ...item,
        status: "running",
        started: true,
        lastPreview: text,
        lastRole: "user",
        lastActivity: now(),
      }));
      try {
        await api.sendMessage(session, text, current.settings);
      } catch (err) {
        activeSessions.current.delete(session.id);
        setRunning((prev) => {
          const next = new Set(prev);
          next.delete(session.id);
          return next;
        });
        updateSession(session.id, (item) => ({
          ...item,
          status: "error",
          lastPreview: String(err),
        }));
        if (session.locked && session.agentRole) companyFailRef.current(session.id, String(err));
        showToast(t("Gönderilemedi: {0}", { 0: String(err) }), "error");
      }
    },
    [running, showToast, updateSession],
  );

  // Bir oturumun süreci bitince sırada bekleyen mesajı gönder.
  useEffect(() => {
    for (const [id, queue] of queuedMessages.current) {
      if (running.has(id) || queue.length === 0) continue;
      const session = stateRef.current?.sessions.find((item) => item.id === id);
      if (!session) {
        queuedMessages.current.delete(id);
        continue;
      }
      const text = queue.shift();
      if (queue.length === 0) queuedMessages.current.delete(id);
      if (text) void sendMessage(session, text);
    }
  }, [running, sendMessage]);

  /** Bir şirket aşamasını ilgili ajan kartında başlatır. */
  const runCompanyStage = useCallback(
    async (run: CompanyRun, agents?: Session[]) => {
      const current = stateRef.current;
      if (!current) return;
      // Portal silinmiş ya da yeniden oluşturulmuşsa eski çalışma devam etmesin.
      const live = (current.companies ?? []).find((item) => item.page === run.page);
      if (!live || live.id !== run.id || live.status !== "running") return;
      const role = STAGE_ROLE[run.stage];
      if (!role) return;
      const pool = agents ?? current.sessions;
      // Aynı roldeki ajan başka portallarda da olabilir; sayfaya göre seç.
      const session = pool.find(
        (item) => item.agentRole === role && item.locked && item.page === run.page,
      );
      if (!session) {
        showToast(t("Şirket portalı: {0} kartı bulunamadı", { 0: role }), "error");
        return;
      }
      companyBuffers.current[session.id] = "";
      await sendMessage(session, buildCompanyPrompt(role, run));
    },
    [sendMessage, showToast],
  );

  /** Aynı aşamanın iki kez ilerlemesini engelleyen anahtarlar (portal başına). */
  const companyAdvanced = useRef<Set<string>>(new Set());

  /** Çalışma sürerken yazılan yeni istekler; akış bitince döngüye verilir. */
  const pendingCompanyRequests = useRef<Record<string, string[]>>({});

  /**
   * Portala yazılan yeni isteği mevcut projenin üzerine yeni bir döngü
   * olarak başlatır. Ajanlar yeniden CEO brifinginden başlar; önceki docs/
   * ve kod korunur, IDEA.md yeni istekle güncellenir.
   */
  const startCompanyCycle = useCallback(
    async (run: CompanyRun, request: string) => {
      const text = request.trim();
      if (!text || companyPreparing) return;
      setCompanyPreparing(true);
      try {
        const idea = appendCompanyRequest(run.idea, text);
        // IDEA.md güncellenir; böylece CEO brifingi yeni isteği de kapsar.
        try {
          await api.prepareCompanyWorkspace(run.cwd, idea);
        } catch (err) {
          console.warn("IDEA.md güncellenemedi", err);
        }
        // Bu portalın önceki turu hâlâ çalışıyorsa durdur; yeni istek öncelikli.
        (stateRef.current?.sessions ?? []).forEach((session) => {
          if (
            session.page === run.page &&
            session.locked &&
            session.agentRole &&
            running.has(session.id)
          ) {
            api.stopSession(session.id).catch(() => undefined);
          }
        });
        const resetRun: CompanyRun = {
          ...createCompanyRun(idea, run.cwd, run.page),
          tokens: run.tokens,
        };
        setState((prev) =>
          prev
            ? {
                ...prev,
                activePage: run.page,
                companies: (prev.companies ?? []).map((item) =>
                  item.page === run.page ? resetRun : item,
                ),
              }
            : prev,
        );
        // Eski çalışmanın aşama anahtarları yeni döngüyü engellemesin.
        for (const key of companyAdvanced.current) {
          if (key.startsWith(`${run.id}:`)) companyAdvanced.current.delete(key);
        }
        showToast(t("Şirket portalı: istek ekibe iletildi, döngü başladı"));
        window.setTimeout(() => void runCompanyStage(resetRun), 350);
      } finally {
        setCompanyPreparing(false);
      }
    },
    [companyPreparing, runCompanyStage, running, showToast],
  );

  /** Bir ajan bitince şirket akışını bir sonraki aşamaya taşır. */
  const advanceCompany = useCallback(
    async (sessionId: string, text: string) => {
      const current = stateRef.current;
      if (!current) return;
      const session = current.sessions.find((item) => item.id === sessionId);
      // Her portalın kendi çalışması vardır; ajanın sayfasına göre bul.
      const run = (current.companies ?? []).find((item) => item.page === session?.page);
      if (!run || run.status !== "running") return;
      const role = (session?.agentRole || "") as AgentRole;
      if (!role) return;
      // Gecikmiş olaylar (durdurulan/eski oturumlar) akışı bozmasın.
      if (STAGE_ROLE[run.stage] !== role) return;
      const key = `${run.id}:${run.stage}:${run.taskIndex}:${run.iteration}`;
      if (companyAdvanced.current.has(key)) return;
      companyAdvanced.current.add(key);

      // PO planı bitti: görev listesini dosyadan oku, tek tek uygulanacak
      // görev bloklarına böl. Böylece yazılım ekibi hepsini birden almaz.
      let tasks: string[] | undefined;
      if (role === "po" && run.stage === "po") {
        try {
          const markdown = await api.companyReadFile(run.cwd, "docs/02-tasks.md");
          tasks = parseTasks(markdown);
        } catch (err) {
          console.warn("görev listesi okunamadı", err);
        }
        if (tasks && tasks.length > 0) {
          showToast(t("Şirket portalı: {0} görev planlandı", { 0: tasks.length }));
        }
      }

      const next = nextCompanyState(run, role, parseVerdict(text), text, { tasks });

      // Görev sınırında ajanların sohbet geçmişini sıfırla. Devir notu
      // yazılmamışsa (ör. güncelleme öncesi başlamış çalışmalar) o ajana
      // dokunma; böylece mevcut portallar etkilenmeden çalışmaya devam eder.
      const boundary =
        next.taskIndex !== run.taskIndex || next.stage === "final" || next.stage === "done";
      const resetEnabled =
        run.contextReset !== false && current.settings.companyContextReset !== false;
      let resetIds = new Set<string>();
      if (boundary && resetEnabled) {
        const candidates = current.sessions.filter(
          (item) =>
            item.page === run.page &&
            item.locked &&
            COMPANY_HANDOFF_ROLES.includes(item.agentRole as AgentRole),
        );
        const confirmed = await Promise.all(
          candidates.map(async (item) => {
            try {
              const note = await api.companyReadFile(
                run.cwd,
                companyHandoffPath(item.agentRole as AgentRole),
              );
              return note.trim().length > 0 ? item.id : "";
            } catch {
              return "";
            }
          }),
        );
        resetIds = new Set(confirmed.filter(Boolean));
      }

      setState((prev) =>
        prev
          ? {
              ...prev,
              companies: (prev.companies ?? []).map((item) =>
                item.page === next.page ? next : item,
              ),
              sessions:
                resetIds.size > 0
                  ? prev.sessions.map((item) =>
                      resetIds.has(item.id) ? resetCompanySession(item) : item,
                    )
                  : prev.sessions,
            }
          : prev,
      );
      // Sohbet penceresi sıfırlanan ajana bakıyorsa kapat.
      if (chatId && resetIds.has(chatId)) setChatId(null);

      if (next.status === "running") {
        window.setTimeout(() => void runCompanyStage(next), 500);
      } else if (next.status === "done") {
        // Çalışma sırasında yazılmış istekler varsa döngü yeniden başlar.
        const queued = pendingCompanyRequests.current[next.page] ?? [];
        if (queued.length > 0) {
          delete pendingCompanyRequests.current[next.page];
          void startCompanyCycle(next, queued.join("\n\n"));
        } else {
          showToast(t("Şirket portalı: proje deploya hazır ✓"));
        }
      } else if (next.status === "error") {
        showToast(t("Şirket portalı: {0}", { 0: next.message }), "error");
      }
    },
    [chatId, runCompanyStage, showToast, startCompanyCycle],
  );

  /**
   * Şirket ajanlarının izin isteklerini kullanıcıya sormadan onaylar.
   * Seçenekli sorular (AskUserQuestion) otomatik yanıtlanamaz: açıklamalı
   * reddedilir, ajan alternatif yolla devam eder.
   */
  const allowCompany = useCallback((sessionId: string, requestId: string, isQuestion = false) => {
    const session = stateRef.current?.sessions.find((item) => item.id === sessionId);
    if (!session?.locked || !session.agentRole) return false;
    api
      .respondPermission(
        sessionId,
        requestId,
        isQuestion ? "deny" : "always",
        isQuestion ? t("Şirket portalı otomatik çalışıyor; kullanıcıya soru sorulamaz.") : undefined,
      )
      .catch(() => undefined);
    return true;
  }, []);

  /** Bir şirket ajanı hata verirse akışı kilitli bırakmaz. */
  const failCompanyAgent = useCallback(
    (sessionId: string, text?: string) => {
      const current = stateRef.current;
      if (!current) return;
      const session = current.sessions.find((item) => item.id === sessionId);
      const run = (current.companies ?? []).find((item) => item.page === session?.page);
      if (!run || run.status !== "running") return;
      const role = (session?.agentRole || "") as AgentRole;
      if (!role || STAGE_ROLE[run.stage] !== role) return;
      const raw = (text || "").replace(/\s+/g, " ").trim();
      const reason = /login|not logged|giriş/i.test(raw)
        ? t("Claude Code girişi yok. Terminalde `claude` çalıştırıp /login yap.")
        : shorten(raw, 160) || "ajan hata verdi";
      setState((prev) =>
        prev?.companies
          ? {
              ...prev,
              companies: prev.companies.map((item) =>
                item.page === run.page
                  ? {
                      ...item,
                      // Aşama korunur: "Sürdür" aynı ajanın kaldığı yeri
                      // yeniden çalıştırır ve döngü buradan devam eder.
                      status: "error",
                      message: t("{0} hata verdi: {1}", {
                        0: t(ROLE_META[role].short),
                        1: reason,
                      }),
                      updatedAt: now(),
                    }
                  : item,
              ),
            }
          : prev,
      );
      showToast(t("Şirket portalı: {0} hata verdi", { 0: t(ROLE_META[role].short) }), "error");
    },
    [showToast],
  );

  companyAdvanceRef.current = advanceCompany;
  companyAllowRef.current = allowCompany;
  companyFailRef.current = failCompanyAgent;

  /**
   * Sohbet penceresinden gelen mesajı yönlendirir.
   *
   * Şirket portalının CEO kartına yazılan istek/geri bildirim normal bir
   * Claude oturumuna gitmez; beş ekipli döngüye verilir. Böylece CEO işi tek
   * başına yapmak yerine Ürün Sahibi'ne, yazılım ekibine, incelemeye ve teste
   * devreder.
   */
  const sendChatMessage = useCallback(
    (session: Session, text: string): boolean => {
      const value = text.trim();
      const current = stateRef.current;
      const run = current
        ? (current.companies ?? []).find((item) => item.page === session.page)
        : undefined;
      const isCompanyCeo = session.locked && session.agentRole === "ceo";
      // Slash komutları (/model gibi) oturuma özgüdür; döngüye girmez.
      if (!isCompanyCeo || !run || !value || value.startsWith("/")) {
        void sendMessage(session, text);
        return true;
      }
      if (run.status === "running") {
        // Akışı yarıda kesme; isteği sıraya al ve bitince döngüye ver.
        const queue = pendingCompanyRequests.current[run.page] ?? [];
        queue.push(value);
        pendingCompanyRequests.current[run.page] = queue;
        showToast(t("Portal çalışıyor: istek sıraya alındı"));
        return false;
      }
      if (companyPreparing) {
        showToast(t("Portal hazırlanıyor; isteği biraz sonra tekrar yaz"), "error");
        return false;
      }
      void startCompanyCycle(run, value);
      return true;
    },
    [companyPreparing, sendMessage, showToast, startCompanyCycle],
  );

  /** Şirket portalını başlatır: sayfayı, 5 ajanı ve otomatik akışı kurar. */
  const startCompany = useCallback(
    async (idea: string, model: string, cwdBase: string, recreate = false) => {
      const before = stateRef.current;
      if (!before || companyPreparing || !idea.trim()) return;

      setCompanyPreparing(true);
      try {
        const dir = await api.prepareCompanyWorkspace(cwdBase, idea);
        const current = stateRef.current ?? before;
        const runs = current.companies ?? [];
        // Aynı proje klasörü için portal zaten açıksa onu kullan; böylece her
        // projenin kendi portalı ve kendi ajanları olur.
        const existingRun = runs.find((run) => run.cwd === dir);
        const existingPage = existingRun
          ? current.pages.find((page) => page.id === existingRun.page && page.kind === "company")
          : undefined;
        const page: BoardPage =
          existingPage && !recreate
            ? existingPage
            : {
                ...(existingPage ?? {
                  id: newPageId(),
                  theme: nextPageTheme(current.pages),
                  kind: "company" as const,
                  createdAt: now(),
                }),
                // Yeniden oluştururken portal adı yeni fikre göre güncellenir.
                name: portalPageName(idea),
              };

        // Yalnızca bu portalın ajanlarını durdur; diğer portallar çalışmaya
        // devam edebilsin.
        current.sessions.forEach((session) => {
          if (
            session.page === page.id &&
            session.locked &&
            session.agentRole &&
            running.has(session.id)
          ) {
            api.stopSession(session.id).catch(() => undefined);
          }
        });

        const run = createCompanyRun(idea, dir, page.id);
        const agentModel = model || current.settings.defaultModel || "";
        const agents = COMPANY_ROLE_ORDER.map((role) =>
          companyAgentSession(role, page.id, dir, agentModel),
        );

        setState((prev) => {
          if (!prev) return prev;
          const nextPages = prev.pages.some((item) => item.id === page.id)
            ? recreate
              ? prev.pages.map((item) => (item.id === page.id ? page : item))
              : prev.pages
            : [...prev.pages, page];
          // Bu portalın eski ajan kartları yenilenir; terminal kartları ve
          // diğer portalların ajanları korunur.
          const kept = prev.sessions.filter(
            (item) => !(item.page === page.id && item.locked && item.agentRole),
          );
          const nextRuns = [...(prev.companies ?? []).filter((item) => item.page !== page.id), run];
          return {
            ...prev,
            pages: nextPages,
            sessions: [...kept, ...agents],
            activePage: page.id,
            companies: nextRuns,
            company: null,
          };
        });
        setTerminalId(null);
        showToast(t("Şirket portalı başladı · ekip otomatik çalışıyor"));
        window.setTimeout(() => void runCompanyStage(run, agents), 450);
      } catch (err) {
        showToast(t("Şirket portalı başlatılamadı: {0}", { 0: String(err) }), "error");
      } finally {
        setCompanyPreparing(false);
      }
    },
    [companyPreparing, runCompanyStage, running, showToast],
  );

  /**
   * Duraklatılmış ya da hata almış şirket çalışmasını kaldığı aşamadan
   * sürdürür. Hata durumunda aşama korunduğu için aynı ajan yeniden çalışır.
   */
  const resumeCompany = useCallback(() => {
    const current = stateRef.current;
    const run = (current?.companies ?? []).find((item) => item.page === current?.activePage);
    if (!run || run.stage === "done" || run.stage === "error") return;
    const role = STAGE_ROLE[run.stage];
    if (!role) return;
    const next: CompanyRun = {
      ...run,
      status: "running",
      message: t("{0} kaldığı yerden devam ediyor…", { 0: t(ROLE_META[role].short) }),
      updatedAt: now(),
    };
    setState((prev) =>
      prev
        ? {
            ...prev,
            companies: (prev.companies ?? []).map((item) =>
              item.page === next.page ? next : item,
            ),
          }
        : prev,
    );
    // Yalnızca bu portalın aşama anahtarlarını sıfırla; diğer portallar
    // kendi akışlarını yinelenmeden sürdürsün.
    for (const key of companyAdvanced.current) {
      if (key.startsWith(`${run.id}:`)) companyAdvanced.current.delete(key);
    }
    window.setTimeout(() => void runCompanyStage(next), 400);
  }, [runCompanyStage]);

  /** Otomatik şirket çalışmasını durdurur. */
  const stopCompany = useCallback(() => {
    const current = stateRef.current;
    const run = (current?.companies ?? []).find((item) => item.page === current?.activePage);
    if (!current || !run) return;
    current.sessions.forEach((session) => {
      if (
        session.page === run.page &&
        session.locked &&
        session.agentRole &&
        running.has(session.id)
      ) {
        api.stopSession(session.id).catch(() => undefined);
      }
    });
    setState((prev) =>
      prev?.companies
        ? {
            ...prev,
            companies: prev.companies.map((item) =>
              item.page === run.page
                ? {
                    ...item,
                    status: "paused",
                    message: t("Otomatik çalışma durduruldu."),
                    updatedAt: now(),
                  }
                : item,
            ),
          }
        : prev,
    );
    showToast(t("Şirket portalı duraklatıldı"));
  }, [running, showToast]);

  /**
   * Şirket portalını yeni bir fikirle baştan oluşturur. Aynı portal sayfası ve
   * çalışma klasörü korunur; ekip ve akış sıfırdan başlar.
   */
  const recreateCompany = useCallback(
    (message: string) => {
      const current = stateRef.current;
      if (!current || companyPreparing) return;
      const run = (current.companies ?? []).find((item) => item.page === current.activePage);
      if (!run) {
        showToast(t("Şirket portalı bulunamadı"), "error");
        return;
      }
      const agent = current.sessions.find(
        (item) => item.page === run.page && item.locked && item.agentRole,
      );
      const model = agent?.model || current.settings.defaultModel || "";
      for (const key of companyAdvanced.current) {
        if (key.startsWith(`${run.id}:`)) companyAdvanced.current.delete(key);
      }
      void startCompany(message, model, run.cwd, true);
    },
    [companyPreparing, showToast, startCompany],
  );

  /**
   * Şirket portalını panodan kaldırır: ekip kartlarını durdurup siler, sayfayı
   * ve çalışma kaydını kaldırır. Çalışma klasöründeki dosyalar korunur.
   */
  const deleteCompany = useCallback(() => {
    const current = stateRef.current;
    if (!current) return;
    const run = (current.companies ?? []).find((item) => item.page === current.activePage);
    const pageId = run?.page ?? current.activePage;
    const page = current.pages.find((item) => item.id === pageId && item.kind === "company");
    if (!page) return;

    const removed = current.sessions.filter((item) => item.page === pageId);
    removed.forEach((session) => {
      if (running.has(session.id)) api.stopSession(session.id).catch(() => undefined);
      if (session.terminal) api.terminalKill(session.id).catch(() => undefined);
    });
    const removedIds = new Set(removed.map((session) => session.id));
    if (chatId && removedIds.has(chatId)) setChatId(null);
    if (terminalId && removedIds.has(terminalId)) setTerminalId(null);
    if (removedIds.size > 0) {
      setRunning((prev) => {
        const next = new Set(prev);
        removedIds.forEach((id) => next.delete(id));
        return next;
      });
    }
    if (run) {
      for (const key of companyAdvanced.current) {
        if (key.startsWith(`${run.id}:`)) companyAdvanced.current.delete(key);
      }
    }

    setState((prev) => {
      if (!prev) return prev;
      const pages = prev.pages.filter((item) => item.id !== pageId);
      const fallback = pages.find((item) => item.kind !== "company") ?? pages[0];
      const nextPages =
        pages.length > 0
          ? pages
          : [
              {
                id: newPageId(),
                name: nextPageName(prev.pages.map((item) => item.name)),
                theme: nextPageTheme(prev.pages),
                kind: "board" as const,
                createdAt: now(),
              },
            ];
      return {
        ...prev,
        pages: nextPages,
        sessions: prev.sessions.filter((item) => item.page !== pageId),
        companies: (prev.companies ?? []).filter((item) => item.page !== pageId),
        company: null,
        activePage: fallback ? fallback.id : nextPages[0].id,
      };
    });
    showToast(t("Şirket portalı silindi · çalışma klasörü korundu"));
  }, [chatId, running, showToast, terminalId]);

  /** Terminal kartı açar (komut verilmişse hemen çalıştırır). */
  const createTerminalCard = useCallback(
    (command: string, model: string, cwd: string) => {
      const current = stateRef.current;
      if (!current) return;
      const { pageId, pages: nextPages } = resolveBoardPage(current);
      const onPage = current.sessions.filter((item) => item.page === pageId);
      const spot = findFreeSpot(onPage, CARD_W, CARD_H);
      const label = shorten(command.replace(/\s+/g, " ").trim(), 46) || t("Terminal");
      const session: Session = {
        id: uid(),
        name: label,
        cwd: cwd || current.settings.defaultCwd || "",
        model,
        permissionMode: current.settings.defaultPermissionMode || "acceptEdits",
        accent: "emerald",
        page: pageId,
        x: spot.x,
        y: spot.y,
        w: CARD_W,
        h: CARD_H,
        createdAt: now(),
        lastActivity: now(),
        status: "idle",
        started: false,
        unread: 0,
        lastPreview: command,
        lastRole: "user",
        outputs: 0,
        pinned: false,
        agentRole: "",
        locked: false,
        terminal: true,
        terminalLog: [],
      };
      setState((prev) =>
        prev
          ? {
              ...prev,
              pages: nextPages,
              sessions: [...prev.sessions, session],
              activePage: pageId,
            }
          : prev,
      );
      setTerminalId(session.id);
      showToast(t("Terminal kartı açıldı"));
    },
    [showToast],
  );

  /** Terminal penceresinden gelen çıktıyı karta işler. */
  const appendTerminal = useCallback(
    (id: string, lines: string[]) => {
      if (lines.length === 0) return;
      // Önizlemede boş satır görünmesin; son dolu satır kullanılır.
      const preview = [...lines].reverse().find((line) => line.trim() !== "");
      updateSession(id, (session) => ({
        ...session,
        terminalLog: [...(session.terminalLog || []), ...lines],
        lastPreview: preview ?? session.lastPreview,
        lastRole: "assistant",
        lastActivity: now(),
        outputs: session.outputs + 1,
        status: "done",
      }));
    },
    [updateSession],
  );

  /** Ana sayfadaki alt kutudan seçilen moda göre yeni kart/çalışma başlatır. */
  const quickStart = useCallback(
    async (
      text: string,
      model: string,
      cwd: string,
      mode: ComposerMode,
    ): Promise<boolean> => {
      const current = stateRef.current;
      if (!current) return false;
      rememberCwd(cwd);
      if (mode === "company") {
        void startCompany(text, model, cwd);
        return true;
      }
      if (mode === "terminal") {
        createTerminalCard(text, model, cwd);
        return true;
      }

      // Vazgeçilirse kart oluşmaz ve mesaj gönderilmez.
      const name = shorten(text.replace(/\s+/g, " ").trim(), 46) || t("Yeni oturum");
      const workdir = await resolveWorkdir(cwd, name);
      const active = stateRef.current;
      if (workdir === null || !active) return false;
      const { pageId, pages: nextPages } = resolveBoardPage(active);
      const onPage = active.sessions.filter((session) => session.page === pageId);
      const spot = findFreeSpot(onPage, CARD_W, CARD_H);
      const accents = ["violet", "cyan", "emerald", "amber", "rose"] as const;
      const session: Session = {
        id: uid(),
        name,
        cwd: workdir,
        model,
        permissionMode: active.settings.defaultPermissionMode,
        accent: accents[onPage.length % accents.length],
        page: pageId,
        x: spot.x,
        y: spot.y,
        w: CARD_W,
        h: CARD_H,
        createdAt: now(),
        lastActivity: now(),
        status: "idle",
        started: false,
        unread: 0,
        lastPreview: "",
        lastRole: "",
        outputs: 0,
        pinned: false,
        agentRole: "",
        locked: false,
        terminal: false,
        terminalLog: [],
      };
      setState((prev) =>
        prev
          ? { ...prev, pages: nextPages, sessions: [...prev.sessions, session], activePage: pageId }
          : prev,
      );
      void sendMessage(session, text);
      return true;
    },
    [createTerminalCard, rememberCwd, resolveWorkdir, sendMessage, startCompany],
  );

  /** Onay ekranındaki kararı çalışan Claude sürecine iletir. */
  const decidePermission = useCallback(
    async (request: PermissionRequest, decision: PermissionDecision, message?: string) => {
      setApprovals((prev) => prev.filter((item) => item.requestId !== request.requestId));
      try {
        await api.respondPermission(request.sessionId, request.requestId, decision, message);
      } catch (err) {
        showToast(`Onay iletilemedi: ${String(err)}`, "error");
      }
    },
    [showToast],
  );

  /** Seçenekli sorunun (AskUserQuestion) yanıtını Claude sürecine iletir. */
  const answerQuestion = useCallback(
    async (request: PermissionRequest, answers: Record<string, string | string[]>) => {
      setApprovals((prev) => prev.filter((item) => item.requestId !== request.requestId));
      try {
        await api.respondPermission(request.sessionId, request.requestId, "answer", undefined, answers);
      } catch (err) {
        showToast(t("Yanıt iletilemedi: {0}", { 0: String(err) }), "error");
      }
    },
    [showToast],
  );

  const stopSession = async (id: string) => {
    // Durdurulan oturumun sırası da temizlenir; aksi hâlde süreç kapanınca
    // bekleyen mesajlar kendiliğinden gönderilirdi.
    queuedMessages.current.delete(id);
    try {
      await api.stopSession(id);
    } catch (err) {
      showToast(t("Durdurulamadı: {0}", { 0: String(err) }), "error");
    }
  };

  /** Kartı yalnızca panodan kaldırır; transkript diskte kalır. */
  const removeSession = (session: Session) => {
    if (isPortalSession(session, stateRef.current?.pages ?? [])) {
      setDeleteTarget(null);
      showToast(t("Şirket portalı oturumları silinemez"), "error");
      return;
    }
    queuedMessages.current.delete(session.id);
    if (running.has(session.id)) {
      api.stopSession(session.id).catch(() => undefined);
    }
    if (session.terminal) {
      // Terminal kartı kaldırılınca komutu ve alt süreçlerini de durdur.
      api.terminalKill(session.id).catch(() => undefined);
    }
    if (chatId === session.id) setChatId(null);
    if (terminalId === session.id) setTerminalId(null);
    if (deleteTarget?.id === session.id) setDeleteTarget(null);
    setState((prev) =>
      prev ? { ...prev, sessions: prev.sessions.filter((item) => item.id !== session.id) } : prev,
    );
    showToast(t("Oturum panodan kaldırıldı · geçmiş korundu"));
  };

  /** Kartı kaldırır ve Claude Code transkriptini diskten siler. */
  const purgeSession = async (session: Session) => {
    const current = stateRef.current;
    if (isPortalSession(session, current?.pages ?? [])) {
      setDeleteTarget(null);
      showToast(t("Şirket portalı oturumları silinemez"), "error");
      return;
    }
    setDeleteTarget(null);
    if (running.has(session.id)) {
      try {
        await api.stopSession(session.id);
      } catch {
        /* süreç zaten kapanmış olabilir */
      }
    }
    removeSession(session);
    if (!current) return;
    try {
      const deleted = await api.deleteTranscript(session.id, session.cwd, current.settings);
      showToast(
        deleted
          ? t("Oturum ve geçmişi silindi")
          : t("Kart kaldırıldı · diskte transkript bulunamadı"),
      );
    } catch (err) {
      showToast(t("Kart kaldırıldı, geçmiş silinemedi: {0}", { 0: String(err) }), "error");
    }
  };

  /** Kartı siler ya da (geçmişi koruyarak) arşivler. */
  const finishRemoval = (session: Session, archive: boolean) => {
    if (archive) removeSession(session);
    else void purgeSession(session);
  };

  /**
   * Silme/arşivleme isteğini karşılar. Sohbet uygulamanın açtığı bir
   * worktree'deyse önce klasörün ne olacağı sorulur. Aynı worktree'yi
   * kullanan başka kart varsa klasöre dokunulmaz ve soru sorulmaz.
   */
  const requestRemoval = async (session: Session, archive: boolean) => {
    setDeleteTarget(null);
    const current = stateRef.current;
    if (!current || !session.cwd || isPortalSession(session, current.pages)) {
      finishRemoval(session, archive);
      return;
    }
    let status: WorktreeStatus | null = null;
    try {
      status = await api.worktreeStatus(session.cwd);
    } catch (err) {
      // Durum bilinmiyorsa worktree olduğu yerde bırakılır.
      showToast(t("Worktree durumu okunamadı; klasör korundu: {0}", { 0: String(err) }), "error");
      return finishRemoval(session, archive);
    }
    const sessions = stateRef.current?.sessions ?? [];
    if (!status || worktreeInUse(sessions, session.id, status.path)) {
      finishRemoval(session, archive);
      return;
    }
    setWorktreeRemoval({ session, archive, status });
  };

  /** Süreci durdurup worktree'yi siler; başarısızsa kart panoda kalır. */
  const removeWithWorktree = async () => {
    if (!worktreeRemoval) return;
    const { session, archive, status } = worktreeRemoval;
    // Klasör açık süreçler kapanmadan silinemez.
    if (runningRef.current.has(session.id)) await stopSession(session.id);
    if (session.terminal) await api.terminalKill(session.id).catch(() => undefined);
    await api.worktreeRemove(session.cwd, status.changed > 0);
    setWorktreeRemoval(null);
    finishRemoval(session, archive);
  };

  const duplicateSession = (session: Session) => {
    if (isPortalSession(session, pages)) {
      showToast(t("Şirket portalı oturumları kopyalanamaz"), "error");
      return;
    }
    const siblings = allSessions.filter((item) => item.page === session.page);
    const spot = findFreeSpot(siblings, session.w, session.h);
    const copy: Session = {
      ...session,
      id: uid(),
      name: `${session.name} (kopya)`,
      x: spot.x,
      y: spot.y,
      createdAt: now(),
      lastActivity: now(),
      status: "idle",
      started: false,
      lastPreview: "",
      lastRole: "",
      outputs: 0,
      agentRole: "",
      locked: false,
      terminal: false,
      terminalLog: [],
    };
    addSession(copy);
    showToast(t("Kart kopyalandı"));
  };

  const openTerminal = (session: Session) => {
    if (!state) return;
    api
      .openTerminal(session.cwd, session.id, state.settings)
      .catch((err) => showToast(t("Terminal açılamadı: {0}", { 0: String(err) }), "error"));
  };

  const openImport = async () => {
    if (!state) return;
    setModal("import");
    setDiscoverLoading(true);
    try {
      const found = await api.discoverSessions(state.settings);
      setDiscovered(found);
    } catch (err) {
      showToast(t("Oturumlar taranamadı: {0}", { 0: String(err) }), "error");
    } finally {
      setDiscoverLoading(false);
    }
  };

  const importSessions = (items: DiscoveredSession[]) => {
    if (!state) return;
    const existing = new Set(state.sessions.map((session) => session.id));
    const fresh = items.filter((item) => !existing.has(item.id));
    // İçe aktarma da portal sayfasına kart eklemez.
    const { pageId, pages: nextPages } = resolveBoardPage(state);
    const working = state.sessions.filter((session) => session.page === pageId);
    const created: Session[] = [];
    fresh.forEach((item, index) => {
      const session = sessionFromDiscovered(item, index, state.settings.defaultPermissionMode);
      session.page = pageId;
      const spot = findFreeSpot(working, session.w, session.h);
      session.x = spot.x;
      session.y = spot.y;
      working.push(session);
      created.push(session);
    });
    setState((prev) =>
      prev
        ? {
            ...prev,
            pages: nextPages,
            sessions: [...prev.sessions, ...created],
            activePage: pageId,
          }
        : prev,
    );
    setModal(null);
    showToast(t("{0} oturum içe aktarıldı", { 0: created.length }));
  };

  const saveSettings = (next: Settings) => {
    if (isLanguage(next.language)) setLanguage(next.language);
    setState((prev) => (prev ? { ...prev, settings: next } : prev));
    setModal(null);
    showToast(t("Ayarlar kaydedildi"));
  };

  /** İlk açılış dil kapısı: seçimi hemen uygular ve kalıcılaştırır. */
  const chooseLanguage = (language: Language) => {
    setLanguage(language);
    const current = stateRef.current;
    if (!current) return;
    const next: Persisted = {
      ...current,
      settings: { ...current.settings, language },
    };
    setState(next);
    api.saveState(next).catch((err) => console.warn("dil kaydetme", err));
  };

  /** Kart taşıma: tuval sınırları içinde kalır, komşuya binerse en yakın boş yere yapışır. */
  const moveSession = useCallback((session: Session, x: number, y: number) => {
    setState((prev) => {
      if (!prev) return prev;
      const current = prev.sessions.find((item) => item.id === session.id);
      if (!current) return prev;
      const lay = layoutRef.current;
      const canvas = {
        width: Math.max(lay.width, viewport.width),
        height: Math.max(lay.height, viewport.height),
      };
      const bounds = cardBounds(canvas, { w: current.w, h: current.h }, CANVAS_PAD);
      const step = prev.settings.snap > 1 ? prev.settings.snap : GRID_STEP;
      // Bırakılan noktayı ızgaraya oturt, sonra sınırlar içinde boş yer ara.
      const aligned = clampRect(
        {
          x: snapToGrid(x, step, CANVAS_PAD),
          y: snapToGrid(y, step, CANVAS_PAD),
          w: current.w,
          h: current.h,
        },
        bounds,
      );
      const siblings = prev.sessions.filter((item) => item.page === current.page);
      const spot = nearestFreeSpot(siblings, aligned, current.id, CARD_GAP, bounds, step);
      const final = snapIntoBounds({ ...spot, w: current.w, h: current.h }, bounds, step, CANVAS_PAD);
      return {
        ...prev,
        sessions: prev.sessions.map((item) =>
          item.id === current.id ? { ...item, x: final.x, y: final.y } : item,
        ),
      };
    });
  }, [viewport.width, viewport.height]);

  /** Boyutlandırma: komşuya ve tuval kenarına girmeden durur. */
  const resizeSession = useCallback((session: Session, w: number, h: number) => {
    setState((prev) => {
      if (!prev) return prev;
      const current = prev.sessions.find((item) => item.id === session.id);
      if (!current) return prev;
      const siblings = prev.sessions.filter((item) => item.page === current.page);
      const limits = resizeLimits(current, siblings);
      const lay = layoutRef.current;
      const bounds = cardBounds(
        {
          width: Math.max(lay.width, viewport.width),
          height: Math.max(lay.height, viewport.height),
        },
        { w: 0, h: 0 },
        CANVAS_PAD,
      );
      const edgeW = Math.max(MIN_W, bounds.maxX - current.x);
      const edgeH = Math.max(MIN_H, bounds.maxY - current.y);
      const width = Math.max(MIN_W, Math.min(w, limits.maxW, edgeW));
      const height = Math.max(MIN_H, Math.min(h, limits.maxH, edgeH));
      return {
        ...prev,
        sessions: prev.sessions.map((item) =>
          item.id === current.id ? { ...item, w: width, h: height } : item,
        ),
      };
    });
  }, [viewport.width, viewport.height]);

  // ---- türetilen değerler ---------------------------------------------
  const currentPage = pages.find((page) => page.id === activePage) || pages[0];
  const isCompanyPage = currentPage?.kind === "company";
  const isReleasePage = currentPage?.kind === "release";
  // Her portal sayfası yalnızca kendi çalışmasını ve ajanlarını gösterir.
  const companyRun =
    (state?.companies ?? []).find((run) => run.page === activePage) ?? null;

  // Şirket portalı kartları sabit yerleşimlidir; normal panolarda serbest.
  const companyRects = useMemo(() => companyLayout(viewport), [viewport.width, viewport.height]);
  const layout = useMemo(
    () =>
      isCompanyPage
        ? {
            width: Math.max(viewport.width, CARD_MARGIN * 2 + 320),
            height: Math.max(viewport.height, CARD_MARGIN * 2 + 200),
          }
        : pageLayout(sessions, viewport, CANVAS_PAD),
    [CANVAS_PAD, isCompanyPage, sessions, viewport],
  );

  // Sürükleme/boyutlandırma sınırları için güncel tuval bilgisi.
  layoutRef.current = { width: layout.width, height: layout.height };

  const chatSession = allSessions.find((session) => session.id === chatId) || null;
  /** Açık sohbetin bekleyen izin/soruları; yalnızca sohbetin içinde gösterilir. */
  const chatApprovals = chatSession
    ? approvals.filter((item) => item.sessionId === chatSession.id)
    : [];
  const terminalSession = allSessions.find((session) => session.id === terminalId) || null;

  if (!booted || !state || !settings) {
    return (
      <div className="boot">
        <img src="/logo.svg" alt="" className="boot-logo" />
        <div className="boot-title">Dot Orkestraci Robot</div>
        <div className="spinner" />
      </div>
    );
  }

  // Dil henüz seçilmemişse (ilk açılış) tam ekran dil seçimi gösterilir.
  if (!isLanguage(settings.language)) {
    return <LanguageGate onPick={chooseLanguage} />;
  }

  return (
    <div className="app">
      <TopBar
        usage={usage}
        onNew={() => setModal("new")}
        onSettings={() => setModal("settings")}
        onUpdate={handleUpdateClick}
        updatePhase={updatePhase}
        updatePercent={updatePercent}
      />

      <PageBar
        pages={pages}
        activePage={activePage}
        counts={pageCounts}
        onSelect={setActivePage}
        onAdd={addPage}
        onRename={renamePage}
        onTheme={setPageTheme}
        onDelete={deletePage}
        onNewSession={() => setModal("new")}
        onTidy={tidyPage}
      />

      {isCompanyPage ? (
        <CompanyBar
          run={companyRun}
          preparing={companyPreparing}
          onStop={stopCompany}
          onResume={resumeCompany}
          onRecreate={recreateCompany}
          onDelete={deleteCompany}
        />
      ) : null}

      <main className="main" ref={mainRef}>
        {isReleasePage ? (
          releaseNotes ? (
            <ReleaseNotesPage
              version={releaseNotes.version}
              releases={releaseNotes.releases}
              onClose={dismissReleaseNotes}
            />
          ) : null
        ) : (
        <div
          className={`canvas theme-${currentPage?.theme ?? "violet"} ${
            settings.showGrid ? "grid" : ""
          } ${isCompanyPage ? "company-canvas" : ""}`}
          style={{
            width: layout.width,
            height: layout.height,
            backgroundSize: `${Math.max(4, settings.snap)}px ${Math.max(4, settings.snap)}px`,
            backgroundPosition: `${CANVAS_PAD}px ${CANVAS_PAD}px`,
          }}
          onPointerDown={(event) => {
            // Boş tuval tıklaması seçimi bırakır.
            if (event.target === event.currentTarget) setSelectedId(null);
          }}
        >
          {sessions.map((session) => {
              // Şirket portalı kartları sabit yerleşime oturtulur.
              const rect =
                isCompanyPage && session.agentRole
                  ? companyRects[session.agentRole as CompanyRole]
                  : null;
              // Portaldaki her kart sabittir; silinemez, taşınamaz.
              const placed = rect
                ? { ...session, ...rect, locked: true }
                : isCompanyPage
                  ? { ...session, locked: true }
                  : session;
              const limits = resizeLimits(placed, sessions);
              const frame = cardBounds(
                { width: layout.width, height: layout.height },
                { w: placed.w, h: placed.h },
                CANVAS_PAD,
              );
              return (
                <SessionCard
                  key={placed.id}
                  session={placed}
                  selected={selectedId === placed.id}
                  onSelect={() => setSelectedId(placed.id)}
                  snap={settings.snap}
                  step={settings.snap}
                  minX={frame.minX}
                  minY={frame.minY}
                  maxX={frame.maxX}
                  maxY={frame.maxY}
                  onOpen={() =>
                    placed.terminal ? setTerminalId(placed.id) : setChatId(placed.id)
                  }
                  onMove={(x, y) => moveSession(placed, x, y)}
                  onResize={(w, h) => resizeSession(placed, w, h)}
                  maxW={limits.maxW}
                  maxH={limits.maxH}
                  onRename={(name) => updateSession(placed.id, { name })}
                  onDuplicate={() => duplicateSession(placed)}
                  onRemove={() => void requestRemoval(placed, true)}
                  onDelete={() => setDeleteTarget(placed)}
                  onOpenTerminal={() => openTerminal(placed)}
                  pages={pages}
                  onMoveToPage={(pageId) => moveSessionToPage(placed, pageId)}
                />
              );
            })}

          {sessions.length === 0 && !isCompanyPage && !isReleasePage ? (
            <div className="empty-state">
              <div className="empty-card">
                <img src="/logo.svg" alt="" className="empty-logo" />
                <div className="empty-title">{t("Bu sayfa henüz boş")}</div>
                <div className="empty-sub">
                  {" "}{t("Bir çalışma klasörü seçip ilk Claude Code oturumunu başlat ya da mevcut oturumlarını içe aktar.")}{" "}</div>
                <div className="empty-actions">
                  <button className="primary-btn" onClick={() => setModal("new")}>
                    <IconPlus size={15} />
                    {" "}{t("Yeni oturum")}{" "}</button>
                  <button className="secondary-btn" onClick={openImport}>
                    <IconImport size={15} />
                    {" "}{t("Mevcut oturumları içe aktar")}{" "}</button>
                </div>
                <div className="empty-hint">
                  <IconSpark size={13} />
                  {" "}{t("Kartlar sürüklenir, köşesinden boyutlandırılır; çift tıklayınca sohbet açılır.")}{" "}</div>
              </div>
            </div>
          ) : null}
        </div>
        )}
      </main>

      {/* Portal veya yenilikler sayfasında yeni Claude oturumu açılamaz. */}
      {isCompanyPage || isReleasePage ? null : (
        <QuickComposer settings={settings} onStart={quickStart} onCwdChange={rememberCwd} />
      )}

      <footer className="footer">
        <div className="footer-left">
          <span className="hint">{t("Sürükle · Boyutlandır · Çift tıkla aç · Oklarla gez")}</span>
          <span className="hint-sep">•</span>
          <span className="hint">
            {pages.findIndex((page) => page.id === activePage) + 1}/{pages.length} {" "}{t("sayfa")}{" "}</span>
          <span className="hint-sep">•</span>
          <span className="hint">{fmtInt(sessions.length)} {" "}{t("oturum")}</span>
          <span className="hint-sep">•</span>
          <span className="hint">{fmtInt(running.size)} {" "}{t("çalışıyor")}</span>
        </div>
        <div className="footer-right">
          {!IS_TAURI ? <span className="demo-badge">{t("DEMO · tarayıcı önizlemesi")}</span> : null}
          <button className="ghost-btn" onClick={openImport}>
            <IconImport size={13} />
            {" "}{t("İçe aktar")}{" "}</button>
          <span className="hint">
            {usage ? t("bugün {0} token · {1} yanıt", { 0: fmtTokens(usage.todayTokens), 1: fmtInt(usage.todayOutputs) }) : ""}
          </span>
        </div>
      </footer>

      {terminalSession ? (
        <TerminalDialog
          key={terminalSession.id}
          session={terminalSession}
          settings={settings}
          initialCommand={
            (terminalSession.terminalLog || []).length === 0
              ? terminalSession.lastPreview
              : undefined
          }
          onClose={() => setTerminalId(null)}
          onAppend={(lines) => appendTerminal(terminalSession.id, lines)}
        />
      ) : null}

      {chatSession ? (
        <ChatDialog
          key={chatSession.id}
          session={chatSession}
          settings={settings}
          initialMessage={pendingFirst[chatSession.id]}
          onClose={() => {
            setChatId(null);
            setPendingFirst((prev) => {
              if (!(chatSession.id in prev)) return prev;
              const next = { ...prev };
              delete next[chatSession.id];
              return next;
            });
          }}
          onSend={(text) => sendChatMessage(chatSession, text)}
          onStop={() => stopSession(chatSession.id)}
          onOpenTerminal={() => openTerminal(chatSession)}
          onModelChange={(model) => updateSession(chatSession.id, { model })}
          canDelete={!isPortalSession(chatSession, pages)}
          onDelete={() => setDeleteTarget(chatSession)}
          externalNote={
            externalLive.has(chatSession.id)
              ? t("Bu oturum başka bir süreçte açık · yanıt orada görünmeyebilir")
              : undefined
          }
          approval={chatApprovals[0]}
          approvalQueued={Math.max(0, chatApprovals.length - 1)}
          onDecide={(request, decision, message) => void decidePermission(request, decision, message)}
          onAnswer={(request, answers) => void answerQuestion(request, answers)}
        />
      ) : null}

      {deleteTarget ? (
        <DeleteSessionDialog
          session={deleteTarget}
          running={running.has(deleteTarget.id)}
          onClose={() => setDeleteTarget(null)}
          onRemove={() => void requestRemoval(deleteTarget, true)}
          onDeleteAll={() => void requestRemoval(deleteTarget, false)}
        />
      ) : null}

      {worktreeRemoval ? (
        <WorktreeRemoveDialog
          sessionName={worktreeRemoval.session.name}
          status={worktreeRemoval.status}
          archive={worktreeRemoval.archive}
          running={running.has(worktreeRemoval.session.id)}
          onClose={() => setWorktreeRemoval(null)}
          onKeep={() => {
            const { session, archive } = worktreeRemoval;
            setWorktreeRemoval(null);
            finishRemoval(session, archive);
          }}
          onRemove={removeWithWorktree}
        />
      ) : null}

      {modal === "new" ? (
        <NewSessionDialog
          settings={settings}
          sessionCount={sessions.length}
          onClose={() => setModal(null)}
          onCreate={createSession}
          onCwdChange={rememberCwd}
        />
      ) : null}

      {trustPrompt ? (
        <TrustDialog
          cwd={trustPrompt.cwd}
          onConfirm={() => {
            const { cwd, resolve } = trustPrompt;
            setTrustPrompt(null);
            resolve(true);
            // Onayı kalıcı olarak yaz; yazılamazsa spawn sırasındaki yedek
            // onboarding devreye girer.
            api.trustFolder(cwd).catch((err) => {
              console.warn("güven onayı yazılamadı", err);
            });
          }}
          onDecline={() => {
            const { resolve } = trustPrompt;
            setTrustPrompt(null);
            resolve(false);
          }}
        />
      ) : null}

      {worktreePrompt ? (
        <WorktreePromptDialog
          cwd={worktreePrompt.cwd}
          name={worktreePrompt.name}
          status={worktreePrompt.status}
          onResolve={(cwd) => {
            setWorktreePrompt(null);
            worktreePrompt.resolve(cwd);
          }}
        />
      ) : null}

      {modal === "settings" ? (
        <SettingsDialog
          settings={settings}
          onClose={() => setModal(null)}
          onSave={saveSettings}
        />
      ) : null}

      {modal === "import" ? (
        <ImportDialog
          settings={settings}
          existingIds={new Set(sessions.map((session) => session.id))}
          discovered={discovered}
          loading={discoverLoading}
          onClose={() => setModal(null)}
          onImport={importSessions}
        />
      ) : null}

      {claudeStatus && !claudeStatus.installed && claudeStatus.phase === "installing" ? (
        <div className="claude-banner info">
          <span className="spinner" aria-hidden />
          <span>
            {" "}{t("Claude Code kuruluyor… İlk seferde indirme birkaç dakika sürebilir. Uygulamayı kapatmanız gerekmez.")}{" "}</span>
        </div>
      ) : null}

      {claudeStatus && !claudeStatus.installed && claudeStatus.phase === "error" ? (
        <div className="claude-banner error">
          <span>{t("Claude Code kurulamadı. Ayrıntı:")}{" "}{claudeStatus.logPath || "install.log"}</span>
          <button
            className="secondary-btn"
            type="button"
            onClick={retryClaudeInstall}
            disabled={claudeRetrying}
          >
            {claudeRetrying ? "Kuruluyor…" : "Yeniden dene"}
          </button>
        </div>
      ) : null}

      {toast ? <div className={`toast ${toast.tone}`}>{toast.text}</div> : null}
    </div>
  );
}
