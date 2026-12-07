import { useEffect, useState } from "react";
import { COMPAT_PRESETS, compatPreset, type CompatId } from "../../../shared/providers";
import { bridge } from "../lib/bridge";
import { errorText } from "../lib/errors";
import { t } from "../lib/i18n";
import { useModels } from "../state/models";
import { useSettings } from "../state/settings";

// Outro provedor de IA (OpenRouter, DeepSeek, Kimi, GLM, Ollama ou outro compatível com a API da Anthropic). O time
// roda igual, com todas as ferramentas: muda o endereço, a chave e o modelo.

export function ProviderSection({ active }: { active: boolean }) {
  const settings = useSettings((s) => s.settings);
  const saved = settings?.compat ?? null;
  const [id, setId] = useState<CompatId>(saved?.id ?? "openrouter");
  const [baseUrl, setBaseUrl] = useState(saved?.baseUrl ?? "");
  const [model, setModel] = useState(saved?.model ?? "");
  const [key, setKey] = useState("");
  const [models, setModels] = useState<string[]>([]);
  const [status, setStatus] = useState<{ kind: "ok" | "error"; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const preset = compatPreset(id)!;
  const sameAsSaved = saved?.id === id;

  // Trocar de provedor: o endereço e o modelo voltam ao dele (ou ao que estava salvo para ele).
  useEffect(() => {
    setBaseUrl(saved?.id === id ? saved.baseUrl : preset.baseUrl);
    setModel(saved?.id === id ? saved.model : "");
    setModels([]);
    setStatus(null);
  }, [id]); // eslint-disable-line react-hooks/exhaustive-deps

  // A lista de modelos do provedor, quando ele tem uma.
  useEffect(() => {
    let alive = true;
    const url = preset.id === "custom" || preset.local ? baseUrl : preset.baseUrl;
    if (!url) return;
    const timer = setTimeout(() => {
      bridge.settings.compatModels({ id, baseUrl: url, model: model || "x" }).then(
        (list) => alive && setModels(list),
        () => undefined,
      );
    }, 400);
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [id, baseUrl, saved?.keyHint]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!settings) return null;

  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    try {
      await fn();
    } catch (err) {
      setStatus({ kind: "error", text: errorText(err) });
    } finally {
      setBusy(false);
    }
  };

  const save = () =>
    run(async () => {
      const store = useSettings.getState();
      await store.update({ compat: { id, baseUrl: preset.id === "custom" || preset.local ? baseUrl : preset.baseUrl, model }, provider: "compat" });
      if (key.trim()) {
        useSettings.setState({ settings: await bridge.settings.setCompatKey(key) });
        setKey("");
      }
      void useModels.getState().load(true);
      setStatus({ kind: "ok", text: t("Pronto: o time usa {name} com o modelo {model}.", { name: preset.name, model }) });
    });

  const test = () =>
    run(async () => {
      setStatus({ kind: "ok", text: t("Mandando uma mensagem curtinha ao provedor…") });
      const r = await bridge.settings.testCompat();
      setStatus(r.ok ? { kind: "ok", text: t("O provedor respondeu: chave e modelo funcionam.") } : { kind: "error", text: t("Não funcionou: {reason}.", { reason: r.reason }) });
    });

  const needsKey = !preset.local;
  const canSave = !busy && model.trim() !== "" && (preset.id !== "custom" || baseUrl.trim() !== "") && (!needsKey || key.trim() !== "" || (sameAsSaved && saved?.hasKey === true));

  return (
    <div className="field provider-section">
      <span className="field-label">{t("Provedor")}</span>
      <div className="provider-grid" role="radiogroup" aria-label={t("Provedor")}>
        {COMPAT_PRESETS.map((p) => (
          <button key={p.id} type="button" role="radio" aria-checked={id === p.id} className={`provider-card${id === p.id ? " on" : ""}`} onClick={() => setId(p.id)}>
            <strong>{t(p.name)}</strong>
            <span>{t(p.blurb)}</span>
          </button>
        ))}
      </div>

      {(preset.id === "custom" || preset.local) && (
        <label className="field">
          <span className="field-label">{t("Endereço")}</span>
          <input value={baseUrl} onChange={(e) => setBaseUrl(e.target.value)} placeholder="https://meu-gateway.exemplo.com" spellCheck={false} />
          <span className="field-hint">{t("O endereço base, sem /v1 no fim. Precisa ser https (ou http neste computador).")}</span>
        </label>
      )}

      <label className="field">
        <span className="field-label">{t("Modelo")}</span>
        <input value={model} onChange={(e) => setModel(e.target.value)} placeholder={t("ex.: {model}", { model: preset.example })} list="compat-models" spellCheck={false} />
        <datalist id="compat-models">
          {models.map((m) => (
            <option key={m} value={m} />
          ))}
        </datalist>
        <span className="field-hint">
          {models.length
            ? t("{n} modelos na lista do provedor: comece a digitar para filtrar.", { n: models.length })
            : preset.models
              ? t("A lista do provedor aparece aqui quando ele responder (alguns pedem a chave antes).")
              : t("Este provedor não publica a lista: copie o nome do modelo do site dele.")}{" "}
          {t("Prefira modelos bons em usar ferramentas: o time lê, edita e roda comandos.")}
        </span>
      </label>

      {needsKey && (
        <label className="field">
          <span className="field-label">{t("Chave do provedor")}</span>
          <input
            type="password"
            value={key}
            onChange={(e) => setKey(e.target.value)}
            placeholder={sameAsSaved && saved?.keyHint ? t("Guardada ({hint}). Cole outra para trocar.", { hint: saved.keyHint }) : t("Cole a chave aqui")}
            autoComplete="off"
            spellCheck={false}
          />
          <span className="field-hint">
            {t("Fica cifrada neste computador e só vai ao endereço do provedor.")}{" "}
            {preset.keyUrl && (
              <a href={preset.keyUrl} target="_blank" rel="noreferrer">
                {t("Onde criar a chave")}
              </a>
            )}
          </span>
        </label>
      )}

      <div className="row">
        <button className="primary" disabled={!canSave} onClick={() => void save()}>
          {active && sameAsSaved ? t("Salvar") : t("Usar este provedor")}
        </button>
        <button disabled={busy || !active || !sameAsSaved || !saved?.hasKey} onClick={() => void test()}>
          {t("Testar")}
        </button>
        {needsKey && sameAsSaved && saved?.keyHint && (
          <button className="danger" disabled={busy} onClick={() => void run(async () => (useSettings.setState({ settings: await bridge.settings.clearCompatKey() }), setStatus({ kind: "ok", text: t("Chave removida deste computador.") })))}>
            {t("Remover chave")}
          </button>
        )}
      </div>
      {status && <span className={status.kind === "error" ? "field-error" : "field-hint"}>{status.text}</span>}
      <span className="field-hint">{t("O uso é cobrado pelo provedor, na sua conta. O Testar manda uma mensagem de 1 token. O custo que o Malha mostra pode não bater com o do provedor: confira na conta dele.")}</span>
    </div>
  );
}
