import type { CheckItem, CheckNode } from "@malha/graph-schema";
import { Plus, ShieldAlert, TrendingDown, X } from "lucide-react";
import { useEffect, type ReactNode } from "react";
import { useSettings } from "../state/settings";
import { useUi } from "../state/ui";
import { t } from "../lib/i18n";

type Kind = CheckItem["kind"];

/** Verificações que se liga ou desliga (no máximo uma de cada), por grupo. */
const GROUPS: Array<{ title: string; items: Array<{ kind: Kind; label: string; hint: string; command?: boolean; auto?: string }> }> = [
  {
    title: t("Código"),
    items: [
      { kind: "tests", label: t("Testes"), hint: t("Roda os testes do projeto e compara quantos passam e falham."), command: true },
      { kind: "types", label: t("Tipos"), hint: t("Procura erros de tipo (TypeScript, mypy, go vet…)."), command: true },
      { kind: "lint", label: t("Lint"), hint: t("Roda o lint do projeto e conta erros e avisos."), command: true },
    ],
  },
  {
    title: t("Segurança"),
    items: [
      { kind: "secrets", label: t("Segredos"), hint: t("Procura senhas, tokens e chaves escritos no código. Funciona sem conta nem instalação.") },
      { kind: "audit", label: t("Dependências"), hint: t("Procura bibliotecas com falhas de segurança conhecidas (npm/pnpm audit)."), command: true },
      {
        kind: "sonar",
        label: "SonarQube",
        hint: t("Analisa o projeto no seu servidor SonarQube (ex.: o Community, grátis, no Docker) e mostra os problemas que as mudanças trouxeram. Sem o servidor ligado, é pulada."),
      },
    ],
  },
  {
    title: t("Infraestrutura"),
    items: [
      {
        kind: "infra",
        label: t("Dockerfile, compose e Terraform"),
        hint: t("Usa o Trivy ou o Checkov se estiverem instalados; senão, regras embutidas (imagem sem versão, container como root, bucket público…)."),
        command: true,
        auto: t("Automático (Trivy, Checkov ou regras embutidas)"),
      },
    ],
  },
];

const TOGGLE_KINDS = GROUPS.flatMap((g) => g.items.map((i) => i.kind));
const LIST_KINDS: Kind[] = ["bench", "smoke", "command"];

const FAIL_ON_HINT = {
  worse: t("Problemas que o projeto já tinha antes não travam o pipeline: só reprova se as mudanças deixarem algo pior."),
  fail: t("Reprova se qualquer verificação falhar, mesmo que já falhasse antes das mudanças."),
};

/** Qual servidor SonarQube será usado, com atalho para configurar. */
function SonarStatus() {
  const sonar = useSettings((s) => s.settings?.sonar);
  useEffect(() => {
    if (!useSettings.getState().settings) void useSettings.getState().load();
  }, []);
  return (
    <span className="field-hint check-command">
      {sonar ? (
        <>
          {t("Servidor")} <code>{sonar.url}</code>
          {sonar.hasToken ? "" : t(", sem token")}.{" "}
        </>
      ) : null}
      {!sonar?.hasToken && <>{t("Sem conexão, esta medição é pulada e o resto segue.")} </>}
      <button type="button" className="link-btn" onClick={() => useUi.getState().setSonarSetup(true)}>
        {sonar?.hasToken ? t("Configuração do SonarQube") : t("Conectar o SonarQube (passo a passo)")}
      </button>
    </span>
  );
}

/** Um item de lista (medição, endereço, comando) com título e botão de remover. */
function ListItem({ title, onRemove, children }: { title: ReactNode; onRemove: () => void; children: ReactNode }) {
  return (
    <div className="out-field">
      <div className="out-field-row">
        {title}
        <button type="button" className="icon-btn" aria-label={t("Remover")} title={t("Remover")} onClick={onRemove}>
          <X size={14} />
        </button>
      </div>
      {children}
    </div>
  );
}

/** O que a etapa Verificação checa, se compara com antes e quando reprova. */
export function ChecksField({ spec, patch }: { spec: CheckNode; patch: (p: Partial<CheckNode>) => void }) {
  const toggles = spec.checks.filter((c) => TOGGLE_KINDS.includes(c.kind));
  const lists = Object.fromEntries(LIST_KINDS.map((k) => [k, spec.checks.filter((c) => c.kind === k)])) as Record<Kind, CheckItem[]>;

  /** Mantém a ordem da tela: as de ligar/desligar, depois medições, endereços e comandos próprios. */
  const write = (nextToggles: CheckItem[], nextLists: Partial<Record<Kind, CheckItem[]>> = {}) => {
    const merged = { ...lists, ...nextLists };
    patch({
      checks: [...TOGGLE_KINDS.flatMap((k) => nextToggles.filter((c) => c.kind === k)), ...LIST_KINDS.flatMap((k) => merged[k] ?? [])],
    });
  };
  const toggleOf = (kind: Kind) => toggles.find((c) => c.kind === kind);
  const setToggle = (kind: Kind, on: boolean) => write(on ? [...toggles, { kind }] : toggles.filter((c) => c.kind !== kind));
  const patchToggle = (kind: Kind, p: Partial<CheckItem>) => write(toggles.map((c) => (c.kind === kind ? { ...c, ...p } : c)));
  const patchList = (kind: Kind, i: number, p: Partial<CheckItem>) => write(toggles, { [kind]: lists[kind]!.map((c, j) => (j === i ? { ...c, ...p } : c)) });
  const removeList = (kind: Kind, i: number) => write(toggles, { [kind]: lists[kind]!.filter((_, j) => j !== i) });
  const addList = (item: CheckItem) => write(toggles, { [item.kind]: [...lists[item.kind]!, item] });
  const text = (v: string) => v || undefined;

  return (
    <>
      {GROUPS.map((g) => (
        <div key={g.title} className="field">
          <span className="field-label">{g.title}</span>
          <div className="tool-list">
            {g.items.map((s) => {
              const item = toggleOf(s.kind);
              return (
                <div key={s.kind} className="check-item">
                  <label className="check tool-check">
                    <input type="checkbox" checked={!!item} onChange={(e) => setToggle(s.kind, e.target.checked)} />
                    <span>
                      <strong>{s.label}</strong>
                      <span className="field-hint">{s.hint}</span>
                    </span>
                  </label>
                  {item && s.kind === "sonar" && <SonarStatus />}
                  {item && s.command && (
                    <input
                      className="mono check-command"
                      value={item.command ?? ""}
                      placeholder={s.auto ?? t("Automático (descobre pelo projeto)")}
                      spellCheck={false}
                      aria-label={t("Comando de {name}", { name: s.label })}
                      onChange={(e) => patchToggle(s.kind, { command: text(e.target.value) })}
                    />
                  )}
                </div>
              );
            })}
          </div>
        </div>
      ))}

      <div className="field">
        <span className="field-label">{t("Desempenho")}</span>
        <span className="field-hint">
          {t("Roda um comando algumas vezes e compara com antes. Mede o tempo do comando ou um número que ele imprime (ex.: requisições por segundo).")}
        </span>
        {lists.bench!.map((c, i) => {
          const byNumber = c.metric !== undefined;
          return (
            <ListItem
              key={i}
              onRemove={() => removeList("bench", i)}
              title={<input value={c.label ?? ""} placeholder={t("Nome, ex.: Busca de produtos")} onChange={(e) => patchList("bench", i, { label: text(e.target.value) })} />}
            >
              <input
                className="mono"
                value={c.command ?? ""}
                placeholder="npm run bench"
                spellCheck={false}
                aria-label={t("Comando")}
                onChange={(e) => patchList("bench", i, { command: e.target.value })}
              />
              <div className="out-field-meta">
                <label>
                  <span>{t("O que medir")}</span>
                  <select
                    value={byNumber ? "number" : "time"}
                    onChange={(e) =>
                      patchList("bench", i, e.target.value === "number" ? { metric: "(\\d+(?:[.,]\\d+)?)", lowerIsBetter: false } : { metric: undefined, lowerIsBetter: undefined })
                    }
                  >
                    <option value="time">{t("Tempo")}</option>
                    <option value="number">{t("Número da saída")}</option>
                  </select>
                </label>
                <label>
                  <span>{t("Margem (%)")}</span>
                  <input
                    type="number"
                    min={0}
                    value={c.tolerancePct ?? 10}
                    onChange={(e) => patchList("bench", i, { tolerancePct: e.target.value === "" ? undefined : Math.max(0, Number(e.target.value)) })}
                  />
                </label>
              </div>
              {byNumber && (
                <>
                  <input
                    className="mono"
                    value={c.metric ?? ""}
                    placeholder={t("Ex.: {example}", { example: "(\\d+) req/s" })}
                    spellCheck={false}
                    aria-label={t("Expressão que captura o número")}
                    onChange={(e) => patchList("bench", i, { metric: e.target.value })}
                  />
                  <span className="field-hint">{t("Expressão regular: o primeiro grupo entre parênteses é o número.")}</span>
                  <label className="check">
                    <input type="checkbox" checked={c.lowerIsBetter ?? false} onChange={(e) => patchList("bench", i, { lowerIsBetter: e.target.checked })} />
                    <span>{t("Menor é melhor (ex.: tempo, memória)")}</span>
                  </label>
                </>
              )}
              {!c.command?.trim() && <span className="field-error">{t("Informe o comando.")}</span>}
            </ListItem>
          );
        })}
        <div className="presets">
          <button type="button" onClick={() => addList({ kind: "bench", command: "" })}>
            <Plus size={14} aria-hidden /> {t("Adicionar medição")}
          </button>
        </div>
      </div>

      <div className="field">
        <span className="field-label">{t("No ar (staging)")}</span>
        <span className="field-hint">
          {t("Abre um endereço e confere se responde, se mostra um texto e quanto demora. Útil num pipeline que publica em staging antes de verificar.")}
        </span>
        {lists.smoke!.map((c, i) => (
          <ListItem
            key={i}
            onRemove={() => removeList("smoke", i)}
            title={
              <input
                className="mono"
                value={c.url ?? ""}
                placeholder="https://staging.meuapp.com/saude"
                spellCheck={false}
                aria-label={t("Endereço")}
                onChange={(e) => patchList("smoke", i, { url: e.target.value })}
              />
            }
          >
            <input value={c.contains ?? ""} placeholder={t("Texto que deve aparecer (opcional)")} onChange={(e) => patchList("smoke", i, { contains: text(e.target.value) })} />
            {!/^https?:\/\/\S+$/.test(c.url?.trim() ?? "") && <span className="field-error">{t("Informe um endereço que comece com http:// ou https://.")}</span>}
          </ListItem>
        ))}
        <div className="presets">
          <button type="button" onClick={() => addList({ kind: "smoke", url: "", label: t("No ar") })}>
            <Plus size={14} aria-hidden /> {t("Adicionar endereço")}
          </button>
        </div>
      </div>

      <div className="field">
        <span className="field-label">{t("Comandos próprios")}</span>
        <span className="field-hint">{t("Qualquer comando: passa se terminar sem erro. Ex.: build, um script de validação.")}</span>
        {lists.command!.map((c, i) => (
          <ListItem
            key={i}
            onRemove={() => removeList("command", i)}
            title={<input value={c.label ?? ""} placeholder={t("Nome, ex.: Build")} aria-label={t("Nome do comando")} onChange={(e) => patchList("command", i, { label: text(e.target.value) })} />}
          >
            <input
              className="mono"
              value={c.command ?? ""}
              placeholder="npm run build"
              spellCheck={false}
              aria-label={t("Comando")}
              onChange={(e) => patchList("command", i, { command: e.target.value })}
            />
            {!c.command?.trim() && <span className="field-error">{t("Informe o comando.")}</span>}
          </ListItem>
        ))}
        <div className="presets">
          <button type="button" onClick={() => addList({ kind: "command", command: "" })}>
            <Plus size={14} aria-hidden /> {t("Adicionar comando")}
          </button>
        </div>
      </div>

      <label className="check">
        <input type="checkbox" checked={spec.compare} onChange={(e) => patch({ compare: e.target.checked })} />
        <span>
          <strong>{t("Comparar com o projeto antes das mudanças")}</strong>
          <span className="field-hint">
            {t(
              "No começo da execução, antes de qualquer agente mexer, o Malha roda estas verificações uma vez para saber como o projeto estava. Depois mostra o que melhorou e o que piorou.",
            )}
          </span>
        </span>
      </label>

      <div className="field">
        <span className="field-label">{t("Quando reprovar")}</span>
        <div className="segmented" role="radiogroup" aria-label={t("Quando reprovar")}>
          {(
            [
              ["worse", TrendingDown, t("Só se piorar")],
              ["fail", ShieldAlert, t("Se algo falhar")],
            ] as const
          ).map(([mode, Icon, label]) => (
            <button
              key={mode}
              type="button"
              role="radio"
              aria-checked={spec.failOn === mode}
              className={spec.failOn === mode ? "on" : undefined}
              disabled={mode === "worse" && !spec.compare}
              onClick={() => patch({ failOn: mode })}
            >
              <Icon size={15} aria-hidden /> {label}
            </button>
          ))}
        </div>
        <span className="field-hint">{spec.compare ? FAIL_ON_HINT[spec.failOn] : t("Sem comparar com antes, reprova se qualquer verificação falhar.")}</span>
      </div>

      <p className="note">
        {t("Para as ligações, ela responde")} <code>passou</code>, <code>piorou</code> {t("e")} <code>melhorou</code> {t("(sim/não), além de")}{" "}
        <code>problemas</code> {t("(a lista do que quebrou). Ligue “passou = não” de volta ao agente que programa: ele recebe a lista e corrige.")}
      </p>
    </>
  );
}
