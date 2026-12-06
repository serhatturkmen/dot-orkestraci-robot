import type { BoardPage, PageTheme, Persisted } from "./types";
import { PAGE_THEMES } from "./types";

/** Sırayla dağıtılacak tema listesi. */
export const THEME_ORDER: PageTheme[] = PAGE_THEMES.map((item) => item.id);

/** Kullanılmayan ilk temayı seçer; tümü kullanıldıysa sırayla devam eder. */
export function nextPageTheme(pages: BoardPage[]): PageTheme {
  const used = new Set(pages.map((page) => page.theme));
  const free = THEME_ORDER.find((theme) => !used.has(theme));
  return free ?? THEME_ORDER[pages.length % THEME_ORDER.length];
}

/** Yeni sayfa kimliği üretir (ör. p-m8x2k-4f9a). */
export function newPageId(): string {
  return `p-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
}

/** Sıradaki sayfa adı: "Sayfa N". */
export function nextPageName(names: string[]): string {
  let index = names.length + 1;
  const taken = new Set(names);
  while (taken.has(`Sayfa ${index}`)) index += 1;
  return `Sayfa ${index}`;
}

/**
 * Eski (sayfasız) durum dosyalarını sayfalı yapıya taşır.
 * Sayfa listesi yoksa tek sayfa oluşturur ve kartları ona bağlar.
 */
export function normalizePages(state: Persisted): Persisted {
  const pages = Array.isArray(state.pages) ? state.pages.filter((page) => page && page.id) : [];
  const list: BoardPage[] =
    pages.length > 0
      ? pages.map((page, index) => ({
          ...page,
          kind:
            page.kind === "company"
              ? "company"
              : page.kind === "release"
                ? "release"
                : "board",
          theme: THEME_ORDER.includes(page.theme) ? page.theme : THEME_ORDER[index % THEME_ORDER.length],
        }))
      : [
          {
            id: newPageId(),
            name: "Sayfa 1",
            theme: "violet",
            kind: "board",
            createdAt: Date.now() / 1000,
          },
        ];

  const ids = new Set(list.map((page) => page.id));
  const fallback = list[0].id;

  const sessions = (Array.isArray(state.sessions) ? state.sessions : []).map((session) => {
    const base = ids.has(session.page) ? session : { ...session, page: fallback };
    return {
      ...base,
      agentRole: typeof base.agentRole === "string" ? base.agentRole : "",
      locked: Boolean(base.locked),
      terminal: Boolean(base.terminal),
      terminalLog: Array.isArray(base.terminalLog) ? base.terminalLog : [],
    };
  });

  const activePage = ids.has(state.activePage) ? state.activePage : fallback;

  return { ...state, pages: list, sessions, activePage };
}
