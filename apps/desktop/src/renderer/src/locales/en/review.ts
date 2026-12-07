// Revisão de código (components/ReviewView.tsx, state/review.ts) e a ligação com o painel da execução.
const en: Record<string, string> = {
  "Você": "You",
  "Desfazer este trecho em {path}?\n\nVira um commit seu na branch da run; dá para refazer pedindo ao agente.":
    "Undo this hunk in {path}?\n\nIt becomes a commit of yours on the run's branch; you can redo it by asking the agent.",
  "Adicionar": "Add",
  "Arquivo binário: sem diff em texto.": "Binary file: no text diff.",
  "Nenhuma execução isolada esperando revisão. Rode um pipeline com “Isolar em um worktree git” marcado.":
    "No isolated run waiting for review. Run a pipeline with “Isolate in a git worktree” checked.",
  "Escolher…": "Choose…",
  "O que os agentes e as pessoas do time mudaram: verde entrou, vermelho saiu, e cada trecho diz quem fez.":
    "What the agents and your teammates changed: green came in, red went out, and each hunk says who did it.",
  "Atualizar": "Refresh",
  "Arquivos alterados": "Changed files",
  "Revisão de código: faça só estes ajustes no que você mudou, sem mexer no resto.\n\n{items}":
    "Code review: make only these changes to what you changed, without touching anything else.\n\n{items}",
};
export default en;
