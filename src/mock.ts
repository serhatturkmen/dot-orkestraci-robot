import type {
  DiscoveredSession,
  Message,
  PermissionDecision,
  Persisted,
  RunnerEvent,
  Session,
  UsageSnapshot,
} from "./types";

const now = () => Date.now() / 1000;

function session(partial: Partial<Session> & { id: string; name: string; cwd: string }): Session {
  const base: Session = {
    id: partial.id,
    name: partial.name,
    cwd: partial.cwd,
    model: "claude-opus-5-5",
    permissionMode: "acceptEdits",
    accent: "violet",
    page: "p1",
    x: 48,
    y: 48,
    w: 430,
    h: 250,
    createdAt: now() - 3600,
    lastActivity: now() - 120,
    status: "idle",
    started: true,
    unread: 0,
    lastPreview: "",
    lastRole: "assistant",
    outputs: 0,
    pinned: false,
    agentRole: "",
    locked: false,
    terminal: false,
    terminalLog: [],
  };
  return { ...base, ...partial };
}

export function demoState(): Persisted {
  return {
    settings: {
      claudeBin: "",
      projectsDir: "",
      defaultModel: "",
      defaultPermissionMode: "acceptEdits",
      defaultCwd: "/home/sturkmen/projects",
      envExtra: {},
      ignoreSessionModel: false,
      snap: 32,
      showGrid: true,
      animate: true,
      autoImport: true,
      usageMode: "local",
      usageCommand: "",
      dailyBudgetTokens: 2_000_000,
      usageRefreshS: 20,
      theme: "dark",
      updateMode: "release",
      updateServerUrl: "",
      updateReleaseRepo: "serhatturkmen/dot-orkestraci-robot",
      updateGitDir: "",
      updateGitBranch: "master",
      updateGitToken: "",
      updateAutoCheck: true,
      updateLastSeenVersion: "",
      companyContextReset: true,
      providerMode: "login",
      speechVoice: "deniz",
      speechModel: "voxcpm2",
      language: "",
    },
    sessions: [
      session({
        id: "demo-1",
        name: "API refactor",
        cwd: "/home/sturkmen/projects/api",
        accent: "violet",
        x: 48,
        y: 48,
        w: 440,
        h: 262,
        status: "running",
        outputs: 24,
        lastActivity: now() - 12,
        lastPreview:
          "Auth middleware'ini sadeleştiriyorum: tekrar eden doğrulama bloklarını ortak bir yardımcıya taşıdım, şimdi testleri güncelliyorum…",
      }),
      session({
        id: "demo-2",
        name: "Landing page",
        cwd: "/home/sturkmen/projects/site",
        accent: "cyan",
        x: 508,
        y: 48,
        w: 470,
        h: 300,
        status: "done",
        outputs: 61,
        lastActivity: now() - 380,
        lastPreview:
          "Hero bölümüne yeni gradyan ve cam efekti eklendi. Mobil kırılımda menü artık tam ekran açılıyor.",
      }),
      session({
        id: "demo-3",
        name: "Veri boru hattı",
        cwd: "/home/sturkmen/projects/data",
        accent: "emerald",
        x: 998,
        y: 48,
        w: 430,
        h: 240,
        status: "idle",
        outputs: 12,
        lastActivity: now() - 7200,
        lastPreview:
          "ETL adımlarını ayrı modüllere böldüm; şimdi şema doğrulamasını Pydantic ile ekliyorum.",
      }),
      session({
        id: "demo-4",
        name: "Test kapsamı",
        cwd: "/home/sturkmen/projects/api",
        accent: "amber",
        x: 48,
        y: 342,
        w: 440,
        h: 230,
        status: "error",
        outputs: 7,
        lastActivity: now() - 900,
        lastPreview: "Claude bir hata döndürdü: oturum süresi doldu, yeniden deneyin.",
      }),
      session({
        id: "demo-5",
        name: "Dokümantasyon",
        cwd: "/home/sturkmen/projects/docs",
        accent: "rose",
        page: "p2",
        x: 508,
        y: 380,
        w: 470,
        h: 262,
        status: "idle",
        outputs: 33,
        lastActivity: now() - 5400,
        lastPreview:
          "README'yi yeniden düzenledim: kurulum, hızlı başlangıç ve mimari bölümleri eklendi.",
      }),
    ],
    pages: [
      { id: "p1", name: "Sayfa 1", theme: "violet", kind: "board", createdAt: now() - 86400 },
      { id: "p2", name: "Sayfa 2", theme: "cyan", kind: "board", createdAt: now() - 3600 },
    ],
    activePage: "p1",
    window: { width: 1480, height: 940 },
    counters: {},
    company: null,
  };
}

export function demoHistory(sessionId: string): Message[] {
  if (sessionId !== "demo-1") {
    return [
      {
        role: "user",
        text: "Bu projede neler yapıldığını kısaca özetle.",
        ts: now() - 3600,
        tools: [],
        model: "",
      },
      {
        role: "assistant",
        text:
          "Projede üç ana katman var:\n\n1. **API** — Fastify tabanlı servis, JWT kimlik doğrulama.\n2. **Worker** — kuyruktan iş alan arka plan süreçleri.\n3. **Panel** — React ile yazılmış yönetim arayüzü.\n\nSon hafta kimlik doğrulama akışı ve test altyapısı üzerinde çalışıldı.",
        ts: now() - 3550,
        tools: [
          { name: "Read", detail: "src/server.ts" },
          { name: "Grep", detail: "auth" },
        ],
        model: "claude-opus-5-5",
      },
    ];
  }
  return [
    {
      role: "user",
      text: "Auth middleware'ini incele ve gereksiz tekrarları temizle.",
      ts: now() - 900,
      tools: [],
      model: "",
    },
    {
      role: "assistant",
      text:
        "Dört ayrı dosyada neredeyse aynı doğrulama bloğu var. Hepsini tek bir yardımcıda topladım:\n\n```ts\n// src/auth/verify.ts\nexport async function verifyRequest(req: Request) {\n  const token = req.headers.authorization?.replace('Bearer ', '');\n  if (!token) throw new UnauthorizedError();\n  return jwt.verify(token, process.env.JWT_SECRET!);\n}\n```\n\nArdından middleware'leri bu fonksiyonu kullanacak şekilde sadeleştirdim.",
      ts: now() - 850,
      tools: [
        { name: "Read", detail: "src/auth/middleware.ts" },
        { name: "Edit", detail: "src/auth/verify.ts" },
        { name: "Bash", detail: "npm test -- auth" },
      ],
      model: "claude-opus-5-5",
    },
    {
      role: "user",
      text: "Testleri de güncelle, kenar durumları eksik kalmasın.",
      ts: now() - 300,
      tools: [],
      model: "",
    },
    {
      role: "assistant",
      text:
        "Testleri güncelledim: eksik token, süresi geçmiş token ve yanlış imza durumları artık kapsanıyor. 14 testin tamamı geçiyor.",
      ts: now() - 240,
      tools: [{ name: "Bash", detail: "npm test -- auth" }],
      model: "claude-opus-5-5",
    },
  ];
}

export function demoUsage(): UsageSnapshot {
  return {
    todayTokens: 642_800,
    todayInput: 511_300,
    todayOutput: 131_500,
    todayOutputs: 37,
    totalOutputs: 1284,
    budget: 2_000_000,
    commandText: "",
    updatedAt: now(),
    isEvren: false,
    quotaRemaining: null,
    quotaLimit: null,
    quotaResetAt: "",
    quotaError: "",
  };
}

export function demoDiscovered(): DiscoveredSession[] {
  return [
    {
      id: "demo-disc-1",
      cwd: "/home/sturkmen/Masaüstü/projects/dot-ai-code",
      title: "selam",
      model: "zai/glm-5.3-fp8",
      lastActivity: now() - 2400,
      outputs: 3,
      path: "~/.claude/projects/-home-.../8d090287.jsonl",
    },
    {
      id: "demo-disc-2",
      cwd: "/home/sturkmen/projects/panel",
      title: "Kullanıcı tablosuna sayfalama ekle ve filtreleri düzelt",
      model: "claude-sonnet-4-5",
      lastActivity: now() - 86400,
      outputs: 18,
      path: "~/.claude/projects/-home-.../1f2a3b.jsonl",
    },
  ];
}

const DEMO_REPLY = `İsteği aldım. Önce ilgili dosyaları okuyup mevcut yapıyı çıkarıyorum, ardından değişikliği küçük parçalar halinde uygulayacağım.

\`\`\`bash
rg "middleware" src/auth -n
\`\`\`

Sonuçları özetleyip testleri çalıştıracağım.`;

type DemoDecision = (decision: PermissionDecision, message?: string) => void;

const demoPending = new Map<string, DemoDecision>();

/** Tarayıcı demosunda şirket ajanlarının karar işaretlerini taklit eder. */
const demoCompanyCalls: Record<string, number> = {};

function demoCompanyReply(role: string): string {
  const count = (demoCompanyCalls[role] = (demoCompanyCalls[role] ?? 0) + 1);
  switch (role) {
    case "ceo":
      return count === 1
        ? "CEO brifingi hazır: hedef kullanıcı, MVP kapsamı ve riskler docs/00-brief.md dosyasına yazıldı.\n\nKARAR: ONAY"
        : "Final raporu hazır: çalıştırma adımları, test sonuçları ve deploy notları docs/06-final.md içinde.\n\nDURUM: TAMAM";
    case "po":
      return count === 1
        ? "Rakip analizi ve görev planı tamamlandı. docs/02-tasks.md içinde 3 görev var.\n\nKARAR: ONAY"
        : "Sıradaki tek görev netleştirildi ve docs/task-current.md dosyasına yazıldı.\n\nKARAR: ONAY";
    case "dev":
      return "Tüm görevler uygulandı, unit testler yazıldı ve çalıştırıldı. 18 test geçiyor.\n\nDURUM: BASARILI";
    case "reviewer":
      return count === 1
        ? "İnceleme: hata yönetiminde iki eksik bulundu, düzeltme için yazılım ekibine gönderildi.\n\nKARAR: DUZELTME"
        : "İnceleme temiz: güvenlik, test kapsamı ve kabul kriterleri tamam.\n\nKARAR: ONAY";
    case "tester":
      return "Arayüz ve API testleri çalıştırıldı; 12 senaryonun tamamı geçti.\n\nKARAR: BASARILI";
    default:
      return "Tamamlandı.\n\nKARAR: ONAY";
  }
}

/** Tarayıcı önizlemesinde onay ekranındaki kararı bekleyen akışa iletir. */
export function respondDemoPermission(
  requestId: string,
  decision: PermissionDecision,
  message?: string,
): void {
  const resolve = demoPending.get(requestId);
  if (!resolve) return;
  demoPending.delete(requestId);
  resolve(decision, message);
}

export function startDemoRun(sessionId: string, prompt: string, emit: (event: RunnerEvent) => void) {
  emit({ sessionId, kind: "started" });
  emit({ sessionId, kind: "init", model: "claude-opus-5-5" });
  emit({
    sessionId,
    kind: "tool",
    toolUseId: "demo-tool-1",
    name: "Read",
    detail: "src/auth/middleware.ts",
  });
  emit({
    sessionId,
    kind: "tool",
    toolUseId: "demo-tool-2",
    name: "Bash",
    detail: "npm test",
  });
  emit({
    sessionId,
    kind: "tool_result",
    toolUseId: "demo-tool-2",
    text: "> dot-orkestraci@1.0.20 test\n> node --test tests/*.test.ts\n\n✔ tests 9\n✔ pass 9\n✔ fail 0",
  });

  const companyRole = prompt.match(/\[DOT-COMPANY:([a-z]+)\]/)?.[1] || "";
  const reply = companyRole ? demoCompanyReply(companyRole) : DEMO_REPLY;

  const endWith = (text: string) => {
    emit({ sessionId, kind: "assistant", text, tools: [] });
    emit({
      sessionId,
      kind: "result",
      isError: false,
      text,
      usage: { input: 1200, output: 320 },
      cost: 0.02,
    });
    emit({ sessionId, kind: "exit", code: 0 });
  };

  const stream = () => {
    const chunks = reply.split(/(?=\s)/);
    let index = 0;
    let buffer = "";
    const timer = window.setInterval(() => {
      const step = Math.max(2, Math.ceil(chunks.length / 26));
      buffer += chunks.slice(index, index + step).join("");
      index += step;
      emit({ sessionId, kind: "delta", text: buffer });
      if (index >= chunks.length) {
        window.clearInterval(timer);
        window.setTimeout(() => {
          emit({
            sessionId,
            kind: "assistant",
            text: buffer,
            tools: [{ name: "Read", detail: "src/auth/middleware.ts" }],
          });
          emit({
            sessionId,
            kind: "result",
            isError: false,
            text: buffer,
            usage: { input: 1200, output: 320 },
            cost: 0.02,
          });
          emit({ sessionId, kind: "exit", code: 0 });
        }, 320);
      }
    }, 70);
  };

  const requestId = `demo-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
  demoPending.set(requestId, (decision, message) => {
    if (decision === "deny") {
      endWith(
        message?.trim()
          ? `Komut reddedildi: ${message.trim()}`
          : "Komut reddedildi; başka bir yol deneyeceğim.",
      );
      return;
    }
    stream();
  });

  emit({
    sessionId,
    kind: "permission_request",
    requestId,
    tool: "Bash",
    detail: "npm test -- auth",
    input: { command: "npm test -- auth" },
    suggestions: [
      {
        type: "addRules",
        rules: [{ toolName: "Bash", ruleContent: "npm test*" }],
        behavior: "allow",
        destination: "session",
      },
    ],
  });

  void prompt;
}
