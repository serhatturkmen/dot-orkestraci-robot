/** Claude Code eğik çizgi komutları (input başında "/" yazılınca önerilir). */
export interface SlashCommand {
  name: string;
  args?: string;
  description: string;
}

export const SLASH_COMMANDS: SlashCommand[] = [
  { name: "/help", description: "Kullanılabilir komutları ve kısayolları göster" },
  { name: "/clear", description: "Sohbet geçmişini temizle ve bağlamı sıfırla" },
  { name: "/compact", args: "[talimat]", description: "Geçmişi özetleyerek bağlamı küçült" },
  { name: "/context", description: "Bağlam penceresinin doluluk durumunu göster" },
  { name: "/cost", description: "Bu oturumun token ve maliyet dökümü" },
  { name: "/usage", description: "Kalan kullanım ve limit bilgisi" },
  { name: "/model", args: "[model]", description: "Oturumun modelini değiştir" },
  { name: "/status", description: "Oturum, model ve bağlantı durumu" },
  { name: "/statusline", description: "Durum çubuğunu yapılandır" },
  { name: "/permissions", description: "İzin kurallarını görüntüle ve düzenle" },
  { name: "/config", description: "Ayarları aç (tema, model, izinler)" },
  { name: "/init", description: "Proje için CLAUDE.md oluştur" },
  { name: "/memory", description: "CLAUDE.md hafıza dosyalarını düzenle" },
  { name: "/add-dir", args: "<yol>", description: "Ek bir çalışma klasörü ekle" },
  { name: "/agents", description: "Alt ajanları yönet" },
  { name: "/mcp", description: "MCP sunucularını listele ve yönet" },
  { name: "/hooks", description: "Kanca (hook) yapılandırması" },
  { name: "/ide", description: "IDE bağlantısını yönet" },
  { name: "/todos", description: "Yapılacaklar listesini göster" },
  { name: "/resume", description: "Önceki bir oturuma dön" },
  { name: "/rewind", description: "Son değişiklikleri geri al" },
  { name: "/export", description: "Sohbeti dosyaya aktar" },
  { name: "/review", description: "Değişiklikleri kod incelemesinden geçir" },
  { name: "/pr-comments", description: "Pull request yorumlarını getir" },
  { name: "/release-notes", description: "Sürüm notlarını göster" },
  { name: "/terminal-setup", description: "Terminal kısayollarını kur" },
  { name: "/vim", description: "Vim düzenleme modunu aç/kapat" },
  { name: "/doctor", description: "Kurulumu ve bağımlılıkları denetle" },
  { name: "/bug", description: "Hata bildirimi hazırla" },
  { name: "/login", description: "Hesaba giriş yap" },
  { name: "/logout", description: "Hesaptan çıkış yap" },
  { name: "/exit", description: "Oturumu kapat" },
];

const MAX_RESULTS = 8;

export interface SlashMatch {
  command: SlashCommand;
  /** Komutun tamamı (argüman yoksa adı). */
  value: string;
}

/**
 * Draft "/" ile başlıyorsa ve henüz boşluk yoksa eşleşen komutları döner.
 * Aksi hâlde `null` (menü gösterilmez).
 */
export function matchSlash(draft: string): SlashMatch[] | null {
  if (!draft.startsWith("/")) return null;
  if (/\s/.test(draft)) return null;
  const query = draft.slice(1).toLowerCase();

  const matches = SLASH_COMMANDS.filter((command) =>
    command.name.slice(1).toLowerCase().startsWith(query),
  ).slice(0, MAX_RESULTS);

  // Sorgu bir komutun aynısıysa ve başka eşleşme yoksa menüyü kapat.
  if (matches.length === 1 && matches[0].name === draft) return null;

  return matches.map((command) => ({ command, value: command.name }));
}

/** Seçilen komutu draft'a uygular (argüman gerekiyorsa boşluk bırakır). */
export function applySlash(command: SlashCommand): string {
  return command.args ? `${command.name} ` : `${command.name} `;
}
