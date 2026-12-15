import type { AgentProfile } from "@malha/conversation";
import { GRAPH_SCHEMA_VERSION } from "@malha/graph-schema";
import { HANDOFFS_DEFAULT, squadGraphId, TEAM_MAX_MEMBERS, type Project, type ProjectTeam } from "../../../shared/api";
import { t } from "./i18n";

// O time de cada projeto: um agente conversa com você (o líder) e os outros são ferramentas dele ("pode chamar"),
// usadas só quando valem a pena. O Malha não traz agentes prontos: sem time montado, quem conversa é a própria IA
// (Claude ou Codex), trabalhando sozinha, junto com os agentes que a pessoa criou para o projeto. Cada projeto pode
// trocar o líder e montar o time com os agentes salvos. Com "@nome" na mensagem, aquele pedido vai direto para o
// agente citado.

/**
 * Papéis do Malha. No time só entra "dev" (a IA direto); "org" e "rev" ficam para conversas antigas (o nome delas) e
 * para a revisão de PR, que usa um revisor interno só de leitura.
 */
export type SquadRole = "dev" | "org" | "rev";
export const SQUAD_ROLES: readonly SquadRole[] = ["dev", "org", "rev"];
/** O que pode estar no time: só a IA direto. */
export const TEAM_ROLES: readonly SquadRole[] = ["dev"];

export interface SquadMember {
  /** Como fica guardado no time do projeto: o papel do Malha ("dev") ou "agent:<id>". */
  key: string;
  /** O papel do Malha: os agentes padrão e, no time padrão, o seu agente com o papel no nome. */
  role?: SquadRole;
  /** O id da etapa no grafo (estável: a memória de cada um fica presa a ele). */
  nodeId: string;
  name: string;
  /** Avatar (um objeto do universo, como os agentes salvos). */
  icon: string;
  /** O agente salvo que faz este papel, se houver. */
  agentId?: string;
  /** No que ele ajuda, numa linha. */
  about: string;
  /** O agente salvo roda no Codex, que ainda não chama outros agentes: se for o líder, trabalha sozinho. */
  codex?: boolean;
}

export interface Squad {
  /** O líder primeiro. */
  members: SquadMember[];
  /** Quem conversa com você. */
  lead: SquadMember;
  /** O projeto montou o próprio time (senão é o padrão). */
  custom: boolean;
}

export { squadGraphId };
export const SQUAD_CHAT = "chat";

/** O nome da IA direto: a fonte escolhida em Configurações. */
let aiName = "Claude";
export const setAiName = (provider: string | undefined) => {
  aiName = provider === "codex" ? "Codex" : "Claude";
};
const ROLE_NAME: Record<SquadRole, () => string> = { dev: () => aiName, org: () => t("Organizador"), rev: () => t("Revisor") };
const ROLE_ICON: Record<SquadRole, string> = { dev: "terra", org: "urano", rev: "saturno" };
const ROLE_ABOUT: Record<SquadRole, string> = { dev: t("a IA direto: lê, edita e testa"), org: t("planeja tarefas grandes"), rev: t("confere mudanças") };
const isTeamRole = (k: string): k is SquadRole => (TEAM_ROLES as readonly string[]).includes(k);

const agentAbout = (a: AgentProfile) => {
  const line = a.purpose.trim().split(/\r?\n/)[0]?.trim() ?? "";
  return line ? (line.length > 70 ? `${line.slice(0, 69)}…` : line) : t("agente salvo");
};

/** Um papel do Malha, com o agente padrão. */
export const builtinMember = (role: SquadRole): SquadMember => ({ key: role, role, nodeId: role, name: ROLE_NAME[role](), icon: ROLE_ICON[role], about: ROLE_ABOUT[role] });

/** Um agente salvo no time. */
export const agentMember = (a: AgentProfile): SquadMember => ({
  key: `agent:${a.id}`,
  nodeId: `ag-${a.id}`,
  name: a.name,
  icon: a.icon,
  agentId: a.id,
  about: agentAbout(a),
  ...(a.provider === "codex" ? { codex: true } : {}),
});

/** Agentes que podem entrar no time deste projeto: os dele e os gerais. */
export const teamCandidates = (project: Project, agents: AgentProfile[]) => agents.filter((a) => !a.projectId || a.projectId === project.id);

/** O time que vale para o projeto: o que ele montou ou o padrão (a IA direto e os agentes criados para o projeto). */
export function squadOf(project: Project, agents: AgentProfile[]): Squad {
  const usable = teamCandidates(project, agents);
  if (project.team) {
    // Um agente apagado sai do time sem quebrar a conversa.
    const members = project.team.members.flatMap((key) => {
      if (isTeamRole(key)) return [builtinMember(key)];
      const a = usable.find((x) => `agent:${x.id}` === key);
      return a ? [agentMember(a)] : [];
    });
    if (members.length) {
      const lead = members.find((m) => m.key === project.team!.lead) ?? members[0]!;
      return { members: [lead, ...members.filter((m) => m !== lead)], lead, custom: true };
    }
  }
  // Nenhum agente pronto: a IA conversa e os agentes que a pessoa criou para este projeto ficam ao alcance dela.
  const ofProject = usable.filter((a) => a.projectId === project.id).slice(0, TEAM_MAX_MEMBERS - 1);
  const members = [builtinMember("dev"), ...ofProject.map((a) => agentMember(a))];
  return { members, lead: members[0]!, custom: false };
}

/** O time como fica guardado no projeto. */
export const teamOf = (squad: Pick<Squad, "members" | "lead">): ProjectTeam => ({ lead: squad.lead.key, members: squad.members.map((m) => m.key) });

/** Quem edita arquivos: o Dev e os agentes salvos (que trazem as próprias permissões). */
const edits = (m: SquadMember) => m.role === "dev" || (!m.role && !!m.agentId);

/** Como o time trabalha (Time do projeto), já com os padrões. */
export interface LeadWork {
  /** Divide e chama o time (senão faz sozinho e o time fica a um @nome). */
  distribute: boolean;
  /** "Quando chamar" de cada um: o que a pessoa escreveu ou o propósito dele. */
  whenOf: (m: SquadMember) => string;
  /** Conferências que ele roda sozinho depois de mudar o código. */
  checks: ("sonar" | "zap")[];
}

/** O jeito de trabalhar do projeto, com os padrões: distribui, pergunta antes de comandos, sem conferir sozinho. */
export function workOf(project: Pick<Project, "work">): {
  distribute: boolean;
  auto: boolean;
  checks: ("sonar" | "zap")[];
  when: Record<string, string>;
  pass: Record<string, string[]>;
  maxHandoffs: number;
} {
  const w = project.work ?? {};
  return {
    distribute: w.mode !== "solo",
    auto: w.permission === "auto",
    checks: [...(w.sonar ? (["sonar"] as const) : []), ...(w.zap ? (["zap"] as const) : [])],
    when: w.when ?? {},
    pass: w.handoffs?.pass ?? {},
    maxHandoffs: w.handoffs?.max ?? HANDOFFS_DEFAULT,
  };
}

/** As passagens que valem neste time: só entre quem é ajudante (não o líder) e quem chama precisa ser do Claude. */
export function handoffEdges(helpers: readonly SquadMember[], pass: Record<string, string[]>): Array<{ from: SquadMember; to: SquadMember }> {
  const out: Array<{ from: SquadMember; to: SquadMember }> = [];
  for (const from of helpers) {
    if (from.codex) continue;
    for (const key of pass[from.key] ?? []) {
      const to = helpers.find((m) => m.key === key);
      if (to && to !== from) out.push({ from, to });
    }
  }
  return out;
}

/** As linhas de "conferir sozinho depois de mudar", para quem conversa com você. */
function checkLines(checks: readonly ("sonar" | "zap")[]): string[] {
  if (!checks.length) return [];
  const steps = checks.map((c) => (c === "sonar" ? t("rode conferir_codigo (SonarQube)") : t("rode conferir_app (ZAP, sem ataques), com o endereço do app se ele estiver rodando")));
  return [
    t("- Depois de mudar o código e antes de responder: {steps}. Se aparecer algo novo por causa da mudança, peça a correção a quem fez (ou corrija) e confira de novo. No máximo 2 voltas; depois conte à pessoa o que sobrou.", { steps: steps.join(t(" e ")) }),
  ];
}

/** Diagramas: o Malha desenha os blocos mermaid (fluxograma e sequência) na resposta. */
export const diagramHint = () => t("Quando um desenho ajudar a explicar (um fluxo, a ordem das chamadas entre partes), use um bloco ```mermaid com flowchart ou sequenceDiagram: ele aparece desenhado para a pessoa.");

/** Perguntas no meio: só o que muda o trabalho e só a pessoa decide. */
export const questionHint = () =>
  t("Se faltar uma decisão que só a pessoa pode tomar e que muda o trabalho, pergunte com a ferramenta AskUserQuestion (2 a 4 opções, cada uma com o que acontece se escolher). Não pergunte o que dá para decidir sozinho.");

/** O jeito de trabalhar de quem conversa com você, conforme quem ele pode chamar. */
export function leadPrompt(lead: SquadMember, helpers: SquadMember[], work?: LeadWork): string {
  if (work?.distribute && helpers.length && edits(lead)) return coordinatorPrompt(helpers, work);
  const planner = helpers.find((h) => h.role === "org");
  const reviewer = helpers.find((h) => h.role === "rev");
  const doer = helpers.find((h) => h.role === "dev");
  const others = helpers.filter((h) => h !== planner && h !== reviewer && h !== doer);
  const intro =
    lead.role === "dev"
      ? t("Você conversa direto com a pessoa, como um assistente de programação. Faça você mesmo o trabalho: leia o projeto, edite os arquivos e rode os comandos e testes.")
      : lead.role === "org"
        ? t("Você é o Organizador do time e conversa direto com a pessoa. Você planeja: leia o projeto, entenda o pedido e divida o trabalho em passos. Você não edita arquivos.")
        : lead.role === "rev"
          ? t("Você é o Revisor do time e conversa direto com a pessoa. Você confere: leia o projeto e o que mudou e diga o que está certo e o que não está. Você não edita arquivos.")
          : t("Você conversa direto com a pessoa, como numa conversa com um assistente de programação.");
  const lines = [intro, t("Ajuste o tamanho do trabalho ao pedido:"), t("- Pergunta ou explicação: responda direto, lendo o projeto. Não mexa em arquivos.")];
  if (edits(lead)) lines.push(t("- Mudança pequena: faça, prove que funciona (rode o teste ou o comando que mostra) e conte em poucas linhas."));
  else if (doer) lines.push(t("- Mudança: chame {name} com o que fazer, onde e como verificar, e conte à pessoa o resultado.", { name: doer.name }));
  lines.push(
    planner
      ? t("- Tarefa grande ou ambígua: chame {name} para dividir em passos e diga à pessoa o plano em poucas linhas. Se o plano depender de uma decisão dela, pergunte antes de mexer nos arquivos.", { name: planner.name })
      : t("- Tarefa grande ou ambígua: divida em passos e diga à pessoa o plano em poucas linhas. Se o plano depender de uma decisão dela, pergunte antes de mexer nos arquivos."),
  );
  if (reviewer) lines.push(t("- Mudança arriscada ou com várias partes: quando terminar, chame {name} com o pedido, o que mudou e como foi testado. Corrija o que ele apontar com evidência.", { name: reviewer.name }));
  if (edits(lead)) lines.push(...checkLines(work?.checks ?? []));
  if (others.length) lines.push(t("Também no time, para chamar quando o pedido precisar: {list}.", { list: others.map((o) => `${o.name} (${o.about})`).join("; ") }));
  lines.push(
    t("A pessoa pode mandar mensagens enquanto você trabalha: a mais recente vale mais que o pedido original."),
    t("No fim, diga o que mudou, como verificou e o que não conseguiu verificar. Não invente o que não fez."),
    diagramHint(),
    questionHint(),
    t("Responda no idioma em que a pessoa escreveu."),
  );
  return lines.join("\n");
}

/** Quem conversa com você e coordena o time: divide o trabalho e chama quem combina com cada parte. */
function coordinatorPrompt(helpers: SquadMember[], work: LeadWork): string {
  return [
    t("Você conversa direto com a pessoa e coordena o time. Divida o trabalho e chame quem combina com cada parte. Faça você mesmo só o que ninguém do time cobre ou o que é pequeno demais para valer uma chamada (uma linha, um nome)."),
    t("O time, e quando chamar cada um:"),
    ...helpers.map((h) => `- ${h.name}: ${work.whenOf(h)}`),
    t("Ajuste o tamanho do trabalho ao pedido:"),
    t("- Pergunta ou explicação: responda direto, lendo o projeto. Não chame ninguém."),
    t("- Mudança: chame quem combina, com o que fazer, onde e como verificar. O “quando chamar” de cada um vale sempre, mesmo quando você mesmo faz a mudança: quem deve ser chamado no fim de cada mudança é chamado no fim, por menor que ela seja."),
    t("- Tarefa grande ou ambígua: divida em passos e diga à pessoa o plano em poucas linhas. Se o plano depender de uma decisão dela, pergunte antes de mexer nos arquivos."),
    t("- Confira o que cada um devolveu antes de seguir. Se alguém apontar um problema, mande para quem fez corrigir."),
    ...checkLines(work.checks),
    t("A pessoa pode mandar mensagens enquanto você trabalha: a mais recente vale mais que o pedido original."),
    t("No fim, diga o que mudou, quem fez o quê, como verificou e o que não conseguiu verificar. Não invente o que não fez."),
    diagramHint(),
    questionHint(),
    t("Responda no idioma em que a pessoa escreveu."),
  ].join("\n");
}

/** O que cada papel do Malha faz quando é chamado por quem conversa com você. */
const CALLED: Record<SquadRole, () => string> = {
  dev: () =>
    t("Quem conversa com a pessoa chama você para fazer mudanças: faça, com testes, seguindo as regras do projeto, e devolva em poucas linhas o que mudou, como testou e o que não conseguiu verificar."),
  org: () =>
    t("Você é chamado quando a tarefa é grande. Leia o pedido, as regras e o projeto e devolva o trabalho dividido em passos pequenos e em ordem, cada um com o que fazer, onde e como verificar. Não escreva código. Se algo estiver ambíguo, diga qual decisão a pessoa precisa tomar."),
  rev: () =>
    t("Você é chamado para conferir uma mudança. Revise o que mudou (git diff) contra o pedido e as regras do projeto. Aponte problemas concretos, com arquivo, linha e motivo. Aprove só com evidência: teste que passou, métrica ou resultado do SonarQube. Termine com APROVADO ou REPROVADO."),
};

/**
 * O pipeline do time, no formato do schema (validado por quem usa). Com `to`, aquele pedido vai direto para esse
 * agente ("@nome"), que responde sozinho. Com `solo` (o Codex como fonte de IA, que ainda não chama outros agentes),
 * quem conversa com você trabalha sozinho; os outros continuam a um "@nome" de distância.
 */
export function squadGraph(project: Project, squad: Pick<Squad, "members" | "lead">, opts: { to?: SquadMember; solo?: boolean } = {}): unknown {
  const direct = opts.to && opts.to.key !== squad.lead.key ? opts.to : undefined;
  const lead = direct ?? squad.lead;
  // O Codex ainda não chama outros agentes: com ele como fonte, ou com um líder do Codex, o líder trabalha sozinho.
  const helpers = direct || opts.solo || lead.codex ? [] : squad.members.filter((m) => m.key !== lead.key);
  const work = workOf(project);
  // Conferir sozinho e o Automático são do Claude: o Codex ainda não recebe as ferramentas do Malha.
  const claudeLead = !opts.solo && !lead.codex;
  const checks = claudeLead && !direct ? work.checks : [];
  const leadWork: LeadWork = { distribute: work.distribute, whenOf: (m) => work.when[m.key] || m.about, checks };

  const passes = !direct && work.distribute ? handoffEdges(helpers, work.pass) : [];
  const promptOf = (m: SquadMember): string => {
    if (m === lead && !direct) return leadPrompt(m, helpers, leadWork);
    const passTo = passes.filter((p) => p.from === m).map((p) => p.to.name);
    if (passTo.length) {
      const own = m.agentId || !m.role ? "" : CALLED[m.role]();
      return [own, t("Se uma parte do pedido for de outra pessoa do time ({names}), passe para ela com a ferramenta de chamar e use a resposta. No fim, devolva tudo para quem te chamou.", { names: passTo.join(", ") })].filter(Boolean).join("\n");
    }
    if (direct) {
      const own = m.role === "dev" ? leadPrompt(m, []) : m.role && !m.agentId ? CALLED[m.role]() : "";
      return [own, t("Desta vez a pessoa escreveu direto para você: responda a ela.")].filter(Boolean).join("\n");
    }
    // Chamados: o agente salvo usa só o propósito dele.
    return m.agentId || !m.role ? "" : CALLED[m.role]();
  };
  const node = (m: SquadMember, x: number, y: number) => {
    // O Organizador e o Revisor só leem (o Revisor também vê o que mudou no git); o Dev edita e pergunta antes de
    // rodar comandos; o agente salvo traz as próprias permissões.
    const perms =
      m.role === "org"
        ? { permissionMode: "dontAsk", allowedTools: ["Read", "Glob", "Grep"] }
        : m.role === "rev"
          ? { permissionMode: "dontAsk", allowedTools: ["Read", "Glob", "Grep", "Bash(git diff:*)", "Bash(git status:*)", "Bash(git log:*)"] }
          : opts.solo
            ? // No Codex não há como perguntar no meio: "manual" viraria só leitura. Ele edita dentro da pasta, no sandbox do Codex.
              { permissionMode: "dontAsk", allowedTools: ["Read", "Glob", "Grep", "Edit", "Write", "MultiEdit"] }
            : work.auto
              ? // Automático: não pergunta (push, PR e arquivo fora da pasta continuam perguntando).
                { permissionMode: "auto", allowedTools: [] }
              : { permissionMode: "manual", allowedTools: ["Read", "Glob", "Grep", "Edit", "Write", "MultiEdit"] };
    return {
      id: m.nodeId,
      type: "agent",
      label: m.name,
      role: m.name,
      position: { x, y },
      systemPrompt: promptOf(m),
      // O agente salvo traz as próprias permissões; no Automático, quem pergunta antes de comandos deixa de perguntar.
      ...(m.agentId ? { agentId: m.agentId, ...(work.auto && !m.codex ? { forceAuto: true } : {}) } : perms),
      ...(m === lead && checks.length ? { selfCheck: checks } : {}),
      ...(m.role === "rev" ? { sonar: "analyze" } : {}),
      // As Ações do projeto ficam com quem conversa com você (as que mandam algo para fora pedem confirmação)
      ...(m === lead && project.actions?.length ? { actions: project.actions } : {}),
      // Os conectores do Malha (navegador, e-mail) também
      ...(m === lead && project.connectors?.length ? { connectors: project.connectors } : {}),
    };
  };
  return {
    version: GRAPH_SCHEMA_VERSION,
    id: squadGraphId(project.id),
    name: t("Time de {name}", { name: project.name }),
    entry: SQUAD_CHAT,
    nodes: [
      { id: SQUAD_CHAT, type: "chat", label: t("Conversa"), instructions: "", memory: true, readFiles: true, position: { x: -400, y: 0 } },
      node(lead, 0, 0),
      ...helpers.map((m, i) => node(m, 380, i * 220 - ((helpers.length - 1) * 220) / 2)),
    ],
    // O chat entrega cada pedido a quem conversa com você; ele chama os outros quando quiser.
    edges: [
      { id: `${SQUAD_CHAT}-${lead.nodeId}`, from: SQUAD_CHAT, to: lead.nodeId },
      ...helpers.map((m) => ({ id: `${lead.nodeId}-chama-${m.nodeId}`, from: lead.nodeId, to: m.nodeId, kind: "call" })),
      // Passagens: um ajudante passa para outro (Time › Passagens). Quem está no meio da fila não é chamado de volta.
      ...passes.map((p) => ({ id: `${p.from.nodeId}-passa-${p.to.nodeId}`, from: p.from.nodeId, to: p.to.nodeId, kind: "call" })),
    ],
    // Teto de chamadas por pedido: um líder que chamasse os outros em laço gastaria tokens sem fim.
    limits: { maxVisitsPerNode: 5, maxCalls: 12, ...(passes.length ? { maxHandoffs: work.maxHandoffs } : {}) },
  };
}

/**
 * O pipeline de uma tarefa agendada: as etapas em ordem (cada uma com alguém do time), depois a aprovação (se houver)
 * e quem fez a primeira etapa faz o que foi aprovado. Roda numa cópia do projeto, sem ninguém acompanhando: quem
 * edita trabalha no Automático (push, PR e o que é fora da pasta continuam esperando você).
 */
export function scheduledGraph(project: Project, squad: Pick<Squad, "members" | "lead">, task: { id: string; name: string; steps: ReadonlyArray<{ member: string; text: string }>; approval: string }): unknown {
  const memberOf = (key: string) => squad.members.find((m) => m.key === key) ?? squad.lead;
  const total = task.steps.length;
  const node = (m: SquadMember, id: string, prompt: string, x: number) => {
    const perms =
      m.role === "org"
        ? { permissionMode: "dontAsk", allowedTools: ["Read", "Glob", "Grep"] }
        : m.role === "rev"
          ? { permissionMode: "dontAsk", allowedTools: ["Read", "Glob", "Grep", "Bash(git diff:*)", "Bash(git status:*)", "Bash(git log:*)"] }
          : { permissionMode: "auto", allowedTools: [] };
    const own = m.agentId || !m.role || m.role === "dev" ? "" : CALLED[m.role]();
    return {
      id,
      type: "agent",
      label: m.name,
      role: m.name,
      position: { x, y: 0 },
      systemPrompt: [own, prompt].filter(Boolean).join("\n\n"),
      ...(m.agentId ? { agentId: m.agentId, ...(!m.codex ? { forceAuto: true } : {}) } : perms),
    };
  };
  const steps = task.steps.map((s, i) =>
    node(
      memberOf(s.member),
      `etapa-${i + 1}`,
      [
        t("Esta é a etapa {i} de {n} da tarefa agendada \"{name}\", rodando sozinha numa cópia do projeto {project}.", { i: i + 1, n: total, name: task.name, project: project.name }),
        t("Faça só isto: {text}", { text: s.text }),
        t("Ninguém acompanha agora: não pergunte; decida pelo mais seguro e diga no fim o que fez, o que encontrou e o que ficou de fora."),
      ].join("\n"),
      i * 320,
    ),
  );
  const nodes: unknown[] = [...steps];
  const edges: unknown[] = [];
  for (let i = 1; i < steps.length; i++) edges.push({ id: `e${i}`, from: steps[i - 1]!.id, to: steps[i]!.id });
  let last = steps.at(-1)!.id;
  if (task.approval.trim()) {
    const first = memberOf(task.steps[0]!.member);
    nodes.push({ id: "aprovacao", type: "gate", label: t("Aprovação"), prompt: task.approval.trim(), position: { x: steps.length * 320, y: 0 } });
    nodes.push(node(first, "depois", t("A pessoa aprovou: {approval}. Faça isso agora com o que as etapas anteriores deixaram na pasta, e diga no fim o que fez (com o link, se abriu um PR).", { approval: task.approval.trim() }), (steps.length + 1) * 320));
    edges.push({ id: "e-aprovacao", from: last, to: "aprovacao" }, { id: "e-depois", from: "aprovacao", to: "depois" });
    last = "depois";
  }
  nodes.push({ id: "fim", type: "end", label: t("Fim"), position: { x: (nodes.length + 1) * 320, y: 0 } });
  edges.push({ id: "e-fim", from: last, to: "fim" });
  return {
    version: GRAPH_SCHEMA_VERSION,
    id: `agendada-${task.id}`,
    name: task.name,
    entry: steps[0]!.id,
    nodes,
    edges,
    limits: { maxVisitsPerNode: 2 },
  };
}

// ── "@nome": a mensagem para um agente do time ──

const fold = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();

/**
 * "@Revisor confere isso" → o Revisor e "confere isso". Sem "@" no começo, `null`; com um nome que não é do time,
 * `unknown` com o que veio depois do "@".
 */
export function mentionOf(text: string, members: SquadMember[]): { member: SquadMember; rest: string } | { unknown: string } | null {
  const v = text.trimStart();
  if (!v.startsWith("@")) return null;
  const body = fold(v.slice(1).normalize("NFC"));
  // O nome mais longo primeiro: "Revisor de segurança" antes de "Revisor".
  for (const m of [...members].sort((a, b) => b.name.length - a.name.length)) {
    const n = fold(m.name.normalize("NFC"));
    const next = body.charAt(n.length);
    if (body.startsWith(n) && (next === "" || /[\s,:;.!?]/.test(next))) {
      return { member: m, rest: v.slice(1 + m.name.normalize("NFC").length).replace(/^[\s,:;]+/, "").trim() };
    }
  }
  const token = /^@(\S*)/.exec(v)?.[1] ?? "";
  // "@src/app.ts": cita um arquivo, não um agente; a mensagem segue normal.
  if (/[./\\]/.test(token)) return null;
  return { unknown: token };
}

/** Os nomes do time que começam com o que foi digitado depois do "@" (para sugerir). */
export function mentionSuggestions(text: string, members: SquadMember[]): SquadMember[] {
  const m = /^@([^\s]*)$/.exec(text.trimStart());
  if (!m) return [];
  const typed = fold(m[1]!);
  return members.filter((x) => fold(x.name).startsWith(typed) || fold(x.name).split(/\s+/).some((w) => w.startsWith(typed)));
}

// ── Regras do time: uma seção do CLAUDE.md do projeto, que todo agente recebe em cada pedido ──

export const RULES_HEADING = "## Regras do time";

/** Os itens "- " de uma seção "## …" do CLAUDE.md (vazio se ela não existe). */
export function readSection(md: string, heading: string): string[] {
  const lines = md.split(/\r?\n/);
  const start = lines.findIndex((l) => l.trim() === heading);
  if (start < 0) return [];
  const out: string[] = [];
  for (const l of lines.slice(start + 1)) {
    if (/^#{1,2}\s/.test(l)) break;
    const m = /^\s*[-*]\s+(.*\S)\s*$/.exec(l);
    if (m) out.push(m[1]!);
  }
  return out;
}

/** O CLAUDE.md com a seção `heading` trocada por estes itens (criada no fim, se não existir). */
export function writeSection(md: string, heading: string, items: string[]): string {
  const lines = md.split(/\r?\n/);
  const start = lines.findIndex((l) => l.trim() === heading);
  const block = [heading, "", ...items.map((r) => `- ${r.replace(/\s+/g, " ").trim()}`)];
  if (start < 0) {
    const body = md.replace(/\s+$/, "");
    return `${body ? `${body}\n\n` : ""}${block.join("\n")}\n`;
  }
  let end = lines.length;
  for (let i = start + 1; i < lines.length; i++) {
    if (/^#{1,2}\s/.test(lines[i]!)) {
      end = i;
      break;
    }
  }
  const after = lines.slice(end);
  return [...lines.slice(0, start), ...block, ...(after.length ? ["", ...after] : [])].join("\n").replace(/\n*$/, "\n");
}

/** As regras (itens "- ") da seção de regras do CLAUDE.md. */
export const readRules = (md: string): string[] => readSection(md, RULES_HEADING);
/** O CLAUDE.md com a seção de regras trocada por `rules` (criada no fim, se não existir). */
export const writeRules = (md: string, rules: string[]): string => writeSection(md, RULES_HEADING, rules);

// ── Lições do time no repositório: o que cada um aprendeu, versionado com o código (vale para quem clonar) ──

export const LESSONS_HEADING = "## Lições do time";

/** "Dev: nunca use any", na ordem do time; lições repetidas entre membros entram uma vez por membro. */
export function teamLessonLines(members: Pick<SquadMember, "name" | "nodeId">[], lessonsOf: (nodeId: string) => { text: string; enabled: boolean }[]): string[] {
  const out: string[] = [];
  for (const m of members) {
    const seen = new Set<string>();
    for (const l of lessonsOf(m.nodeId)) {
      const text = l.text.replace(/\s+/g, " ").trim();
      if (!l.enabled || !text || seen.has(text)) continue;
      seen.add(text);
      out.push(`${m.name}: ${text}`);
    }
  }
  return out;
}

// ── O que está sendo digitado no fim da mensagem (para sugerir) ──

export type Typing = { kind: "command"; query: string } | { kind: "mention"; query: string; start: number; atStart: boolean } | null;

/** "/re" é um comando; "@rev" no começo, um agente ou arquivo; "@src/a" no meio, um arquivo. */
export function typingAt(text: string): Typing {
  const cmd = /^\/(\S*)$/.exec(text);
  if (cmd) return { kind: "command", query: cmd[1]!.toLowerCase() };
  const m = /(^|\s)@([^\s@]*)$/.exec(text);
  if (!m) return null;
  const start = m.index + m[1]!.length;
  return { kind: "mention", query: m[2]!, start, atStart: text.slice(0, start).trim() === "" };
}
