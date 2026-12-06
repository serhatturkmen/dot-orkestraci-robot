import type {
  Accent,
  AgentRole,
  CompanyRun,
  CompanyStage,
  Session,
} from "./types";
import { t, agentLanguageDirective } from "./i18n";


/** Şirket portalındaki ekiplerin sabit sırası. */
export const COMPANY_ROLE_ORDER: AgentRole[] = ["ceo", "po", "dev", "reviewer", "tester"];

/** Görev sınırında sohbet geçmişi sıfırlanan roller. */
export const COMPANY_HANDOFF_ROLES: AgentRole[] = ["po", "dev", "reviewer", "tester"];

/** Ajanın tur sonunda üzerine yazdığı devir notunun yolu. */
export function companyHandoffPath(role: AgentRole): string {
  return `docs/agents/${role}.md`;
}

export interface RoleMeta {
  role: AgentRole;
  /** Kart başlığı. */
  title: string;
  /** Kısa etiket (durum çubuğu, rozet). */
  short: string;
  accent: Accent;
  description: string;
}

export const ROLE_META: Record<AgentRole, RoleMeta> = {
  ceo: {
    role: "ceo",
    title: "CEO · Yönlendirme",
    short: "CEO",
    accent: "violet",
    description: "Kullanıcıyla iletişim, kapsam ve tüm işlerin organizasyonu.",
  },
  po: {
    role: "po",
    title: "Ürün Sahibi · Keşif",
    short: "PO",
    accent: "cyan",
    description: "Proje hakimiyeti, eksikler, rakip araştırması ve görev planı.",
  },
  dev: {
    role: "dev",
    title: "Yazılım Ekibi · Geliştirme",
    short: "Yazılım",
    accent: "emerald",
    description: "Görevleri geliştirir, unit test yazar, güvenlik ve self review yapar.",
  },
  reviewer: {
    role: "reviewer",
    title: "İnceleme · Kod Kalitesi",
    short: "İnceleme",
    accent: "amber",
    description: "Kodu bağımsız inceler; düzeltme gerekiyorsa yazılım ekibine gönderir.",
  },
  tester: {
    role: "tester",
    title: "Test Ekibi · Doğrulama",
    short: "Test",
    accent: "rose",
    description: "Arayüz ve API testlerini çalıştırır, sonucu raporlar.",
  },
};

/** Pipeline aşamalarının ekranda gösterim sırası. */
export const STAGE_ORDER: CompanyStage[] = [
  "ceo",
  "po",
  "assign",
  "dev",
  "review",
  "test",
  "final",
];

export const STAGE_LABEL: Record<CompanyStage, string> = {
  idle: "Hazır",
  ceo: "CEO brifingi",
  po: "Ürün planı",
  assign: "Görev atama",
  dev: "Geliştirme",
  review: "İnceleme",
  test: "Test",
  final: "Final raporu",
  done: "Tamamlandı",
  error: "Hata",
};

/** Bir aşamada hangi ekip çalışır? */
export const STAGE_ROLE: Record<CompanyStage, AgentRole | null> = {
  idle: null,
  ceo: "ceo",
  po: "po",
  assign: "po",
  dev: "dev",
  review: "reviewer",
  test: "tester",
  final: "ceo",
  done: null,
  error: null,
};

/** Ajan çıktısından karar işaretini çıkarır. */
export type Verdict = "ok" | "fix" | "fail" | "unknown";

export function parseVerdict(text: string): Verdict {
  const clean = (text || "").replace(/[*_`#>]/g, " ").toUpperCase();
  if (/KARAR\s*:\s*DUZELTME/.test(clean)) return "fix";
  if (/KARAR\s*:\s*(HATA|BASARISIZ)|DURUM\s*:\s*HATA/.test(clean)) return "fail";
  if (/KARAR\s*:\s*(ONAY|BASARILI)|DURUM\s*:\s*(TAMAM|BASARILI)/.test(clean)) {
    return "ok";
  }
  return "unknown";
}

/**
 * `docs/02-tasks.md` metninden tek tek uygulanacak görevleri çıkarır.
 *
 * Desteklenen biçimler:
 *   ### T1 — Başlık / ## 1. Başlık / - [ ] T1: Başlık / 1. Başlık
 */
export function parseTasks(markdown: string): string[] {
  const lines = (markdown || "").split("\n");

  // 1) Tercih edilen biçim: numaralı başlıklar (### T1 — ... / ## 1. ...).
  const heading = /^\s{0,3}#{2,6}\s+(?:T\s*(\d{1,3})|(\d{1,3})\s*[.)\-–—]?)\s*[:.\-–—]?\s*(.+)$/i;
  // 2) Alternatif: işaretli liste (- [ ] T1: ...) veya numaralı liste.
  const check = /^\s{0,3}[-*+]\s*\[[ xX]\]\s*(?:T\s*(\d{1,3})|(\d{1,3})\s*[.)\-–—]?)\s*[:.\-–—]?\s*(.+)$/i;
  const numbered = /^\s{0,3}(\d{1,3})[.)]\s+(.+)$/;

  const collect = (test: (line: string) => string | null): { index: number; title: string }[] => {
    const hits: { index: number; title: string }[] = [];
    lines.forEach((line, index) => {
      const title = test(line);
      if (title && title.trim().length > 2) {
        hits.push({ index, title: title.replace(/[*_`]/g, "").trim() });
      }
    });
    return hits;
  };

  let hits = collect((line) => {
    const match = line.match(heading);
    return match ? match[3] : null;
  });
  if (hits.length === 0) {
    hits = collect((line) => {
      const match = line.match(check);
      return match ? match[3] : null;
    });
  }
  if (hits.length === 0) {
    hits = collect((line) => {
      const match = line.match(numbered);
      return match ? match[2] : null;
    });
  }

  if (hits.length === 0) {
    const trimmed = (markdown || "").trim();
    return trimmed ? [trimmed.slice(0, 6_000)] : [];
  }

  // Başlık + altındaki ayrıntı satırlarını tek görev bloğu yap.
  const tasks: string[] = [];
  hits.forEach((hit, position) => {
    const next = hits[position + 1];
    const end = next ? next.index : lines.length;
    const body = lines.slice(hit.index, end).join("\n").replace(/\n{3,}/g, "\n\n").trim();
    if (body.length < 12) return;
    tasks.push(body.slice(0, 3_500));
  });

  if (tasks.length === 0) {
    const trimmed = (markdown || "").trim();
    return trimmed ? [trimmed.slice(0, 6_000)] : [];
  }
  // Aşırı uzun listelerde akışın kilitlenmemesi için üst sınır.
  return tasks.slice(0, 24);
}

/** Bir görev bloğundan kısa başlık çıkarır. */
export function taskTitle(task: string, index: number): string {
  const first = (task || "").split("\n").find((line) => line.trim().length > 0) || "";
  const clean = first
    .replace(/^\s{0,3}#{1,6}\s*/, "")
    .replace(/^\s{0,3}[-*+]\s*\[[ xX]\]\s*/, "")
    .replace(/^\s*\d{1,3}[.)]\s*/, "")
    .replace(/[*_`]/g, "")
    .trim();
  return clean.slice(0, 80) || t("Görev {0}", { 0: index + 1 });
}

/** Yeni bir şirket çalışması oluşturur. `page`, çalışmanın portal sayfasıdır. */
export function createCompanyRun(
  idea: string,
  cwd: string,
  page: string,
  maxIterations = 3,
): CompanyRun {
  const ts = Date.now() / 1000;
  return {
    id: uid(),
    idea: idea.trim(),
    cwd,
    page,
    stage: "ceo",
    status: "running",
    iteration: 1,
    maxIterations,
    taskIndex: 0,
    taskTotal: 0,
    tasks: [],
    taskTitle: "",
    startedAt: ts,
    updatedAt: ts,
    message: "CEO fikri inceliyor…",
    reports: {},
    retries: {},
    contextReset: true,
  };
}

/**
 * Bir şirket ajanının oturumunu sıfırlar: yeni kimlik verilir, ancak eski
 * transkript diskte kalır. Bir sonraki çalıştırmada `--resume` bulunamaz ve
 * Claude temiz bir bağlamla başlar. Devir notu docs/ altında korunur.
 */
export function resetCompanySession(session: Session): Session {
  return {
    ...session,
    id: uid(),
    status: "idle",
    started: false,
    unread: 0,
    lastPreview: "",
    lastRole: "",
    outputs: 0,
    lastActivity: Date.now() / 1000,
  };
}

export interface AdvanceOptions {
  /** PO planı bittiğinde dosyadan çıkarılan görev listesi. */
  tasks?: string[];
}

/** Bir ajanın çıktısına göre çalışmanın yeni durumunu üretir. */
export function nextCompanyState(
  run: CompanyRun,
  role: AgentRole,
  verdict: Verdict,
  text: string,
  options: AdvanceOptions = {},
): CompanyRun {
  const reports = { ...run.reports, [role]: (text || "").slice(0, 24_000) };
  const base: CompanyRun = {
    ...run,
    reports,
    updatedAt: Date.now() / 1000,
  };

  const total = run.taskTotal || run.tasks.length;
  const current = Math.min(run.taskIndex, Math.max(0, total - 1));
  const title = run.tasks[current] ? taskTitle(run.tasks[current], current) : run.taskTitle;

  /** Aynı görev için yazılım ekibine geri döner; sınır dolduysa sonraki göreve geçer. */
  const retry = (message: string): CompanyRun => {
    if (run.iteration < run.maxIterations) {
      return {
        ...base,
        stage: "dev",
        iteration: run.iteration + 1,
        message,
        retries: { ...run.retries, [role]: (run.retries[role] ?? 0) + 1 },
      };
    }
    // Israrla düzeltilemeyen görevde projeyi kilitleme: sıradaki göreve geç.
    return nextTask(base, t("Görev {0} düzeltilemedi; sıradaki göreve geçiliyor…", { 0: current + 1 }));
  };

  /** Testi geçen görevden sonra sıradakine geçer; görev kalmadıysa finale gider. */
  const nextTask = (state: CompanyRun, message?: string): CompanyRun => {
    const nextIndex = state.taskIndex + 1;
    if (nextIndex < (state.taskTotal || state.tasks.length)) {
      return {
        ...state,
        stage: "assign",
        taskIndex: nextIndex,
        iteration: 1,
        taskTitle: state.tasks[nextIndex]
          ? taskTitle(state.tasks[nextIndex], nextIndex)
          : "",
        message: message || t("Görev {0}/{1} ürün sahibinden alınıyor…", { 0: nextIndex + 1, 1: state.taskTotal }),
      };
    }
    return {
      ...state,
      stage: "final",
      message: t("Tüm görevler tamamlandı; CEO final raporunu hazırlıyor…"),
    };
  };

  switch (role) {
    case "ceo":
      if (run.stage === "final") {
        return {
          ...base,
          stage: "done",
          status: "done",
          message: t("Proje deploya hazır. Final raporu docs/06-final.md içinde."),
        };
      }
      if (verdict === "fail") {
        // Aşama korunur; "Sürdür" aynı ajanı yeniden çalıştırır.
        return { ...base, status: "error", message: t("CEO brifingi oluşturulamadı.") };
      }
      return { ...base, stage: "po", message: t("Ürün sahibi projeyi keşfediyor ve planı çıkarıyor…") };

    case "po": {
      if (verdict === "fail") {
        // Aşama korunur; "Sürdür" ürün sahibini yeniden çalıştırır.
        return {
          ...base,
          status: "error",
          message:
            run.stage === "assign"
              ? t("Ürün sahibi sıradaki görevi atayamadı.")
              : t("Ürün planı oluşturulamadı."),
        };
      }
      // Plan aşaması: görev listesi dosyadan okunmuş olarak gelir.
      if (run.stage === "po") {
        const tasks = options.tasks && options.tasks.length > 0 ? options.tasks : [];
        if (tasks.length === 0) {
          // Liste çıkarılamadıysa tek görev olarak devam et (akış kilitlenmesin).
          const fallback = (text || "").trim();
          const single = fallback ? [fallback.slice(0, 6_000)] : [];
          return single.length
            ? {
                ...base,
                stage: "assign",
                tasks: single,
                taskTotal: single.length,
                taskIndex: 0,
                iteration: 1,
                taskTitle: taskTitle(single[0], 0),
                message: t("Görev listesi tek adıma indirildi; yazılım ekibine veriliyor…"),
              }
            : {
                ...base,
                status: "error",
                message: t("Ürün sahibi görev listesi üretemedi."),
              };
        }
        return {
          ...base,
          stage: "assign",
          tasks,
          taskTotal: tasks.length,
          taskIndex: 0,
          iteration: 1,
          taskTitle: taskTitle(tasks[0], 0),
          message: t("{0} görev planlandı. Görev 1/{1} yazılım ekibine veriliyor…", { 0: tasks.length, 1: tasks.length }),
        };
      }
      // Atama aşaması: PO tek görevi netleştirdi, yazılım ekibi devralır.
      return {
        ...base,
        stage: "dev",
        iteration: 1,
        message: title
          ? t("Görev {0}/{1} geliştiriliyor: {2}", { 0: current + 1, 1: total, 2: title })
          : t("Görev {0}/{1} geliştiriliyor…", { 0: current + 1, 1: total }),
      };
    }

    case "dev":
      if (verdict === "fail") {
        return retry(t("Görev {0} hata verdi; yazılım ekibi düzeltiyor…", { 0: current + 1 }));
      }
      return {
        ...base,
        stage: "review",
        message: t("Görev {0}/{1} inceleniyor…", { 0: current + 1, 1: total }),
      };

    case "reviewer":
      if (verdict === "fix" || verdict === "fail") {
        return retry(t("İnceleme düzeltmesi yazılım ekibine gönderildi (görev {0})…", { 0: current + 1 }));
      }
      return {
        ...base,
        stage: "test",
        message: t("Görev {0}/{1} test ediliyor…", { 0: current + 1, 1: total }),
      };

    case "tester":
      if (verdict === "fail") {
        return retry(t("Test hatası yazılım ekibine gönderildi (görev {0})…", { 0: current + 1 }));
      }
      return nextTask(base, t("Görev {0}/{1} tamamlandı ve commit'lendi.", { 0: current + 1, 1: total }));

    default:
      return base;
  }
}

/** Ajan için görev istemini üretir. */
export function buildCompanyPrompt(role: AgentRole, run: CompanyRun): string {
  const header = `[DOT-COMPANY:${role}]`;
  const folder = run.cwd;
  const total = run.taskTotal || run.tasks.length;
  const index = Math.min(run.taskIndex, Math.max(0, total - 1));
  const currentTask = run.tasks[index] || "";
  const taskLabel = total > 0 ? t("Görev {0}/{1}", { 0: index + 1, 1: total }) : t("Görev");
  const handoff = companyHandoffPath(role);
  const common = `${agentLanguageDirective()}

Çalışma klasörü: ${folder}
Kullanıcıya soru sorma; makul varsayımlarla ilerle ve tamamen otomatik çalış.
Yalnızca bu çalışma klasöründe işlem yap. Raporlarını docs/ altına yaz.
Bu bir döngüdür: her turda yalnızca sana verilen tek göreve odaklan.
Kalıcı bilgi yalnızca docs/ altındaki dosyalardadır; sohbet geçmişine güvenme.
Tur başında varsa ${handoff} dosyasını oku; yoksa oluştur.
Tur sonunda ${handoff} dosyasını ÜZERİNE yaz (altına ekleme, en fazla 100 satır): bu turda yapılanlar, alınan kararlar, çalıştırma/test komutları, bilinen tuzaklar ve sonraki ajana not.`;

  const commitRule = t("Değişiklikleri görev sonunda commit'le:\n```bash\ngit add -A && git commit -m \"gorev-{0}: <kısa açıklama>\"\n```\nDepo yoksa önce `git init` çalıştır.", { 0: index + 1 });

  switch (role) {
    case "ceo":
      if (run.stage === "final") {
        return `${header}
Sen Dot Orkestraci şirket portalının CEO'sun. Tüm görevler tamamlandı.

Uygulama fikri:
"""
${run.idea}
"""

${common}

Görev:
1. docs/00-brief.md, docs/01-plan.md, docs/02-tasks.md, docs/03-dev-report.md, docs/04-review.md ve docs/05-test.md dosyalarını oku.
2. Projenin deploya hazır olup olmadığını değerlendir.
3. docs/06-final.md dosyasına şunları yaz: yönetici özeti, çalıştırma adımları, test sonuçları, git commit özeti, deploy notları, bilinen sınırlar ve öneriler.
4. Kök dizinde README.md yoksa kısa bir README oluştur.
5. Yanıtının son satırına aynen \`DURUM: TAMAM\` yaz.`;
      }
      return `${header}
Sen Dot Orkestraci şirket portalının CEO'sun. Kullanıcıyla iletişimden ve tüm işlerin organizasyonundan sorumlusun.

Uygulama fikri:
"""
${run.idea}
"""

${common}

Görev:
1. IDEA.md dosyasını oku.
2. Fikri netleştir: hedef kullanıcı, problem, MVP kapsamı, başarı kriterleri, riskler ve önerilen teknoloji yığını.
3. Bu brifingi docs/00-brief.md dosyasına yaz.
4. Kök dizinde CLAUDE.md yoksa kısa bir CLAUDE.md oluştur: teknoloji yığını, çalıştırma/test komutları, dizin haritası ve proje kuralları. Sonraki oturumlar bunu otomatik yükler.
5. İşi Ürün Sahibi'ne devretmeye hazır olduğunda yanıtının son satırına aynen \`KARAR: ONAY\` yaz.`;

    case "po":
      if (run.stage === "assign") {
        return `${header}
Sen Dot Orkestraci şirket portalının Ürün Sahibi'sin (Product Owner).

Uygulama fikri:
"""
${run.idea}
"""

${common}

Sıradaki görev (${taskLabel}):
"""
${currentTask || t("(görev metni bulunamadı; docs/02-tasks.md dosyasındaki sıradaki görevi kullan)")}
"""

Görev:
1. docs/01-plan.md ve docs/02-tasks.md dosyalarını oku. Projenin mevcut koduna ve önceki görevlerin sonucuna göz at.
2. Yalnızca yukarıdaki TEK görevi yazılım ekibine devret. Başka görevi bu turda verme.
3. Bu görevin kapsamını, dosya/teknoloji beklentisini ve kabul kriterlerini netleştirip docs/task-current.md dosyasına yaz.
4. Görev yazılım ekibi için hazırsa yanıtının son satırına aynen \`KARAR: ONAY\` yaz.`;
      }
      return `${header}
Sen Dot Orkestraci şirket portalının Ürün Sahibi'sin (Product Owner). Projeye tam hakim olmakla görevlisin.

Uygulama fikri:
"""
${run.idea}
"""

${common}

Görev:
1. IDEA.md ve docs/00-brief.md dosyalarını oku.
2. Projedeki bütün eksikleri bul, öğren ve keşfet. Benzer ürün/rakip araştırması yap; web erişimin varsa kullan, yoksa bilgi birikiminle ilerle.
3. docs/01-plan.md dosyasına ürün planını, özellik listesini, rakip analizini ve eksikleri yaz.
4. docs/02-tasks.md dosyasına yazılım ekibine devredilecek görevleri yaz. ÖNEMLİ:
   - Her görev ayrı bir başlık olsun ve \`### T1 — Kısa başlık\`, \`### T2 — ...\` biçiminde numaralansın.
   - Her görev KÜÇÜK ve tek turda bitecek büyüklükte olsun (tek özellik/tek ekran/tek uç nokta).
   - Her görevin altına "Kabul kriterleri" ve "Dokunulacak dosyalar" yaz.
   - En fazla 12 görev planla.
5. Plan hazır olduğunda yanıtının son satırına aynen \`KARAR: ONAY\` yaz.`;

    case "dev": {
      const feedback =
        run.iteration > 1
          ? t("\nÖnceki inceleme/test geri bildirimi (bu turda mutlaka gider):\n--- İnceleme ---\n{0}\n--- Test ---\n{1}\n", { 0: run.reports.reviewer?.slice(-5_000) || "(kayıt yok)", 1: run.reports.tester?.slice(-5_000) || "(kayıt yok)" })
          : "";
      return `${header}
Sen Dot Orkestraci şirket portalının yazılım ekibisin.

Uygulama fikri:
"""
${run.idea}
"""

${common}
${feedback}
Bu turdaki TEK görevin (${taskLabel}):
"""
${currentTask || t("(görev metni bulunamadı; docs/task-current.md dosyasını oku)")}
"""

Kurallar:
- Yalnızca bu görevi uygula. Sonraki görevlere geçme; onları PO sırayla verecek.
- Mevcut kodu bozma; küçük ve odaklı değişiklik yap.
- Unit testlerini yaz, güvenlik açıklarını değerlendir, self review yap.
- Unit testlerini çalıştır ve geçtiğinden emin ol. Gerekirse düzelt.
- docs/03-dev-report.md dosyasına bu görev için yapılanları, değişen dosyaları, test komutunu ve sonucu yaz. Dosya uzamasın: yalnızca son 2 görevin kaydını tut; daha eski bölümleri docs/archive/ altına taşı.
${commitRule}
- Her şey geçtiyse yanıtının son satırına aynen \`DURUM: BASARILI\` yaz. Geçmediyse \`DURUM: HATA\` yaz ve nedenini açıkla.`;
    }

    case "reviewer":
      return `${header}
Sen Dot Orkestraci şirket portalının bağımsız inceleme ekibisin.

Uygulama fikri:
"""
${run.idea}
"""

${common}

İncelenecek görev (${taskLabel}):
"""
${currentTask || t("(görev metni bulunamadı; docs/task-current.md dosyasını oku)")}
"""

Görev:
1. docs/task-current.md dosyasını, docs/03-dev-report.md içinden yalnızca bu göreve ait son bölümü ve son commit'i (\`git show --stat HEAD\`) incele. Dosya çok uzunsa tamamını okuma.
2. Yalnızca bu görevin kodu ve kabul kriterleriyle ilgilen. Güvenlik açıkları, hata yönetimi, test kapsamı ve kod kalitesini değerlendir.
3. Bulgularını docs/04-review.md dosyasına bu görev başlığıyla ekle. Düzeltmeyi sen yapma; net ve uygulanabilir geri bildirim ver.
4. Düzeltme gerekiyorsa yanıtının son satırına aynen \`KARAR: DUZELTME\` yaz.
5. Her şey temizse yanıtının son satırına aynen \`KARAR: ONAY\` yaz.`;

    case "tester":
      return `${header}
Sen Dot Orkestraci şirket portalının test ekibisin.

Uygulama fikri:
"""
${run.idea}
"""

${common}

Test edilecek görev (${taskLabel}):
"""
${currentTask || t("(görev metni bulunamadı; docs/task-current.md dosyasını oku)")}
"""

Görev:
1. docs/task-current.md dosyasını ve docs/03-dev-report.md içinden yalnızca bu göreve ait son bölümü oku. Dosya çok uzunsa tamamını okuma.
2. Yalnızca bu görevin çıktısını test et. Uygulamayı çalıştır; arayüz testi uygunsa arayüz testi yap, API testi mümkünse API testi yap. Gerekli otomatik testleri yazabilirsin.
3. docs/05-test.md dosyasına bu görev için test senaryolarını, çalıştırılan komutları, sonuçları ve bulunan hataları ekle.
4. Commit'in atıldığını doğrula (\`git log --oneline -1\`). Commit yoksa \`KARAR: DUZELTME\` yaz.
5. Her şey geçtiyse yanıtının son satırına aynen \`KARAR: BASARILI\` yaz. Hata varsa \`KARAR: HATA\` yaz ve hatayı açıkla.`;
  }
}

/**
 * Deploya hazır portala yazılan yeni bir isteği mevcut fikre ekler.
 *
 * Portal yeniden çalıştırıldığında CEO, Ürün Sahibi ve diğer ajanlar bu
 * birleşik metni görür; önceki istekler ve proje kapsamı kaybolmaz.
 */
export function appendCompanyRequest(idea: string, request: string): string {
  const base = (idea || "").trim();
  const extra = (request || "").trim();
  if (!extra) return base;
  const stamp = new Date().toLocaleString("tr-TR", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
  // İstemlerin sınırsız büyümesini önle: her iki parçayı da makul tut.
  const head = base.length > 6_000 ? `${base.slice(0, 6_000)}\n…` : base;
  const tail = extra.length > 6_000 ? `${extra.slice(0, 6_000)}\n…` : extra;
  return `${head}\n\n---\n## Yeni istek · ${stamp}\n${tail}`;
}

/** Yeni portal sayfası için fikirden kısa, benzersiz olmayan bir ad üretir. */
export function portalPageName(idea: string): string {
  const clean = (idea || "").replace(/\s+/g, " ").trim();
  return clean ? clean.slice(0, 32) : t("Şirket Portalı");
}

/** Yeni bir şirket ajan kartı üretir. */
export function companyAgentSession(
  role: AgentRole,
  pageId: string,
  cwd: string,
  model: string,
): Session {
  const meta = ROLE_META[role];
  const ts = Date.now() / 1000;
  return {
    id: uid(),
    name: meta.title,
    cwd,
    model,
    permissionMode: "bypassPermissions",
    accent: meta.accent,
    page: pageId,
    x: 48,
    y: 48,
    w: 416,
    h: 256,
    createdAt: ts,
    lastActivity: ts,
    status: "idle",
    started: false,
    unread: 0,
    lastPreview: "",
    lastRole: "",
    outputs: 0,
    pinned: false,
    agentRole: role,
    locked: true,
    terminal: false,
    terminalLog: [],
  };
}

function uid(): string {
  if (typeof crypto !== "undefined" && crypto.randomUUID) {
    return crypto.randomUUID();
  }
  return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    const v = c === "x" ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
}
