<div align="center">

<img src="assets/logo.svg" alt="Dot Orkestraci Robot" width="96" height="96">

# Dot Orkestraci Robot

**Claude Code oturumlarını tek bir kart panosundan yönet.**

Her oturum bir kart: sürükle, boyutlandır, sohbeti aç, izinleri onayla.

[![Sürüm](https://img.shields.io/github/v/release/serhatturkmen/dot-orkestraci-robot?label=s%C3%BCr%C3%BCm&color=8b5cf6)](https://github.com/serhatturkmen/dot-orkestraci-robot/releases/latest)
![Platform](https://img.shields.io/badge/platform-Windows%20%7C%20Linux-475569)
[![Lisans](https://img.shields.io/badge/lisans-MIT-22c55e)](LICENSE)
![Tauri](https://img.shields.io/badge/Tauri-2-24C8DB)
![React](https://img.shields.io/badge/React-19-61DAFB)
![Rust](https://img.shields.io/badge/Rust-stable-000000)

</div>

<p align="center">
  <img src="docs/screenshots/readme-02-main-board.jpg" alt="Kart panosu" width="100%"><br>
  <sub>Kart panosu: her Claude Code oturumu bir kart; durumu, klasörü ve son çıktısı bir bakışta görünür.</sub>
</p>

<table>
  <tr>
    <td width="50%"><img src="docs/screenshots/readme-03-onay-paneli.jpg" alt="Sohbet içi onay paneli"></td>
    <td width="50%"><img src="docs/screenshots/readme-04-sirket-portali.jpg" alt="Şirket portalı"></td>
  </tr>
  <tr>
    <td align="center"><sub>Sohbet içi onay paneli: izinler yazı kutusunun üstünde sorulur</sub></td>
    <td align="center"><sub>Şirket portalı: 5 ekip sırayla çalışır</sub></td>
  </tr>
</table>

## Özellikler

**Pano**
- 🗂️ **Kart panosu**: kartlar sürüklenir, köşesinden boyutlandırılır; konum ve boyut kalıcıdır.
- 📑 **Sayfalar**: sınırsız sekme, her biri kendi kartlarıyla ayrı bir ana sayfa.
- ⚡ **Hızlı başlatma**: alttaki kutuya yaz, Enter'a bas; yeni oturum kartı açılır ve mesaj gönderilir.
- 📥 **İçe aktarma**: `~/.claude/projects` altındaki mevcut oturumlar panoya eklenir.

**Sohbet**
- 💬 **Gerçek `claude` süreci**: mesajlar `claude -p … --output-format stream-json` ile çalışır; geçmiş yüklenir, oturumun modeli değiştirilebilir.
- 🔐 **Sohbet içi onay paneli**: araç izinleri ve seçenekli sorular açılır pencere değil, yazı kutusunun üstündeki panelde sorulur. Yanlışlıkla reddedilmez, sohbet geçmişine yazılmaz.
- 🔎 **Komut etkinliği**: Claude'un çalıştırdığı komutlar terminaldeki gibi `⚙ Bash · npm test` olarak görünür.
- ⌨️ **Eğik çizgi komutları** (`/model`, `/compact`, `/cost`, …) ve klavye kısayolları.

**Otomasyon**
- 🏢 **Şirket portalı**: bir uygulama fikri ver; CEO, Ürün Sahibi, Yazılım, İnceleme ve Test ekipleri sırayla çalışıp deploya hazır rapor çıkarsın.
- 🖥️ **Terminal kartı**: komut çalıştıran, çıktıyı kartta saklayan kart.
- 🔌 **Farklı sağlayıcılar**: `ANTHROPIC_BASE_URL` uyumlu proxy veya API ile çalışır.

**Güvenlik ve bakım**
- 🛡️ API belirteçleri işletim sisteminin parola deposunda saklanır; arayüz sıkı bir CSP ile çalışır.
- 🔄 **İmzalı otomatik güncelleme**: Tauri imzası ve SHA-256 ile doğrulanır; istemci hiçbir token taşımaz.
- 🌍 6 dilde arayüz (Türkçe, İngilizce, Almanca, İspanyolca, Fransızca, Rusça), koyu ve açık tema.

## Kurulum

Hazır paketler [Releases](https://github.com/serhatturkmen/dot-orkestraci-robot/releases/latest) sayfasındadır.

| Platform | Dosya |
|---|---|
| Windows (önerilen) | `Dot.Orkestraci.Robot_<sürüm>_x64-setup.exe` |
| Windows (kurumsal) | `Dot.Orkestraci.Robot_<sürüm>_x64_en-US.msi` |
| Debian / Ubuntu | `Dot.Orkestraci.Robot_<sürüm>_amd64.deb` |
| Diğer Linux | `Dot.Orkestraci.Robot_<sürüm>_amd64.AppImage` |

Her sürümde indirdiğin dosyayı doğrulamak için `SHA256SUMS.txt` bulunur. Paketler kod imzalı değilse Windows SmartScreen uyarı verebilir: **Ek bilgi → Yine de çalıştır**.

```bash
# Debian / Ubuntu
sudo apt install "./Dot.Orkestraci.Robot_<sürüm>_amd64.deb"
```

## İlk çalıştırma

1. [Claude Code](https://claude.com/claude-code) kurulu ve giriş yapılmış olmalı (`claude` → `/login`). Kurulu değilse uygulama ilk açılışta sessizce kurar.
   Alternatif olarak Ayarlar → **Sağlayıcı** sekmesinden bir API adresi ve belirteç girebilirsin.
2. **Yeni Oturum** ile bir klasör seç ve mesaj yaz.

## Kaynaktan çalıştırma

Node.js ≥ 20, Rust (stable) ve Linux'ta WebKitGTK geliştirme paketleri gerekir.

```bash
npm install
npm run app        # geliştirme modu (Vite + Rust)
npm test           # testler
npm run app:build  # paketleme
```

## Belgeler

- 📘 [Kullanım ve teknik kılavuz](docs/kilavuz.md): izin akışı, sağlayıcı ayarları, şirket portalı, kısayollar, sorun giderme
- 🔄 [Güncelleme sistemi](docs/updates.md): imzalama, release akışı, güvenlik zinciri

## Katkı

`master` dalına doğrudan push kapalıdır. Depoyu fork'layıp bir pull request aç; CI kontrolleri geçtikten ve depo sahibi (@serhatturkmen) onayladıktan sonra birleştirilir. Yeni sürümleri de yalnızca depo sahibi yayınlar.

## Lisans

[MIT Lisansı](LICENSE): açık kaynak; kullanması, değiştirmesi ve dağıtması serbesttir.
