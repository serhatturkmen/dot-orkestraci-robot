# Güvenli otomatik güncelleme sistemi

Bu projede güncellemeler Tauri v2'nin resmî updater eklentisiyle yapılır. İstemci
GitHub'a doğrudan bağlanmaz; güncelleme manifestleri ve paketler bu depodaki
**public GitHub Release'lerden** gelir. Gizli proxy sunucuya gerek yoktur.

```
Tauri masaüstü uygulaması
        │  HTTPS  (platform + mimari + paket-türü)
        ▼
GitHub Releases (public) ← imzalı paketler + manifestler
```

## Bileşenler

| Dosya | Görev |
|---|---|
| `src-tauri/src/updater.rs` | Tauri updater'ı çağırır, platform doğrular, SHA-256'yı karşılaştırır, ilerleme olayı yayınlar. |
| `src-tauri/src/commands.rs` | `update_check` / `update_apply` komutlarını güvenli akışa yönlendirir. |
| `src-tauri/tauri.conf.json` | Updater uç noktası ve **public** imza anahtarı. Uç nokta `releases/latest/download/...` biçimindedir; böylece istemci her zaman en son kararlı sürümün manifestini görür. |
| `src-tauri/tauri.updater.conf.json` | Yalnızca release derlemesinde açılan `createUpdaterArtifacts`. |
| `.github/workflows/release.yml` | İmzalı Windows/Linux paketlerini derler ve bu depoya yükler. |
| `scripts/checksums.mjs` | `SHA256SUMS.txt` üretir. |
| `scripts/release.mjs` | Yerel imzalı yayın akışı (`--local`). |
| `src/App.tsx` | Açılışta/elle kontrol, indirme yüzdesi, kurulum ve yeniden başlatma. |

## Güvenlik zinciri

1. İstemci yalnızca **HTTPS** üzerinden güncelleme manifestini sorgular.
2. Manifest'teki `target` alanı istemcinin platformu/mimariyle karşılaştırılır.
3. `bundle` alanı, uygulamanın kurulduğu paket türüyle (`nsis` / `msi` / `appimage` / `deb`) eşleşmeli.
4. Paket, Tauri imzasıyla doğrulanır (`Update::download`). İmza doğrulanmadan baytlar Rust'a teslim edilmez.
5. İstemci, indirilen baytların SHA-256'sını manifest'teki değerle karşılaştırır. Uyuşmazsa kurulum yapılmaz.
6. `Update::install` imzayı bir kez daha doğrular ve kurulumu başlatır.
7. Windows'ta NSIS/MSI kurulumu uygulamayı kapatıp yeniden açar; Linux'ta kurulum sonrası uygulama yeniden başlatılır.

SHA-256 tek başına güven kaynağı değildir; dijital imzanın yerine geçmez.
İkisi birlikte kullanılır. `dangerousInsecureTransportProtocol`,
`dangerousAcceptInvalidCerts` gibi güvenlik açan ayarlar kullanılmaz.

## 1. İmzalama anahtarları

Bir kez üretin ve **private** anahtarı asla depoya/uygulamaya koymayın:

```bash
npm run tauri signer generate -- -w ~/.tauri/dot-orkestraci.key
```

Komut iki dosya oluşturur:

- `~/.tauri/dot-orkestraci.key` — private key (yalnızca sizin ve Actions secret'larının erişimi olmalı)
- `~/.tauri/dot-orkestraci.key.pub` — public key

Bu depoda anahtar çifti zaten üretildi ve **public** anahtar `src-tauri/tauri.conf.json`
dosyasındaki `plugins.updater.pubkey` alanına işlendi. CI, aynı anahtarın private
kısmıyla imzalama yapar. Anahtar parolasızdır; `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`
secret'ı tanımlanmamalıdır (tanımlıysa silin).

> Private key kaybolursa mevcut kullanıcılara yeni güncelleme yayınlayamazsınız.
> Anahtarı güvenli bir yerde (depo dışında) yedekleyin.

## 2. GitHub Actions Secrets

Depo → **Settings → Secrets and variables → Actions**:

| Ad | İçerik |
|---|---|
| `TAURI_SIGNING_PRIVATE_KEY` | Private key dosyasının **içeriği** (CI için içerik önerilir). |
| `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` | **Tanımlanmamalı.** Anahtar parolasızdır; tanımlıysa silin. |

Public repoda `contents: write` iznine sahip varsayılan `GITHUB_TOKEN`
zaten mevcut, ek token gerekmez.

### Windows kod imzalama (isteğe bağlı)

Tauri imzası güncelleme güvenliğini sağlar, ancak Windows'un
“bilinmeyen yayıncı” uyarısını **kaldırmaz**. Bu uyarı için ayrıca bir
Authenticode (kod imzalama) sertifikası gerekir. Sertifika alındığında
şu iki secret'ı ekleyin; CI otomatik olarak imzalar ve doğrular:

| Ad | İçerik |
|---|---|
| `WINDOWS_CERTIFICATE` | `.pfx` dosyasının **base64** içeriği (`[Convert]::ToBase64String([IO.File]::ReadAllBytes("cert.pfx"))`). |
| `WINDOWS_CERTIFICATE_PASSWORD` | PFX parolası. |

Secret'lar tanımlı değilse derleme imzasız sürer ve uyarı kalır; mevcut akış bozulmaz.

**Azure Trusted Signing** kullanmak isterseniz CI'ya `trusted-signing-cli`
kurup `bundle.windows.signCommand` ile imzalama yapılabilir. Bu yol Azure
aboneliği ve kurumsal doğrulama gerektirir.

## 3. Release hazırlama

1. Sürümü artırın:
   ```bash
   npm run version:bump 1.0.1
   ```
2. `src/releases.ts` içine sürüm notunu ekleyin.
3. Değişiklikleri commit edin.
4. Etiketi oluşturup push edin:
   ```bash
   npm run release
   ```
   Bu komut yalnızca `v1.0.1` etiketini push eder; CI paketleri üretir.

CI şunları yapar:

- Ubuntu'da `AppImage` + `deb`, Windows'ta `NSIS` + `MSI` derler.
- `TAURI_SIGNING_PRIVATE_KEY` ile her paket için `.sig` imzası üretir.
- Güncelleme manifest JSON dosyaları üretir (`update-<target>-<bundle>.json`).
- İndiriciler, imzalar, manifestler ve `SHA256SUMS.txt` tek bir GitHub Release'e yüklenir.

> **İlk sürüm notu:** `v1.0.0` bu projenin ilk herkese açık kararlı sürümüdür.
> Daha önce kurulmuş bir sürüm olmadığı için geçiş adımı gerekmez; sonraki
> sürümler (`v1.0.1` ve sonrası) otomatik güncellenir.

> **Önemli:** Yerel `npm run app:build` komutu imzalama anahtarı istemez.
> İmzalı güncelleme artefaktı üretmek için:
> ```bash
> TAURI_SIGNING_PRIVATE_KEY="$(cat ~/.tauri/dot-orkestraci.key)" \
> TAURI_SIGNING_PRIVATE_KEY_PASSWORD="..." \
> npm run tauri build -- --bundles appimage,deb \
>   --config src-tauri/tauri.updater.conf.json
> ```
>
> `npm run release -- --local` da imzalı derleme yapar; paketlerle birlikte
> `.sig` imzalarını, manifestleri ve `SHA256SUMS.txt` dosyasını yükler.
> `TAURI_SIGNING_PRIVATE_KEY` tanımlı değilse veya `.sig` üretilmezse release
> oluşturulmaz. Yerel mod yalnızca üzerinde çalıştığınız platformun paketlerini
> ürettiği için release'i varsayılan olarak **ön sürüm (prerelease)** işaretler;
> kararlı kanal bunu görmez. Kararlı yayın için `--stable` ekleyin, ancak
> eksik platform paketleri oluşacağından üretimde CI kullanın.

## 4. Uygulama tarafı

- Açılışta `updateAutoCheck` açıksa sessizce kontrol edilir.
- Sağ üstteki ↻ düğmesi elle kontrolü başlatır.
- Yeni sürüm varsa düğme yeşil indirme okuna döner.
- Tıklanınca paket indirilir; düğmede yüzde görünür.
- İmza + SHA-256 doğrulanır, kurulum yapılır ve uygulama yeniden başlar.
- Hatalar kısa bildirim olarak gösterilir; hiçbir doğrulama atlanmaz.
- Ayarlar → Güncelleme bölümünde açılışta kontrol seçeneği bulunur.

## 5. Test

### Gerçek release ile uçtan uca test

1. Bir test sürümü yayınlayın (`1.0.1` gibi) ve CI'nin yeşil olduğunu doğrulayın.
2. Release içinde şu dosyalar olmalı:
   - `..._amd64.AppImage`, `..._amd64.AppImage.sig`
   - `..._amd64.deb`, `..._amd64.deb.sig`
   - `..._x64-setup.exe`, `..._x64-setup.exe.sig`
   - `..._x64.msi`, `..._x64.msi.sig`
   - `update-windows-x86_64-nsis.json`, `update-windows-x86_64-msi.json`
   - `update-linux-x86_64-appimage.json`, `update-linux-x86_64-deb.json`
   - `SHA256SUMS.txt`
3. Kurulu uygulamada Ayarlar → Güncelleme bölümünü açın.
4. Sağ üstteki ↻ düğmesine basın; yeni sürüm görünmeli.
5. İndirme okuna basın; yüzde ilerlemeli, kurulum sonrası uygulama açılmalı.

## 6. Sizden gereken bilgiler

Bu depoda imzalama anahtarı hazırdır; sizden beklenenler:

- GitHub Actions Secrets: yalnızca `TAURI_SIGNING_PRIVATE_KEY` tanımlı olmalı.
  `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` **tanımlanmamalı** (anahtar parolasız).
- Private key dosyasını depo dışında güvenli bir yerde yedekleyin; kaybolursa
  mevcut kullanıcılara güncelleme yayınlanamaz.
