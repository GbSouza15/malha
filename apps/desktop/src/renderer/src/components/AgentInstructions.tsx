import type { AgentMode, AgentProfile } from "@malha/conversation";
import { ArrowRight, Check, Circle, Sparkles } from "lucide-react";
import { useState } from "react";
import type { AgentInput, Project } from "../../../shared/api";
import { INSTRUCTION_PARTS, instructionParts, instructionSections, instructionTooShort, type ImprovedAgent, type InstructionPart } from "../../../shared/instructions";
import { bridge } from "../lib/bridge";
import { errorText } from "../lib/errors";
import { t } from "../lib/i18n";
import { hueColor, makeIcon, type HueId } from "../lib/monogram";
import { agentMember, squadOf, teamOf } from "../lib/squad";
import { TEAM_MAX_MEMBERS } from "../../../shared/api";
import { useProjects } from "../state/projects";
import { Toggle } from "./controls";

// Escrever as instruções de um agente: modelos genéricos, "O que falta" (sem IA) e "Melhorar com IA" (antes e depois),
// e, no agente de um projeto, se ele entra no time e quando quem conversa com você deve chamá-lo.

type Template = { name: string; hue: HueId; mode: AgentMode; purpose: string };

/** Modelos sem tecnologia: o "Melhorar com IA" é quem acrescenta o que o projeto usa. */
export const TEMPLATES = (): Template[] => [
  {
    name: t("Desenvolvimento"),
    hue: "ambar",
    mode: "ask",
    purpose: t(
      "Implementa o que eu pedir no projeto.\n\nComo trabalha\n- Lê o código em volta antes de mexer e segue os padrões que o projeto já usa.\n- Faz só o que foi pedido, em mudanças pequenas.\n- Roda os testes e o build do projeto antes de dizer que terminou.\n\nO que devolve\n- Em poucas linhas, o que mudou e por quê, com os arquivos alterados.\n- O que ficou de fora ou precisa da minha decisão.\n\nO que não faz\n- Não muda o que não foi pedido nem reescreve código que funciona.\n- Não faz commit nem push.",
    ),
  },
  {
    name: t("Revisão de código"),
    hue: "violeta",
    mode: "readonly",
    purpose: t(
      "Revisa as mudanças que eu indicar, sem alterar nenhum arquivo.\n\nComo trabalha\n- Lê o diff e o código em volta de cada mudança.\n- Procura bugs, casos de erro esquecidos, riscos de segurança e código difícil de manter.\n- Confere se o que mudou tem teste.\n\nO que devolve\n- Os achados do mais grave ao menos grave, com arquivo e linha, o porquê e a correção sugerida.\n- No fim, aprovado ou reprovado, em uma linha.\n\nO que não faz\n- Não edita código.\n- Não aponta questões de gosto que o projeto já padroniza.",
    ),
  },
  {
    name: t("Testes"),
    hue: "coral",
    mode: "ask",
    purpose: t(
      "Escreve e roda testes para o código que eu indicar.\n\nComo trabalha\n- Usa a ferramenta de testes que o projeto já tem e segue o estilo dos testes existentes.\n- Cobre o caminho feliz, os casos de erro e os limites.\n- Roda os testes e ajusta os que ele mesmo escreveu até passarem.\n\nO que devolve\n- O que foi testado, o que passou e o que falhou.\n- Os bugs que os testes revelaram, com arquivo e linha.\n\nO que não faz\n- Não muda o código de produção para um teste passar: aponta o problema.\n- Não apaga nem enfraquece testes que já existem.",
    ),
  },
  {
    name: t("Segurança"),
    hue: "verde",
    mode: "readonly",
    purpose: t(
      "Procura falhas de segurança no código que eu indicar, sem alterar nada.\n\nComo trabalha\n- Segue os dados que vêm de fora (formulários, APIs, arquivos) até onde são usados.\n- Confere login, permissões, validação de entrada, injeção, segredos no código e dados pessoais em logs.\n- Olha as dependências com falhas conhecidas.\n\nO que devolve\n- Cada falha com a gravidade, o arquivo e a linha, como alguém exploraria e a correção sugerida.\n\nO que não faz\n- Não edita código.\n- Não ataca nem roda nada contra endereços fora deste computador.",
    ),
  },
  {
    name: t("Depuração"),
    hue: "rosa",
    mode: "ask",
    purpose: t(
      "Encontra a causa de um erro ou comportamento estranho que eu descrever.\n\nComo trabalha\n- Reproduz o problema antes de tentar corrigir.\n- Lê as mensagens de erro, os logs e o código envolvido, testando uma hipótese de cada vez.\n- Depois de achar a causa, faz a menor correção possível e confirma que o problema sumiu.\n\nO que devolve\n- A causa em poucas linhas, com arquivo e linha.\n- O que mudou para corrigir e como confirmou.\n\nO que não faz\n- Não aplica remendos que só escondem o sintoma.\n- Não aproveita para refatorar o que não tem a ver com o erro.",
    ),
  },
  {
    name: t("Refatoração"),
    hue: "azul",
    mode: "ask",
    purpose: t(
      "Melhora a organização do código que eu indicar sem mudar o que ele faz.\n\nComo trabalha\n- Roda os testes antes de começar; se não houver testes, avisa e pergunta antes de seguir.\n- Faz passos pequenos: nomes melhores, funções menores, duplicação removida.\n- Roda os testes de novo depois de cada passo.\n\nO que devolve\n- O que mudou e por que ficou melhor.\n- O que ficou para depois.\n\nO que não faz\n- Não muda comportamento, interfaces públicas nem formatos de dados sem perguntar.\n- Não mistura refatoração com correção de bugs ou recursos novos.",
    ),
  },
  {
    name: t("Documentação"),
    hue: "areia",
    mode: "ask",
    purpose: t(
      "Escreve e atualiza a documentação do projeto a partir do que o código faz de verdade.\n\nComo trabalha\n- Lê o código e a documentação que já existe antes de escrever.\n- Explica como instalar, rodar e testar, e as decisões importantes.\n- Usa exemplos conferidos no código.\n\nO que devolve\n- Os arquivos de documentação criados ou atualizados e um resumo do que mudou.\n\nO que não faz\n- Não muda código.\n- Não documenta o que não conseguiu confirmar: marca como dúvida.",
    ),
  },
  {
    name: t("Explicar o projeto"),
    hue: "cinza",
    mode: "readonly",
    purpose: t(
      "Responde perguntas sobre o projeto: onde algo fica, como funciona e o que quebra se mudar.\n\nComo trabalha\n- Procura no código antes de responder e segue as chamadas até a resposta.\n\nO que devolve\n- Respostas curtas, com o arquivo e a linha de onde tirou cada coisa.\n- Quando não tem certeza, diz o que falta confirmar.\n\nO que não faz\n- Não altera nada.\n- Não inventa: se não achou, diz que não achou.",
    ),
  },
];

/** Os chips "Ou comece de um modelo". */
export function TemplateChips({ form, onPick }: { form: AgentInput; onPick(p: Partial<AgentInput>): void }) {
  const list = TEMPLATES();
  const on = list.find((tpl) => tpl.purpose === form.purpose);
  return (
    <div className="field">
      <span className="field-label">{t("Ou comece de um modelo")}</span>
      <div className="agent-templates">
        {list.map((tpl) => (
          <button
            key={tpl.name}
            type="button"
            className={`agent-template${on === tpl ? " on" : ""}`}
            aria-pressed={on === tpl}
            onClick={() => {
              // O nome só vem junto se ainda não há um (ou se era o de outro modelo).
              const keepName = form.name.trim() && !list.some((x) => x.name === form.name.trim());
              onPick({
                purpose: tpl.purpose,
                ...(keepName ? {} : { name: tpl.name, icon: makeIcon(tpl.hue), color: hueColor(tpl.hue) }),
                mode: form.provider === "codex" && tpl.mode === "ask" ? "auto" : tpl.mode,
              });
            }}
          >
            {tpl.name}
          </button>
        ))}
      </div>
    </div>
  );
}

const PART_LABEL: Record<InstructionPart, () => string> = {
  does: () => t("O que ele faz"),
  how: () => t("Como trabalha"),
  returns: () => t("O que devolve"),
  limits: () => t("O que não faz"),
};
const PART_HINT: Record<InstructionPart, () => string> = {
  does: () => t("em uma frase, o papel dele"),
  how: () => t("os passos, o que olhar primeiro"),
  returns: () => t("o formato da resposta"),
  limits: () => t("os limites"),
};

/** As quatro partes, marcadas ou não. */
function PartList({ text, compact }: { text: string; compact?: boolean }) {
  const parts = instructionParts(text);
  return (
    <ul className={`instr-parts${compact ? " compact" : ""}`}>
      {INSTRUCTION_PARTS.map((p) => (
        <li key={p} className={parts[p] ? "ok" : undefined}>
          {parts[p] ? <Check size={12} aria-hidden /> : <Circle size={10} aria-hidden />}
          <span>
            {PART_LABEL[p]()}
            {!parts[p] && !compact && <span className="muted"> · {PART_HINT[p]()}</span>}
            <span className="sr-only">{parts[p] ? t("(tem)") : t("(falta)")}</span>
          </span>
        </li>
      ))}
    </ul>
  );
}

/** A proposta organizada em títulos e linhas. */
function Proposal({ text }: { text: string }) {
  return (
    <div className="instr-proposal">
      {instructionSections(text).map((s, i) => (
        <div key={i} className="instr-section">
          {s.title && <strong>{s.title}</strong>}
          {s.title ? (
            <ul>
              {s.lines.map((l, j) => (
                <li key={j}>{l}</li>
              ))}
            </ul>
          ) : (
            s.lines.map((l, j) => <p key={j}>{l}</p>)
          )}
        </div>
      ))}
    </div>
  );
}

const MODE_NAME: Record<AgentMode, () => string> = {
  ask: () => t("Me perguntar"),
  auto: () => t("Automático"),
  readonly: () => t("Só ler"),
};

/**
 * O campo das instruções com "O que falta" embaixo e o "Melhorar com IA". A proposta aparece no lugar do campo, ao lado
 * do que a pessoa escreveu; nada muda até "Usar estas instruções".
 */
export function InstructionsField({
  form,
  patch,
  onSuggestWhen,
}: {
  form: AgentInput;
  patch(p: Partial<AgentInput>): void;
  /** A IA sugeriu um "quando chamar" (vale para o time do projeto). */
  onSuggestWhen(when: string): void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [proposal, setProposal] = useState<ImprovedAgent | null>(null);
  const [adjust, setAdjust] = useState("");
  const project = useProjects((s) => s.list.find((p) => p.id === form.projectId));
  const short = instructionTooShort(form.purpose, form.mode);

  const improve = async (again?: { adjust: string; previous: string }) => {
    setBusy(true);
    setError(null);
    try {
      const out = await bridge.agents.improve({
        name: form.name,
        purpose: form.purpose,
        mode: form.mode,
        provider: form.provider,
        model: form.model,
        ...(form.projectId ? { projectId: form.projectId } : {}),
        ...(form.cwd ? { cwd: form.cwd } : {}),
        ...(again ?? {}),
      });
      setProposal(out);
      setAdjust("");
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };

  const use = () => {
    if (!proposal) return;
    const mode = form.provider === "codex" && proposal.mode === "ask" ? "auto" : proposal.mode;
    patch({ purpose: proposal.purpose, mode });
    if (proposal.when) onSuggestWhen(proposal.when);
    setProposal(null);
  };

  if (proposal) {
    return (
      <div className="field instr-compare" aria-live="polite">
        <span className="field-label">{t("Melhorar com IA")}</span>
        <span className="field-hint">
          {proposal.read.length ? t("Ele leu: {files}.", { files: proposal.read.join(", ") }) : t("Ele não encontrou arquivos de projeto: as instruções ficaram gerais.")}
        </span>
        <div className="instr-cols">
          <div className="instr-col before">
            <span className="field-hint">{t("Você escreveu")}</span>
            <div className="instr-before">{form.purpose.trim() || t("(vazio)")}</div>
          </div>
          <ArrowRight size={16} className="instr-arrow" aria-hidden />
          <div className="instr-col">
            <span className="field-hint">{t("Proposta")}</span>
            <Proposal text={proposal.purpose} />
          </div>
        </div>
        <div className="instr-suggested">
          {proposal.when && (
            <span>
              {t("Quando chamar")}: <strong>{proposal.when}</strong>
            </span>
          )}
          <span>
            {t("Como ele trabalha")}: <strong>{MODE_NAME[form.provider === "codex" && proposal.mode === "ask" ? "auto" : proposal.mode]()}</strong>
          </span>
        </div>
        <label className="instr-adjust">
          <span className="field-hint">{t("Quer mudar algo? Diga e ele refaz")}</span>
          <div className="row">
            <input value={adjust} onChange={(e) => setAdjust(e.target.value)} placeholder={t("Ex.: também olhar se loga dados pessoais")} disabled={busy} maxLength={1000} />
            <button type="button" disabled={busy || !adjust.trim()} onClick={() => void improve({ adjust, previous: proposal.purpose })}>
              {busy ? t("Refazendo…") : t("Refazer")}
            </button>
          </div>
        </label>
        {error && <span className="field-error">{error}</span>}
        <div className="row instr-actions">
          <button type="button" className="primary" disabled={busy} onClick={use}>
            <Check size={14} aria-hidden /> {t("Usar estas instruções")}
          </button>
          <button type="button" disabled={busy} onClick={() => setProposal(null)}>
            {t("Manter o meu")}
          </button>
          <span className="spacer" />
          <span className="field-hint">{t("Você ainda pode editar tudo depois.")}</span>
        </div>
      </div>
    );
  }

  return (
    <div className="field">
      <label className="field-label" htmlFor="agent-purpose">
        {t("Em que este agente deve ajudar?")}
      </label>
      <span className="field-hint">{t("Escreva do seu jeito. Embaixo, o que costuma fazer um agente acertar mais.")}</span>
      <textarea id="agent-purpose" rows={form.purpose.split("\n").length > 4 ? 12 : 5} value={form.purpose} onChange={(e) => patch({ purpose: e.target.value })} placeholder={t("Revisar meu código, escrever testes, explicar como o projeto funciona…")} />
      {form.purpose.trim() && (
        <div className="instr-check">
          <span className="field-hint">{t("O que falta")}</span>
          <PartList text={form.purpose} />
          {short !== null && (
            <span className="field-hint">
              {form.mode === "readonly" ? t("{n} palavras: curto para um agente que analisa o projeto.", { n: short }) : t("{n} palavras: curto para um agente que mexe no código.", { n: short })}
            </span>
          )}
        </div>
      )}
      <div className="row instr-actions">
        <button type="button" disabled={busy || (!form.purpose.trim() && !form.name.trim())} onClick={() => void improve()}>
          <Sparkles size={14} aria-hidden /> {busy ? t("Lendo o projeto…") : t("Melhorar com IA")}
        </button>
        <span className="field-hint">
          {project
            ? t("A IA deste agente lê o projeto {name} e organiza as instruções. Você vê antes de usar.", { name: project.name })
            : t("A IA deste agente lê a pasta dele e organiza as instruções. Você vê antes de usar.")}
        </span>
      </div>
      {error && <span className="field-error">{error}</span>}
    </div>
  );
}

/** O agente está no time do projeto agora? (sem time montado, os agentes do projeto entram sozinhos) */
export function inTeamOf(project: Project, agents: AgentProfile[], id: string): boolean {
  return squadOf(project, agents).members.some((m) => m.key === `agent:${id}`);
}

/** "No time do projeto": entrar no time e o "quando chamar" deste agente. */
export function TeamField({ project, inTeam, setInTeam, when, setWhen }: { project: Project; inTeam: boolean; setInTeam(v: boolean): void; when: string; setWhen(v: string): void }) {
  return (
    <div className="field agent-team-field">
      <span className="field-label">{t("No time do {name}", { name: project.name })}</span>
      <Toggle label={t("Entrar no time")} hint={t("Quem conversa com você nas sessões deste projeto passa a chamar este agente quando o pedido combina.")} checked={inTeam} onChange={setInTeam} />
      {inTeam && (
        <label className="field">
          <span className="field-hint">{t("Quando chamar")}</span>
          <input value={when} onChange={(e) => setWhen(e.target.value)} maxLength={300} placeholder={t("Sem texto, vale o que ele faz. Ex.: no fim de cada mudança, antes de responder")} />
        </label>
      )}
    </div>
  );
}

/** Guarda a entrada no time e o "quando chamar" depois de salvar o agente. Devolve false se algo falhou (já avisado). */
export async function saveTeamChoice(project: Project, agents: AgentProfile[], agent: AgentProfile, inTeam: boolean, when: string): Promise<boolean> {
  const store = useProjects.getState();
  const key = `agent:${agent.id}`;
  const squad = squadOf(project, agents);
  const now = squad.members.some((m) => m.key === key);
  let ok = true;
  if (inTeam !== now) {
    const members = inTeam ? [...squad.members, agentMember(agent)].slice(0, TEAM_MAX_MEMBERS) : squad.members.filter((m) => m.key !== key);
    const lead = members.find((m) => m.key === squad.lead.key) ?? members[0];
    if (lead) ok = await store.setTeam(project.id, teamOf({ members, lead }));
  }
  const current = project.work?.when?.[key] ?? "";
  const next = inTeam ? when.replace(/\s+/g, " ").trim() : current;
  if (next !== current) {
    const all = { ...(project.work?.when ?? {}) };
    if (next) all[key] = next;
    else delete all[key];
    ok = (await store.setWork(project.id, { ...(project.work ?? {}), when: all })) && ok;
  }
  return ok;
}
