import type { ConversationSummary, Project, TelegramIncoming } from "../../../shared/api";
import { fenceExternal } from "../../../shared/tickets";
import { useAgents } from "../state/agents";
import { useChat } from "../state/chat";
import { useProjects } from "../state/projects";
import { bridge } from "./bridge";
import { errorText } from "./errors";
import { validateGraph } from "./flow";
import { loadPref } from "./prefs";
import { mentionOf, squadGraph, squadGraphId, squadOf } from "./squad";

// Mensagens do Telegram: viram pedido na Conversa do projeto pelo mesmo caminho de quando você digita (o time é
// montado aqui, como na tela). Com a Conversa daquele projeto aberta, a mensagem aparece nela; senão, vai para a
// conversa mais recente do projeto (ou uma nova). A resposta volta ao Telegram pelo main.

const say = (text: string) => void bridge.telegram.notify(text).catch(() => undefined);

async function projectOf(id: string): Promise<Project | null> {
  const s = useProjects.getState();
  if (!s.loaded) await s.load();
  return useProjects.getState().list.find((p) => p.id === id) ?? null;
}

async function conversationOf(project: Project, fresh: boolean): Promise<ConversationSummary> {
  const graphId = squadGraphId(project.id);
  if (!fresh) {
    const latest = (await bridge.chat.list(graphId)).find((c) => c.state === "active");
    if (latest) return latest;
  }
  return bridge.chat.create({ graphId, cwd: project.repo, isolate: "auto" });
}

export async function handleTelegram(m: TelegramIncoming): Promise<void> {
  const project = await projectOf(m.projectId);
  if (!project) return say("Não achei o projeto escolhido. Veja a lista com /projetos.");
  const graphId = squadGraphId(project.id);
  const open = useChat.getState().graphId === graphId;

  if (m.command === "nova") {
    if (open) {
      if (useChat.getState().busy) return say("Espere o pedido em andamento terminar (ou use /parar) para começar outra conversa.");
      await useChat.getState().select(null);
    } else {
      await conversationOf(project, true);
    }
    return say(`Nova conversa no projeto ${project.name}. Pode mandar o pedido.`);
  }

  const agents = useAgents.getState();
  if (!agents.loaded) await agents.load();
  const squad = squadOf(project, useAgents.getState().agents);
  const full = validateGraph(squadGraph(project, squad));
  if (!full.ok) return say(`O time deste projeto tem um problema: ${full.issues[0] ?? ""}. Corrija no Malha.`);

  // Encaminhada: é texto de outra pessoa, não um pedido seu.
  const body = m.forwarded ? `Recebi esta mensagem encaminhada pelo Telegram:\n${fenceExternal("mensagem_encaminhada", m.text)}` : m.text;
  const mention = m.forwarded ? null : mentionOf(body, squad.members);
  if (mention && "unknown" in mention) return say(`Ninguém no time se chama “${mention.unknown}”. No time: ${squad.members.map((x) => x.name).join(", ")}.`);
  const to = mention?.member;
  const only = to && to.key !== squad.lead.key ? validateGraph(squadGraph(project, squad, { to })) : undefined;
  const model = loadPref("malha.model").trim() || undefined;

  // O time já está trabalhando nesta conversa: vira recado, como quando você digita durante.
  const busyNote = async (conversationId: string) => {
    await bridge.chat.note(conversationId, (to ?? squad.lead).nodeId, mention ? mention.rest : body);
    say(`Recado entregue a ${(to ?? squad.lead).name}: entra no próximo passo, sem parar o que está fazendo.`);
  };

  if (open) {
    const chat = useChat.getState();
    if (chat.busy && chat.current) return busyNote(chat.current.id);
    if (!(await chat.send(body, model, [], only, "telegram"))) say("Não consegui começar o pedido. Veja o motivo no Malha.");
    return;
  }
  const conv = await conversationOf(project, false);
  if (conv.busy) return busyNote(conv.id);
  await bridge.chat.send({
    conversationId: conv.id,
    graph: only?.ok ? only.graph : full.graph,
    text: body,
    ...(model ? { model } : {}),
    ...(project.checks?.length ? { checks: project.checks } : {}),
    origin: "telegram",
  });
}

let subscribed = false;
export function initTelegramInbox(): void {
  if (subscribed) return;
  subscribed = true;
  bridge.telegram.onIncoming((m) => {
    handleTelegram(m).catch((err) => say(`Não deu: ${errorText(err)}`));
  });
}
