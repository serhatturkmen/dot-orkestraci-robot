export type Accent = "violet" | "cyan" | "emerald" | "amber" | "rose";
export type Status = "idle" | "running" | "done" | "error";

export interface Session {
  id: string;
  name: string;
  cwd: string;
  model: string;
  permissionMode: string;
  accent: Accent;
  /** Kartın bulunduğu sayfa kimliği. */
  page: string;
  x: number;
  y: number;
  w: number;
  h: number;
  createdAt: number;
  lastActivity: number;
  status: Status;
  started: boolean;
  unread: number;
  lastPreview: string;
  lastRole: string;
  outputs: number;
  pinned: boolean;
  /** Şirket portalı ekibindeki rol (`ceo`, `po`, `dev`, `reviewer`, `tester`). */
  agentRole: string;
  /** Şirket portalı kartları sabittir: taşınamaz, boyutlandırılamaz, silinemez. */
  locked: boolean;
  /** Kart bir terminal oturumu mu? */
  terminal: boolean;
  /** Terminal kartının kalıcı çıktı geçmişi. */
  terminalLog: string[];
}

export interface Settings {
  claudeBin: string;
  projectsDir: string;
  defaultModel: string;
  defaultPermissionMode: string;
  defaultCwd: string;
  envExtra: Record<string, string>;
  ignoreSessionModel: boolean;
  snap: number;
  showGrid: boolean;
  animate: boolean;
  autoImport: boolean;
  usageMode: "local" | "command";
  usageCommand: string;
  dailyBudgetTokens: number;
  usageRefreshS: number;
  theme: "dark" | "light" | "system";
  /** `release`: güvenli güncelleme sunucusundan indir; `git`: depodan çekip derle. */
  updateMode: "off" | "release" | "git";
  /** Güvenli güncelleme sunucusunun HTTPS adresi. */
  updateServerUrl: string;
  /** Release modunda `owner/repo` (yerel klon gerekmez). */
  updateReleaseRepo: string;
  updateGitDir: string;
  updateGitBranch: string;
  /** Gizli GitHub depoları için PAT (state.json içinde 600 izinle saklanır). */
  updateGitToken: string;
  updateAutoCheck: boolean;
  /** Kullanıcının gördüğü son sürüm (yenilikler penceresi için). */
  updateLastSeenVersion: string;
  /** Şirket ajanları her görev sınırında yeni bağlamla devam etsin mi? */
  companyContextReset: boolean;
  /** Sağlayıcı seçimi: `login`, `anthropic` veya `custom`. */
  providerMode: ProviderMode;
  /** Seslendirmede kullanılan konuşmacı sesi (`deniz`, `ece`, `emre`, `kaan`). */
  speechVoice: string;
  /** Seslendirmede kullanılan model (varsayılan `voxcpm2`). */
  speechModel: string;
  /** Arayüz dili (`tr`, `en`, `de`, `es`, `fr`, `ru`). Boşsa ilk açılışta sorulur. */
  language: string;
}

/** Sağlayıcı hazır ayarları. */
export type ProviderMode = "login" | "anthropic" | "custom";

/** Sağlayıcının `/v1/models` yanıtından okunan model listesi. */
export interface ProviderModels {
  models: string[];
  error: string;
}

/** Sağlayıcının sunduğu bir konuşmacı sesi. */
export interface SpeechVoiceOption {
  id: string;
  label: string;
}

/** Seslendirme modeli ve konuşmacı kataloğu. */
export interface SpeechCatalog {
  models: string[];
  voices: SpeechVoiceOption[];
  supported: boolean;
  error: string;
}

export interface WindowGeom {
  width: number;
  height: number;
}

/** Sayfa teması: sekme rengi ve tuval tonu. */
export type PageTheme = "violet" | "cyan" | "emerald" | "amber" | "rose" | "slate";

export const PAGE_THEMES: { id: PageTheme; label: string }[] = [
  { id: "violet", label: "Mor" },
  { id: "cyan", label: "Camgöbeği" },
  { id: "emerald", label: "Yeşil" },
  { id: "amber", label: "Amber" },
  { id: "rose", label: "Gül" },
  { id: "slate", label: "Gri" },
];

/** Pano sayfası: her sayfa kendi kart yerleşimine sahip ayrı bir anasayfa. */
export interface BoardPage {
  id: string;
  name: string;
  theme: PageTheme;
  /** `board` (normal pano), `company` (şirket portalı) veya `release` (yenilikler). */
  kind: "board" | "company" | "release";
  createdAt: number;
}

export type AgentRole = "ceo" | "po" | "dev" | "reviewer" | "tester";
export type CompanyStage =
  | "idle"
  | "ceo"
  | "po"
  | "assign"
  | "dev"
  | "review"
  | "test"
  | "final"
  | "done"
  | "error";

/** Şirket portalındaki otomatik çalışmanın kalıcı durumu. */
export interface CompanyRun {
  id: string;
  idea: string;
  cwd: string;
  /** Bu çalışmanın bağlı olduğu şirket portalı sayfası. */
  page: string;
  stage: CompanyStage;
  status: "running" | "done" | "error" | "paused";
  /** Aynı görev için kaçıncı deneme (düzeltme turu). */
  iteration: number;
  maxIterations: number;
  /** Sıradaki görevin sırası (0 tabanlı). */
  taskIndex: number;
  /** Toplam görev sayısı. */
  taskTotal: number;
  /** PO'nun ürettiği, tek tek uygulanacak görev blokları. */
  tasks: string[];
  /** Ekranda gösterilen sıradaki görev başlığı. */
  taskTitle: string;
  startedAt: number;
  updatedAt: number;
  message: string;
  reports: Partial<Record<AgentRole, string>>;
  retries: Partial<Record<AgentRole, number>>;
  /** Görev sınırında ajan oturumlarını sıfırla (eski kayıtlarda tanımsız). */
  contextReset?: boolean;
  /** Çalışma boyunca bu portalın ajanlarının harcadığı tokenlar. */
  tokens?: {
    input: number;
    output: number;
    cacheCreation: number;
    cacheRead: number;
  };
}

export interface Persisted {
  settings: Settings;
  sessions: Session[];
  pages: BoardPage[];
  activePage: string;
  window: WindowGeom;
  counters: Record<string, number>;
  /** Her şirket portalı sayfasının kendi çalışması ve kendi ajanları vardır. */
  companies?: CompanyRun[];
  /** Eski tek portal kaydı; açılışta `companies` listesine taşınır. */
  company?: CompanyRun | null;
}

export interface ToolRef {
  name: string;
  detail: string;
}

export interface Message {
  role: "user" | "assistant" | "system" | "error";
  text: string;
  ts: number;
  tools: ToolRef[];
  model: string;
}

export interface DiscoveredSession {
  id: string;
  cwd: string;
  title: string;
  model: string;
  lastActivity: number;
  outputs: number;
  path: string;
}

export interface TerminalResult {
  output: string;
  code: number;
}

/** Sağlayıcının seslendirme yanıtı: base64 ses verisi ve MIME türü. */
export interface SpeechClip {
  audio: string;
  mime: string;
}

export interface UsageSnapshot {
  todayTokens: number;
  todayInput: number;
  todayOutput: number;
  todayOutputs: number;
  totalOutputs: number;
  budget: number;
  commandText: string;
  updatedAt: number;
  /** Sağlayıcı Evren LLM mi? Kalan göstergesi buna göre düzenlenir. */
  isEvren: boolean;
  /** Evren LLM'in `/v1/quota` ucundan okunan kalan günlük token. */
  quotaRemaining: number | null;
  /** Evren günlük kota üst sınırı. */
  quotaLimit: number | null;
  /** Kotanın sıfırlanma zamanı. */
  quotaResetAt: string;
  /** Kota okunamadıysa kısa hata metni. */
  quotaError: string;
}

export interface GitInfo {
  repo: boolean;
  dir: string;
  /** GitHub ise `owner/repo`, değilse origin adresi. */
  remote: string;
  branch: string;
  commit: string;
  /** `origin/<dal>` üzerindeki son commit başlığı. */
  latestCommit: string;
  behind: number;
  ahead: number;
  dirty: boolean;
  error: string;
}

export interface UpdateCheck {
  mode: string;
  currentVersion: string;
  latestVersion: string;
  available: boolean;
  notes: string;
  git?: GitInfo | null;
  error: string;
  checkedAt: number;
  /** Manifestin bildirdiği SHA-256 (GitHub Releases modu). */
  sha256?: string;
  size?: number;
  /** `linux-x86_64` gibi platform anahtarı. */
  target?: string;
  arch?: string;
  /** Yayın tarihi (RFC 3339). */
  date?: string;
}

/** İndirme ilerlemesi (`updater-progress` olayı). */
export interface UpdateProgress {
  downloaded: number;
  total: number | null;
  percent: number | null;
}

/** Claude Code kurulumunun durumu (Ayarlar ve açılış bandı için). */
export interface ClaudeInstallStatus {
  installed: boolean;
  /** `idle` | `installing` | `ok` | `error` */
  phase: string;
  message: string;
  updatedAt: number;
  logPath: string;
}

/** AskUserQuestion aracının bir seçeneği. */
export interface QuestionOption {
  label: string;
  description?: string;
}

/** Claude'un AskUserQuestion aracıyla sorduğu soru. */
export interface QuestionSpec {
  question: string;
  header?: string;
  options: QuestionOption[];
  multiSelect?: boolean;
}

/** Claude'un araç kullanmadan önce istediği izin. */
export interface PermissionRequest {
  sessionId: string;
  requestId: string;
  tool: string;
  detail: string;
  input: unknown;
  blockedPath?: string;
  /** "Her zaman izin ver" için CLI'nin önerdiği kalıcı izinler. */
  suggestions: unknown[];
  /** AskUserQuestion ise sorular ve seçenekleri. */
  questions?: QuestionSpec[];
}

/** Onay ekranındaki karar. */
export type PermissionDecision = "allow" | "always" | "deny" | "answer";

export interface RunnerEvent {
  sessionId: string;
  kind:
    | "started"
    | "init"
    | "delta"
    | "tool"
    | "tool_result"
    | "assistant"
    | "result"
    | "retrying"
    | "permission_request"
    | "notice"
    | "error"
    | "stderr"
    | "exit";
  text?: string;
  name?: string;
  detail?: string;
  tools?: ToolRef[];
  model?: string;
  isError?: boolean;
  code?: number;
  resume?: boolean;
  cwd?: string;
  usage?: Record<string, number>;
  cost?: number;
  durationMs?: number;
  requestId?: string;
  tool?: string;
  input?: unknown;
  suggestions?: unknown[];
  blockedPath?: string;
  /** Araç çağrısını sonuç çıktısıyla eşleştirmek için kimlik. */
  toolUseId?: string;
  /** AskUserQuestion ise sorular ve seçenekleri. */
  questions?: QuestionSpec[];
}
