import { useEditor } from "../state/editor";
import { useUi } from "../state/ui";
import { isCallEdge } from "./flow";

export type ChatMode = "direct" | "team";

/** O pipeline aberto é uma conversa (tem bloco de chat)? "team" quando o chat escolhe quem chamar. */
export function useChatMode(): ChatMode | null {
  return useEditor((s) => {
    const chat = s.nodes.find((n) => n.data.spec.type === "chat");
    if (!chat) return null;
    return s.edges.some((e) => e.source === chat.id && isCallEdge(e)) ? "team" : "direct";
  });
}

/** Pedidos de permissão e aprovação aparecem dentro da conversa: no modo conversa e na área de agentes. */
export function useAsksInChat(): boolean {
  const mode = useChatMode();
  const view = useUi((s) => s.view);
  return view === "agents" || view === "team" || (view === "pipelines" && mode !== null);
}
