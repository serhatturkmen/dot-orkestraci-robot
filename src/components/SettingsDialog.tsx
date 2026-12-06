import { useEffect, useRef, useState } from "react";
import { open } from "@tauri-apps/plugin-dialog";

import { APP_VERSION, IS_TAURI, PERMISSION_MODES, api, fmtInt } from "../api";
import { resolveProviderMode, type ProviderMode } from "../provider";
import type { Settings, SpeechCatalog } from "../types";
import { Modal } from "./Modal";
import { IconFolder, IconSpark } from "./Icons";
import { LANGUAGES, isLanguage, setLanguage, t, type Language } from "../i18n";


interface SettingsDialogProps {
  settings: Settings;
  onClose: () => void;
  onSave: (settings: Settings) => void;
}

type Tab = "general" | "provider" | "sessions" | "usage" | "update" | "about";

const TABS: { id: Tab; label: string }[] = [
  { id: "general", label: "Genel" },
  { id: "provider", label: "Sağlayıcı" },
  { id: "sessions", label: "Oturumlar" },
  { id: "usage", label: "Kullanım" },
  { id: "update", label: "Güncelleme" },
  { id: "about", label: "Hakkında" },
];

/** Claude Code sürecine aktarılan sağlayıcı değişkenleri. */
const ENV = {
  baseUrl: "ANTHROPIC_BASE_URL",
  token: "ANTHROPIC_AUTH_TOKEN",
  apiKey: "ANTHROPIC_API_KEY",
  model: "ANTHROPIC_MODEL",
  opus: "ANTHROPIC_DEFAULT_OPUS_MODEL",
  sonnet: "ANTHROPIC_DEFAULT_SONNET_MODEL",
  haiku: "ANTHROPIC_DEFAULT_HAIKU_MODEL",
  subagent: "CLAUDE_CODE_SUBAGENT_MODEL",
  noTraffic: "CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC",
} as const;

const PROVIDER_KEYS: string[] = [
  ENV.baseUrl,
  ENV.token,
  ENV.apiKey,
  ENV.model,
  ENV.opus,
  ENV.sonnet,
  ENV.haiku,
  ENV.subagent,
];

const MODEL_FIELDS: { key: string; label: string; placeholder: string }[] = [
  { key: ENV.model, label: "Ana model", placeholder: "ANTHROPIC_MODEL — örn. glm-5.3" },
  { key: ENV.opus, label: "Opus modeli", placeholder: "ANTHROPIC_DEFAULT_OPUS_MODEL" },
  { key: ENV.sonnet, label: "Sonnet modeli", placeholder: "ANTHROPIC_DEFAULT_SONNET_MODEL" },
  { key: ENV.haiku, label: "Haiku modeli", placeholder: "ANTHROPIC_DEFAULT_HAIKU_MODEL" },
  { key: ENV.subagent, label: "Alt ajan modeli", placeholder: "CLAUDE_CODE_SUBAGENT_MODEL" },
];

/** API anahtarı/parola gibi görünen ortam değişkenleri maskelenir. */
const SECRET_KEY_RE = /(KEY|TOKEN|SECRET|PASSWORD|PASSWD|CREDENTIAL)/i;

function maskEnv(env: Record<string, string>): Record<string, string> {
  const masked: Record<string, string> = {};
  for (const [key, value] of Object.entries(env)) {
    masked[key] = SECRET_KEY_RE.test(key) && value ? "••••••••" : value;
  }
  return masked;
}

function envJson(env: Record<string, string>, masked: boolean): string {
  return JSON.stringify(masked ? maskEnv(env) : env, null, 2);
}

function withCurrent(options: string[], current: string): string[] {
  const list = [...options];
  if (current && !list.includes(current)) list.unshift(current);
  return list;
}

export function SettingsDialog({ settings, onClose, onSave }: SettingsDialogProps) {
  // Dil seçimi hemen uygulanır; vazgeçilirse açılıştaki dile dönülür.
  const originalLanguage = isLanguage(settings.language) ? settings.language : "tr";
  const cancel = () => {
    setLanguage(originalLanguage);
    onClose();
  };
  // Eski kayıtlarda `providerMode` yoktur; ortam değişkenlerinden çıkarılır.
  const initialMode = resolveProviderMode(settings);
  const [draft, setDraft] = useState<Settings>({
    ...settings,
    // Geliştirici git modu kaldırıldı; eski kayıtlar güvenli moda taşınır.
    updateMode: settings.updateMode === "git" ? "release" : settings.updateMode,
    providerMode: initialMode,
    speechVoice: settings.speechVoice || "deniz",
    speechModel: settings.speechModel || "voxcpm2",
  });
  const [tab, setTab] = useState<Tab>("general");
  const [providerMode, setProviderMode] = useState<ProviderMode>(initialMode);
  const [probe, setProbe] = useState("");
  const [installing, setInstalling] = useState(false);
  const [claudeProbe, setClaudeProbe] = useState<{
    installed: boolean;
    path: string;
    version: string;
    error: string;
    busy: boolean;
  }>({ installed: false, path: "", version: "", error: "", busy: false });
  const [envText, setEnvText] = useState(() => envJson(settings.envExtra || {}, true));
  const [envError, setEnvError] = useState("");
  const [showEnvSecrets, setShowEnvSecrets] = useState(false);
  const [showToken, setShowToken] = useState(false);
  const [modelOptions, setModelOptions] = useState<string[]>([]);
  const [modelsBusy, setModelsBusy] = useState(false);
  const [modelsError, setModelsError] = useState("");
  const [speechCatalog, setSpeechCatalog] = useState<SpeechCatalog | null>(null);
  const [speechBusy, setSpeechBusy] = useState(false);
  const [speechError, setSpeechError] = useState("");
  const [updateBusy, setUpdateBusy] = useState<"" | "check" | "apply">("");
  const [updateNote, setUpdateNote] = useState("");
  const [updateError, setUpdateError] = useState("");
  /** Kurulum tamamlandıktan sonra yeniden başlatma düğmesi gösterilsin mi? */
  const [updateRestart, setUpdateRestart] = useState(false);

  const claudeChecked = useRef(false);
  const lastModelsKey = useRef("");
  const lastSpeechKey = useRef("");

  const envValue = (key: string) => draft.envExtra[key] ?? "";
  const baseValue = envValue(ENV.baseUrl);
  const tokenValue = envValue(ENV.token);
  const apiKeyValue = envValue(ENV.apiKey);
  const hasToken = Boolean(tokenValue.trim() || apiKeyValue.trim());
  const hasProvider = Boolean(hasToken && (providerMode !== "custom" || baseValue.trim()));
  const canFetchModels = providerMode !== "login" && hasProvider;

  const patch = <K extends keyof Settings>(key: K, value: Settings[K]) => {
    setDraft((prev) => ({ ...prev, [key]: value }));
  };

  const applyEnv = (mutate: (env: Record<string, string>) => void) => {
    const next = { ...draft.envExtra };
    mutate(next);
    setDraft((prev) => ({ ...prev, envExtra: next }));
    setEnvText(envJson(next, !showEnvSecrets));
    setEnvError("");
  };

  const setEnv = (key: string, value: string) => {
    applyEnv((env) => {
      if (value.trim() === "") delete env[key];
      else env[key] = value;
    });
  };

  const applyPreset = (preset: ProviderMode) => {
    setProviderMode(preset);
    patch("providerMode", preset);
    applyEnv((env) => {
      // Hazır ayar yalnızca sağlayıcı değişkenlerini temizler. Özel sağlayıcı
      // için varsayılan adres/model yazılmaz; kullanıcı kendisi girer.
      for (const key of PROVIDER_KEYS) delete env[key];
    });
    setModelOptions([]);
    setModelsError("");
  };

  const parseEnv = (text: string): Record<string, string> | null => {
    try {
      const parsed = JSON.parse(text.trim() || "{}");
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
      const out: Record<string, string> = {};
      for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
        out[key] = String(value);
      }
      return out;
    } catch {
      return null;
    }
  };

  const toggleEnvSecrets = () => {
    const next = !showEnvSecrets;
    setShowEnvSecrets(next);
    setEnvText(envJson(draft.envExtra, !next));
    setEnvError("");
  };

  const submit = () => {
    if (showEnvSecrets) {
      const parsed = parseEnv(envText);
      if (!parsed) {
        setEnvError(t("Geçersiz JSON — düzeltmeden kaydedilemez."));
        return;
      }
      onSave({ ...draft, providerMode, envExtra: parsed });
      return;
    }
    // Maskeli görünümde gizli değerler korunur; gerçek değerler `draft` içinde.
    onSave({ ...draft, providerMode });
  };

  /** Elle güncelleme adımları: denetle veya indir+kur (GitHub Releases). */
  const runUpdateStep = async (step: "check" | "apply") => {
    if (updateBusy) return;
    setUpdateBusy(step);
    setUpdateError("");
    setUpdateRestart(false);
    setUpdateNote(step === "check" ? "Denetleniyor…" : "Paket indirilip kuruluyor…");
    try {
      if (step === "check") {
        const result = await api.updateCheck(draft);
        if (result.error) {
          setUpdateNote("");
          setUpdateError(result.error);
          return;
        }
        const sha = result.sha256 ? `\nSHA-256: ${result.sha256.slice(0, 16)}…` : "";
        const target = result.target ? ` · ${result.target}` : "";
        setUpdateNote(
          result.available
            ? t("Yeni sürüm hazır: {0} → {1}{2}.{3}\n\n{4}", { 0: result.currentVersion, 1: result.latestVersion, 2: target, 3: sha, 4: result.notes })
            : t("Uygulama güncel (sürüm {0}).", { 0: result.currentVersion }),
        );
      } else {
        const note = await api.updateApply(draft);
        setUpdateNote(note);
        // Windows'ta kurulum uygulamayı kendi kapatır; bu düğme zararsızdır.
        setUpdateRestart(true);
      }
    } catch (err) {
      setUpdateNote("");
      setUpdateError(String(err));
    } finally {
      setUpdateBusy("");
    }
  };

  const pickFolder = async () => {
    const label = t("Varsayılan çalışma klasörü");
    if (!IS_TAURI) {
      const typed = window.prompt(label, draft.defaultCwd || "/home/");
      if (typed) patch("defaultCwd", typed);
      return;
    }
    try {
      const picked = await open({
        directory: true,
        multiple: false,
        title: label,
        defaultPath: draft.defaultCwd || undefined,
      });
      if (typeof picked === "string") patch("defaultCwd", picked);
    } catch (err) {
      console.warn(err);
    }
  };

  const testClaude = async () => {
    setClaudeProbe((prev) => ({ ...prev, busy: true, error: "" }));
    setProbe(t("sınanıyor…"));
    try {
      const installed = await api.claudeInstalled(draft);
      if (!installed) {
        setProbe(t("Claude Code bulunamadı."));
        setClaudeProbe({
          installed: false,
          path: "",
          version: "",
          error: t("Claude Code bulunamadı."),
          busy: false,
        });
        return;
      }
      const bin = await api.resolveClaude(draft);
      const version = await api.claudeVersion(draft);
      setProbe(version);
      setClaudeProbe({
        installed: true,
        path: bin,
        version,
        error: "",
        busy: false,
      });
    } catch (err) {
      const message = `hata: ${String(err)}`;
      setProbe(message);
      setClaudeProbe((prev) => ({ ...prev, error: message, busy: false }));
    }
  };

  /** Claude Code eksikse sessiz kurulumu elle tetikler. */
  const installClaude = async () => {
    setInstalling(true);
    setProbe(t("kuruluyor… ilk seferde birkaç dakika sürebilir."));
    try {
      const message = await api.ensureClaude(draft);
      setProbe(message);
      await testClaude();
    } catch (err) {
      const message = t("kurulamadı: {0}", { 0: String(err) });
      setProbe(message);
      setClaudeProbe((prev) => ({ ...prev, error: message }));
    } finally {
      setInstalling(false);
    }
  };

  const fetchModels = async () => {
    if (modelsBusy || !canFetchModels) return;
    setModelsBusy(true);
    setModelsError("");
    try {
      const result = await api.providerModels({ ...draft, providerMode });
      setModelOptions(result.models);
      if (result.error) setModelsError(result.error);
      else if (result.models.length === 0) setModelsError(t("Sağlayıcı model listesi döndürmedi."));
    } catch (err) {
      setModelsError(String(err));
    } finally {
      setModelsBusy(false);
    }
  };

  const refreshSpeech = async () => {
    if (speechBusy) return;
    setSpeechBusy(true);
    setSpeechError("");
    try {
      const result = await api.speechCatalog({ ...draft, providerMode });
      setSpeechCatalog(result);
      if (result.error) setSpeechError(result.error);
    } catch (err) {
      setSpeechCatalog(null);
      setSpeechError(String(err));
    } finally {
      setSpeechBusy(false);
    }
  };

  // Claude Code durumunu ilk açılışta bir kez yokla.
  useEffect(() => {
    if (claudeChecked.current) return;
    claudeChecked.current = true;
    void testClaude();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Sağlayıcı sekmesinde adres + anahtar varsa modelleri otomatik getir.
  const modelsKey = `${providerMode}\u0000${baseValue}\u0000${tokenValue}\u0000${apiKeyValue}`;
  useEffect(() => {
    if (tab !== "provider" || !canFetchModels) return;
    if (lastModelsKey.current === modelsKey) return;
    lastModelsKey.current = modelsKey;
    const timer = window.setTimeout(() => {
      void fetchModels();
    }, 450);
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab, modelsKey, canFetchModels]);

  // Genel sekmesinde seslendirme kataloğunu sağlayıcıdan oku.
  const speechKey = `${providerMode}\u0000${baseValue}\u0000${tokenValue}\u0000${apiKeyValue}`;
  useEffect(() => {
    if (tab !== "general" || !hasProvider) return;
    if (lastSpeechKey.current === speechKey) return;
    lastSpeechKey.current = speechKey;
    void refreshSpeech();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab, speechKey, hasProvider]);

  const modelChoices = (current: string) =>
    modelOptions.length > 0 ? withCurrent(modelOptions, current) : [];
  const speechModelChoices =
    (speechCatalog?.models?.length ?? 0) > 0
      ? withCurrent(speechCatalog?.models ?? [], draft.speechModel || "voxcpm2")
      : [];
  const voiceChoices = (() => {
    const list = (speechCatalog?.voices ?? []).map((voice) => ({
      value: voice.id,
      label: voice.label,
    }));
    if (draft.speechVoice && !list.some((voice) => voice.value === draft.speechVoice)) {
      list.unshift({ value: draft.speechVoice, label: t("{0} (kayıtlı)", { 0: draft.speechVoice }) });
    }
    return list;
  })();

  return (
    <Modal
      title={t("Ayarlar")}
      subtitle="Uygulama, sağlayıcı ve kullanım tercihleri"
      onClose={cancel}
      width={780}
      height={700}
      footer={
        <>
          <button className="ghost-btn lg" onClick={cancel}>
            {" "}{t("Vazgeç")}{" "}</button>
          <button className="primary-btn" onClick={submit}>
            {" "}{t("Kaydet")}{" "}</button>
        </>
      }
    >
      <div className="settings">
        <nav className="settings-tabs">
          {TABS.map((item) => (
            <button
              key={item.id}
              className={`settings-tab ${tab === item.id ? "active" : ""}`}
              onClick={() => setTab(item.id)}
            >
              {t(item.label)}
            </button>
          ))}
        </nav>

        <div className="settings-pane">
          {tab === "general" ? (
            <>
              <section className="settings-section">
                <h4>Claude Code</h4>
                <div className="claude-status">
                  <div className="claude-status-row">
                    <span className="claude-status-label">{t("Durum")}</span>
                    {claudeProbe.busy ? (
                      <span className="claude-status-muted">{t("sınanıyor…")}</span>
                    ) : claudeProbe.installed ? (
                      <span className="claude-status-ok">{t("Kurulu")}</span>
                    ) : (
                      <span className="claude-status-missing">{t("Bulunamadı")}</span>
                    )}
                  </div>
                  {claudeProbe.path ? (
                    <div className="claude-path mono" title={claudeProbe.path}>
                      {claudeProbe.path}
                    </div>
                  ) : null}
                  {claudeProbe.installed && claudeProbe.version ? (
                    <div className="claude-version">
                      <IconSpark size={12} />
                      <span className="mono">{claudeProbe.version}</span>
                    </div>
                  ) : null}
                  {claudeProbe.error ? (
                    <div className="field-hint error">{claudeProbe.error}</div>
                  ) : null}
                </div>
                <div className="input-row">
                  <button
                    className="secondary-btn"
                    onClick={testClaude}
                    type="button"
                    disabled={claudeProbe.busy || installing}
                  >
                    {claudeProbe.busy ? t("Sınanıyor…") : t("Sına")}
                  </button>
                  <button
                    className="secondary-btn"
                    onClick={installClaude}
                    type="button"
                    disabled={installing}
                  >
                    {installing ? t("Kuruluyor…") : t("Kur / Onar")}
                  </button>
                </div>
                <span className="field-hint">
                  {" "}{t("Claude Code otomatik bulunur; eksikse “Kur / Onar” ile sessizce kurulur.")}{" "}</span>
                <label className="field">
                  <span className="field-label">{t("Transkript klasörü")}</span>
                  <input
                    className="input mono"
                    value={draft.projectsDir}
                    onChange={(event) => patch("projectsDir", event.target.value)}
                    placeholder="~/.claude/projects"
                  />
                </label>
              </section>

              <section className="settings-section">
                <h4>{t("Görünüm")}</h4>
                <label className="field">
                  <span className="field-label">{t("Varsayılan çalışma klasörü")}</span>
                  <div className="input-row">
                    <input
                      className="input mono"
                      value={draft.defaultCwd}
                      onChange={(event) => patch("defaultCwd", event.target.value)}
                      placeholder={t("Ev dizini")}
                    />
                    <button className="secondary-btn" onClick={pickFolder} type="button">
                      <IconFolder size={14} />
                      {" "}{t("Seç")}{" "}</button>
                  </div>
                </label>
                <label className="field">
                  <span className="field-label">{t("Dil")}</span>
                  <select
                    className="input"
                    value={draft.language || "tr"}
                    onChange={(event) => {
                      const language = event.target.value as Language;
                      setLanguage(language);
                      patch("language", language);
                    }}
                  >
                    {LANGUAGES.map((language) => (
                      <option key={language.id} value={language.id}>
                        {language.label}
                      </option>
                    ))}
                  </select>
                  <span className="field-hint">
                    {t("Arayüz dili hemen uygulanır. Kaydetmeden kapatırsanız önceki dil geri gelir.")}
                  </span>
                </label>
                <div className="field-row">
                  <label className="field">
                    <span className="field-label">{t("Izgara aralığı (px)")}</span>
                    <input
                      className="input"
                      type="number"
                      min={0}
                      max={96}
                      step={8}
                      value={draft.snap}
                      onChange={(event) => patch("snap", Number(event.target.value))}
                    />
                    <span className="field-hint">
                      {" "}{t("Kartlar sürüklenirken ve boyutlandırılırken bu adıma hizalanır; tuvaldeki noktalar da aynı aralıkta çizilir. 0 = serbest.")}{" "}</span>
                  </label>
                  <label className="field">
                    <span className="field-label">{t("Tema")}</span>
                    <select
                      className="input"
                      value={draft.theme}
                      onChange={(event) => patch("theme", event.target.value as Settings["theme"])}
                    >
                      <option value="dark">{t("Koyu")}</option>
                      <option value="light">{t("Açık")}</option>
                      <option value="system">{t("Sistem")}</option>
                    </select>
                  </label>
                </div>
                <div className="switch-row">
                  <div>
                    <div className="switch-title">{t("Noktalı ızgara")}</div>
                    <div className="switch-sub">{t("Tuvalde hizalama noktalarını göster")}</div>
                  </div>
                  <input
                    type="checkbox"
                    className="switch"
                    checked={draft.showGrid}
                    onChange={(event) => patch("showGrid", event.target.checked)}
                  />
                </div>
                <div className="switch-row">
                  <div>
                    <div className="switch-title">{t("Animasyonlar")}</div>
                    <div className="switch-sub">{t("Kart ve pencere geçişlerinde yumuşak efektler")}</div>
                  </div>
                  <input
                    type="checkbox"
                    className="switch"
                    checked={draft.animate}
                    onChange={(event) => patch("animate", event.target.checked)}
                  />
                </div>
              </section>

              <section className="settings-section">
                <h4>{t("Seslendirme")}</h4>
                <div className="field-row">
                  <label className="field">
                    <span className="field-label">{t("Model")}</span>
                    {speechModelChoices.length > 0 ? (
                      <select
                        className="input"
                        value={draft.speechModel || "voxcpm2"}
                        onChange={(event) => patch("speechModel", event.target.value)}
                      >
                        {speechModelChoices.map((model) => (
                          <option key={model} value={model}>
                            {model}
                          </option>
                        ))}
                      </select>
                    ) : (
                      <input
                        className="input mono"
                        value={draft.speechModel}
                        onChange={(event) => patch("speechModel", event.target.value)}
                        placeholder={t("voxcpm2")}
                      />
                    )}
                  </label>
                  <label className="field">
                    <span className="field-label">{t("Konuşmacı sesi")}</span>
                    {voiceChoices.length > 0 ? (
                      <select
                        className="input"
                        value={draft.speechVoice}
                        onChange={(event) => patch("speechVoice", event.target.value)}
                      >
                        {voiceChoices.map((voice) => (
                          <option key={voice.value} value={voice.value}>
                            {voice.label}
                          </option>
                        ))}
                      </select>
                    ) : (
                      <div className="speech-unsupported">
                        {speechBusy
                          ? t("Sağlayıcı taranıyor…")
                          : t("Sağlayıcınız konuşmacı seçimini desteklememektedir.")}
                      </div>
                    )}
                  </label>
                </div>
                <div className="input-row">
                  <button
                    className="secondary-btn"
                    onClick={refreshSpeech}
                    type="button"
                    disabled={speechBusy || !hasProvider}
                  >
                    {speechBusy ? t("Taranıyor…") : "Sesleri yenile"}
                  </button>
                  {speechCatalog?.supported ? (
                    <span className="field-hint">
                      {speechCatalog.voices.length} {" "}{t("konuşmacı bulundu.")}{" "}</span>
                  ) : null}
                </div>
                {speechError ? <span className="field-hint error">{speechError}</span> : null}
                <span className="field-hint">
                  {hasProvider
                    ? t("Model ve konuşmacı listesi sağlayıcıdan okunur. Sohbetteki “Dinle” ve “İndir” düğmeleri metni bu sesle okur.")
                    : t("Ses listesi için Sağlayıcı sekmesinde API adresi ve anahtarını girin.")}
                </span>
              </section>
            </>
          ) : null}

          {tab === "provider" ? (
            <>
              <section className="settings-section">
                <h4>{t("Sağlayıcı")}</h4>
                <div className="field">
                  <span className="field-label">{t("Hazır ayar")}</span>
                  <div className="input-row provider-presets">
                    <button
                      className={`secondary-btn ${providerMode === "login" ? "active" : ""}`}
                      type="button"
                      onClick={() => applyPreset("login")}
                    >
                      {" "}{t("Claude oturumu (claude /login)")}{" "}</button>
                    <button
                      className={`secondary-btn ${providerMode === "anthropic" ? "active" : ""}`}
                      type="button"
                      onClick={() => applyPreset("anthropic")}
                    >
                      {" "}{t("Anthropic API anahtarı")}{" "}</button>
                    <button
                      className={`secondary-btn ${providerMode === "custom" ? "active" : ""}`}
                      type="button"
                      onClick={() => applyPreset("custom")}
                    >
                      Custom LLM API
                    </button>
                  </div>
                  <span className="field-hint">
                    <strong>{t("Claude oturumu")}</strong> {" "}{t("terminalde")}{" "}<code>claude</code> {" "}{t("çalıştırıp")}{" "}
                    <code>/login</code> {" "}{t("yaptıysanız idealdir: hiçbir belirteç gerekmez.")}{" "}
                    <strong>{t("Anthropic API anahtarı")}</strong> {" "}{t("resmî uç noktayı kullanır.")}{" "}
                    <strong>Custom LLM API</strong> {" "}{t("OpenAI uyumlu üçüncü taraf bir sunucu içindir; adres ve modeller boş bırakılır, siz doldurursunuz. Hazır ayar yalnızca alanları temizler; “Kaydet”e basmadan etkinleşmez.")}{" "}</span>
                </div>

                {providerMode === "login" ? (
                  <div className="provider-info">
                    <div className="provider-info-title">
                      <IconSpark size={13} />
                      {" "}{t("Claude oturumu kullanılıyor")}{" "}</div>
                    <p>
                      {" "}{t("Claude Code, terminalde")}{" "}<code>claude</code> {" "}{t("çalıştırıp")}{" "}<code>/login</code>{" "}
                      {" "}{t("yaptığınız oturumu kullanır. Ek API adresi, anahtar veya model tanımlamanız gerekmez. Başka bir sağlayıcıya geçmek için yukarıdaki hazır ayarlardan birini seçin.")}{" "}</p>
                  </div>
                ) : (
                  <>
                    <label className="field">
                      <span className="field-label">{t("API adresi (ANTHROPIC_BASE_URL)")}</span>
                      <input
                        className="input mono"
                        value={baseValue}
                        onChange={(event) => setEnv(ENV.baseUrl, event.target.value)}
                        placeholder={
                          providerMode === "anthropic"
                            ? t("Boş = https://api.anthropic.com")
                            : t("https://… — sağlayıcı taban adresi")
                        }
                      />
                    </label>
                    <label className="field">
                      <span className="field-label">
                        {" "}{t("Kimlik doğrulama belirteci (ANTHROPIC_AUTH_TOKEN)")}{" "}</span>
                      <div className="input-row">
                        <input
                          className="input mono"
                          type={showToken ? "text" : "password"}
                          value={tokenValue}
                          onChange={(event) => setEnv(ENV.token, event.target.value)}
                          placeholder={t("sk-… / sağlayıcı belirteci")}
                          autoComplete="off"
                          spellCheck={false}
                        />
                        <button
                          className="secondary-btn"
                          type="button"
                          onClick={() => setShowToken((value) => !value)}
                        >
                          {showToken ? t("Gizle") : t("Göster")}
                        </button>
                      </div>
                      <span className="field-hint">
                        {" "}{t("Belirteç yalnızca Claude Code sürecine aktarılır; state.json içinde düz metin olarak saklanır (dosya izni 600).")}{" "}</span>
                    </label>
                  </>
                )}
              </section>

              {providerMode !== "login" ? (
                <>
                  <section className="settings-section">
                    <h4>{t("Modeller")}</h4>
                    <div className="input-row">
                      <button
                        className="secondary-btn"
                        type="button"
                        onClick={fetchModels}
                        disabled={modelsBusy || !canFetchModels}
                      >
                        {modelsBusy ? "Getiriliyor…" : "Modelleri getir"}
                      </button>
                      {modelOptions.length > 0 ? (
                        <span className="field-hint">{modelOptions.length} {" "}{t("model bulundu.")}</span>
                      ) : null}
                    </div>
                    {modelsError ? <span className="field-hint error">{modelsError}</span> : null}
                    {MODEL_FIELDS.map((field) => {
                      const value = envValue(field.key);
                      const choices = modelChoices(value);
                      return (
                        <label className="field" key={field.key}>
                          <span className="field-label">
                            {t(field.label)} <span className="mono field-env">({field.key})</span>
                          </span>
                          {choices.length > 0 ? (
                            <select
                              className="input"
                              value={value}
                              onChange={(event) => setEnv(field.key, event.target.value)}
                            >
                              <option value="">{t("— seçin —")}</option>
                              {choices.map((model) => (
                                <option key={model} value={model}>
                                  {model}
                                </option>
                              ))}
                            </select>
                          ) : (
                            <input
                              className="input mono"
                              value={value}
                              onChange={(event) => setEnv(field.key, event.target.value)}
                              placeholder={t(field.placeholder)}
                            />
                          )}
                        </label>
                      );
                    })}
                    <div className="switch-row">
                      <div>
                        <div className="switch-title">{t("Kart modelini yok say")}</div>
                        <div className="switch-sub">
                          {" "}{t("Açıksa oturumlardaki model adı geçilmez; ANTHROPIC_MODEL kullanılır")}{" "}</div>
                      </div>
                      <input
                        type="checkbox"
                        className="switch"
                        checked={draft.ignoreSessionModel}
                        onChange={(event) => patch("ignoreSessionModel", event.target.checked)}
                      />
                    </div>
                    <span className="field-hint">
                      {" "}{t("Adres ve anahtar girildiğinde model listesi sağlayıcıdan otomatik çekilir. Boş bırakılan alan Claude Code'un kendi varsayılanını kullanır.")}{" "}</span>
                  </section>

                  <section className="settings-section">
                    <h4>{t("Gelişmiş")}</h4>
                    <div className="switch-row">
                      <div>
                        <div className="switch-title">{t("Gereksiz trafiği kapat")}</div>
                        <div className="switch-sub">CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1</div>
                      </div>
                      <input
                        type="checkbox"
                        className="switch"
                        checked={envValue(ENV.noTraffic) === "1"}
                        onChange={(event) =>
                          setEnv(ENV.noTraffic, event.target.checked ? "1" : "")
                        }
                      />
                    </div>
                    <label className="field">
                      <div className="field-label-row">
                        <span className="field-label">{t("Ek ortam değişkenleri (JSON)")}</span>
                        <button
                          className="ghost-btn env-toggle"
                          type="button"
                          onClick={toggleEnvSecrets}
                        >
                          {showEnvSecrets ? t("Gizle") : t("Göster")}
                        </button>
                      </div>
                      <textarea
                        className="input textarea mono"
                        rows={4}
                        value={envText}
                        readOnly={!showEnvSecrets}
                        onChange={(event) => {
                          if (!showEnvSecrets) return;
                          const text = event.target.value;
                          setEnvText(text);
                          const parsed = parseEnv(text);
                          setEnvError(parsed ? "" : t("Geçersiz JSON — kaydetmeden düzelt."));
                          if (parsed) setDraft((prev) => ({ ...prev, envExtra: parsed }));
                        }}
                      />
                      <span className={`field-hint ${envError ? "error" : ""}`}>
                        {envError ||
                          (showEnvSecrets
                            ? t("Yukarıdaki alanların dışında kalan değişkenler. Örn. {\"ANTHROPIC_API_KEY\": \"…\"}")
                            : t("API anahtarı ve belirteç gibi gizli değerler maskelendi. Düzenlemek için “Göster”e basın."))}
                      </span>
                    </label>
                  </section>
                </>
              ) : null}
            </>
          ) : null}

          {tab === "sessions" ? (
            <>
              <section className="settings-section">
                <h4>{t("Yeni oturum varsayılanları")}</h4>
                <label className="field">
                  <span className="field-label">{t("Model")}</span>
                  <input
                    className="input"
                    value={draft.defaultModel}
                    onChange={(event) => patch("defaultModel", event.target.value)}
                    placeholder={t("Boş = Claude varsayılanı (örn. sonnet, opus)")}
                  />
                </label>
                <label className="field">
                  <span className="field-label">{t("İzin modu")}</span>
                  <select
                    className="input"
                    value={draft.defaultPermissionMode}
                    onChange={(event) => patch("defaultPermissionMode", event.target.value)}
                  >
                    {PERMISSION_MODES.map((mode) => (
                      <option key={mode.value} value={mode.value}>
                        {t(mode.label)}
                      </option>
                    ))}
                  </select>
                  <span className="field-hint">
                    {" "}{t("`bypassPermissions` tüm izin kontrollerini atlar; yalnızca güvendiğin klasörlerde kullan.")}{" "}</span>
                </label>
                <div className="switch-row">
                  <div>
                    <div className="switch-title">{t("Otomatik içe aktarma")}</div>
                    <div className="switch-sub">{t("İlk açılışta en son Claude oturumlarını panoya ekle")}</div>
                  </div>
                  <input
                    type="checkbox"
                    className="switch"
                    checked={draft.autoImport}
                    onChange={(event) => patch("autoImport", event.target.checked)}
                  />
                </div>
                <div className="switch-row">
                  <div>
                    <div className="switch-title">{t("Şirket portalında bağlam sıfırlama")}</div>
                    <div className="switch-sub">
                      {" "}{t("Her görev bitince ajan oturumu temiz bağlamla devam eder; bilgi docs/agents/ altındaki devir notlarında korunur")}{" "}</div>
                  </div>
                  <input
                    type="checkbox"
                    className="switch"
                    checked={draft.companyContextReset !== false}
                    onChange={(event) => patch("companyContextReset", event.target.checked)}
                  />
                </div>
              </section>
            </>
          ) : null}

          {tab === "usage" ? (
            <>
              <section className="settings-section">
                <h4>{t("Kalan kullanım göstergesi")}</h4>
                <label className="field">
                  <span className="field-label">{t("Kaynak")}</span>
                  <select
                    className="input"
                    value={draft.usageMode}
                    onChange={(event) => patch("usageMode", event.target.value as Settings["usageMode"])}
                  >
                    <option value="local">{t("Yerel token bütçesi (transkriptlerden)")}</option>
                    <option value="command">{t("Özel komut çıktısı")}</option>
                  </select>
                  <span className="field-hint">
                    {" "}{t("Yerel mod, ~/.claude/projects altındaki transkriptlerdeki token kullanımını toplar. Sağlayıcı Custom LLM API ise kalan kota otomatik olarak")}{" "}<code>/v1/quota</code> {" "}{t("ucundan okunur ve üst çubukta gerçek değer gösterilir.")}{" "}</span>
                </label>
                <label className="field">
                  <span className="field-label">{t("Günlük token bütçesi")}</span>
                  <input
                    className="input"
                    type="number"
                    step={100000}
                    min={0}
                    value={draft.dailyBudgetTokens}
                    onChange={(event) => patch("dailyBudgetTokens", Number(event.target.value))}
                  />
                  <span className="field-hint">
                    {" "}{t("Şu an:")}{" "}{fmtInt(draft.dailyBudgetTokens)} {" "}{t("token / gün")}{" "}</span>
                </label>
                <label className="field">
                  <span className="field-label">{t("Kullanım komutu (isteğe bağlı)")}</span>
                  <input
                    className="input mono"
                    value={draft.usageCommand}
                    onChange={(event) => patch("usageCommand", event.target.value)}
                    placeholder={t("örn. claude usage --json")}
                  />
                  <span className="field-hint">{t("Üst çubuktaki rozetin ipucunda gösterilir.")}</span>
                </label>
                <label className="field">
                  <span className="field-label">{t("Yenileme aralığı (sn)")}</span>
                  <input
                    className="input"
                    type="number"
                    min={5}
                    max={600}
                    value={draft.usageRefreshS}
                    onChange={(event) => patch("usageRefreshS", Number(event.target.value))}
                  />
                </label>
              </section>
            </>
          ) : null}

          {tab === "update" ? (
            <>
              <section className="settings-section">
                <h4>{t("Güncelleme kaynağı")}</h4>
                <label className="field">
                  <span className="field-label">{t("Yöntem")}</span>
                  <select
                    className="input"
                    value={draft.updateMode}
                    onChange={(event) =>
                      patch("updateMode", event.target.value as Settings["updateMode"])
                    }
                  >
                    <option value="release">{t("GitHub Releases — imzalı güncelleme (önerilen)")}</option>
                    <option value="off">{t("Kapalı")}</option>
                  </select>
                  <span className="field-hint">
                    {" "}{t("Uygulama, public GitHub Release deposundan güncelleme manifestini ve paketini indirir. GitHub token'ı istemciye hiçbir zaman verilmez; paketler Tauri dijital imzası ve SHA-256 ile doğrulanır.")}{" "}</span>
                </label>
                <div className="switch-row">
                  <div>
                    <div className="switch-title">{t("Açılışta kontrol et")}</div>
                    <div className="switch-sub">{t("Yeni sürüm varsa sağ üstteki butonda rozet göster")}</div>
                  </div>
                  <input
                    type="checkbox"
                    className="switch"
                    checked={draft.updateAutoCheck}
                    onChange={(event) => patch("updateAutoCheck", event.target.checked)}
                  />
                </div>
              </section>

              <section className="settings-section">
                <h4>{t("Güncelleme kaynağı")}</h4>
                <p className="field-hint">
                  {" "}{t("Güncellemeler GitHub Releases'dan otomatik olarak alınır. Manifest adresi")}{" "}<code>tauri.conf.json</code> {" "}{t("içinden okunur; ayarlarda bir şey girmenize gerek yok. İstemci GitHub'a doğrudan bağlanmaz ve token'ı görmez.")}{" "}</p>
              </section>

              <section className="settings-section">
                <h4>{t("Bakım")}</h4>
                <p className="field-hint">
                  {" "}{t("“Güncellemeyi denetle” GitHub Releases'dan son sürüm manifestini sorgular; “İndir ve kur” paketi indirir, Tauri imzasını ve SHA-256 özetini doğrular, ardından kurar. Windows'ta NSIS/MSI, Linux'ta AppImage/deb güncellemesi kullanılır.")}{" "}</p>
                <div className="input-row">
                  <button
                    className="secondary-btn"
                    type="button"
                    disabled={updateBusy !== ""}
                    onClick={() => void runUpdateStep("check")}
                  >
                    {updateBusy === "check" ? "Denetleniyor…" : t("Güncellemeyi denetle")}
                  </button>
                  <button
                    className="primary-btn"
                    type="button"
                    disabled={updateBusy !== "" || draft.updateMode === "off"}
                    onClick={() => void runUpdateStep("apply")}
                  >
                    {updateBusy === "apply" ? "Kuruluyor…" : t("İndir ve kur")}
                  </button>
                </div>
                {updateNote ? (
                  <div className="field-hint mono" style={{ whiteSpace: "pre-wrap" }}>
                    {updateNote}
                  </div>
                ) : null}
                {updateError ? <div className="field-hint error">{updateError}</div> : null}
                {!updateBusy && updateRestart ? (
                  <button
                    className="secondary-btn"
                    type="button"
                    onClick={() => void api.restartApp()}
                  >
                    {" "}{t("Yeniden başlat")}{" "}</button>
                ) : null}
              </section>
            </>
          ) : null}

          {tab === "about" ? (
            <section className="settings-section">
              <h4>Dot Orkestraci Robot</h4>
              <p className="about-text">
                {" "}{t("Claude Code oturumlarını taşınabilir kartlar halinde yöneten, sohbet geçmişini gösteren ve yeni mesaj göndermeyi sağlayan Linux masaüstü uygulaması.")}{" "}</p>
              <div className="about-rows">
                <div className="about-row">
                  <span>{t("Sürüm")}</span>
                  <span className="mono">{APP_VERSION}</span>
                </div>
                <div className="about-row">
                  <span>{t("Teknoloji")}</span>
                  <span className="mono">Tauri 2 · React 19 · Rust</span>
                </div>
                <div className="about-row">
                  <span>{t("Lisans")}</span>
                  <span className="mono">Kişisel kullanım / Ticari kullanım kısıtlı</span>
                </div>
                <div className="about-row">
                  <span>{t("Durum dosyası")}</span>
                  <span className="mono">~\.config\dot-orkestraci\state.json</span>
                </div>
                <div className="about-row">
                  <span>{t("Claude transkriptleri")}</span>
                  <span className="mono">{draft.projectsDir || "~\.claude\projects"}</span>
                </div>
              </div>
              <button className="secondary-btn" onClick={testClaude} type="button">
                {" "}{t("Claude kurulumunu sına")}{" "}</button>
              {probe ? <div className="field-hint">{probe}</div> : null}
            </section>
          ) : null}
        </div>
      </div>
    </Modal>
  );
}
