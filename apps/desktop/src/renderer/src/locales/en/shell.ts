// Canvas, ferramentas do canvas, anotações, menu lateral, diálogos de execução/aprovação/permissão e comandos de arquivo.
const en: Record<string, string> = {
  // CanvasTools
  "Seus agentes": "Your agents",
  Etapas: "Steps",
  Pronto: "Ready",
  Executar: "Run",
  Mover: "Move",
  Selecionar: "Select",
  Lápis: "Pencil",
  Nota: "Note",
  Retângulo: "Rectangle",
  Elipse: "Ellipse",
  Losango: "Diamond",
  Texto: "Text",
  Buscar: "Search",
  Forma: "Shape",
  Retas: "Straight",
  Curvas: "Curved",
  Zoom: "Zoom",
  Mapa: "Map",
  Organizar: "Arrange",
  Enquadrar: "Fit",

  // Canvas

  // Annotations
  Apagar: "Delete",
  P: "S",
  M: "M",
  G: "L",

  // Sidebar
  Menu: "Menu",
  simulado: "simulated",
  Início: "Home",
  Pipelines: "Pipelines",
  Agentes: "Agents",
  Gatilhos: "Triggers",
  Uso: "Usage",
  Arquivo: "File",
  "Novo pipeline": "New pipeline",
  Salvar: "Save",
  Execuções: "Runs",
  Histórico: "History",
  Nuvem: "Cloud",
  "A atualização já foi baixada": "The update has already been downloaded",
  "Atualizar para v{version}": "Update to v{version}",
  Entrar: "Sign in",
  Configurações: "Settings",
  "Procurar atualizações": "Check for updates",
  " · baixando v{version} {percent}%": " · downloading v{version} {percent}%",
  " · baixando v{version}…": " · downloading v{version}…",
  " · falha ao atualizar": " · update failed",

  // Dialogs
  "A pasta escolhida não muda: os agentes trabalham numa branch separada ({branch}) e você decide depois se integra. Precisa ser um repositório git com ao menos um commit; alterações não commitadas não entram.":
    "The chosen folder stays as it is: agents work on a separate branch ({branch}) and you decide later whether to merge it. It must be a git repository with at least one commit; uncommitted changes are left out.",
  'Executar a etapa "{name}"': 'Run step "{name}"',
  "Abrir configurações": "Open settings",
  Tarefa: "Task",
  "Escolher…": "Choose…",
  Cancelar: "Cancel",
  "Aprovação: {name}": "Approval: {name}",
  "Há mais 1 aprovação pendente em outros ramos.": "There's 1 more approval pending in other branches.",
  "Há mais {n} aprovações pendentes em outros ramos.": "There are {n} more approvals pending in other branches.",
  "Contexto (saída do nó anterior)": "Context (output of the previous step)",
  "Comentário (opcional)": "Comment (optional)",
  Reprovar: "Reject",
  Aprovar: "Approve",
  "{name} quer {action}": "{name} wants to {action}",
  "Isto não está marcado em “O que ele pode fazer”. A execução está pausada esperando você.":
    "This isn't checked under “What it can do”. The run is paused waiting for you.",
  "Há mais 1 pedido esperando depois deste.": "There's 1 more request waiting after this one.",
  "Há mais {n} pedidos esperando depois deste.": "There are {n} more requests waiting after this one.",
  Negar: "Deny",
  "Não pergunta de novo por exatamente isto até o fim desta execução": "Won't ask again for exactly this until the end of this run",
  "Permitir sempre nesta execução": "Always allow in this run",
  Permitir: "Allow",

  // App
  "Fechar aviso": "Dismiss notice",

  // state/editor
  'já existe um nó "{id}"': 'a step "{id}" already exists',

  // state/run
  "Não foi possível enviar a decisão: {error}": "Couldn't send the decision: {error}",
  "Não foi possível enviar a resposta: {error}": "Couldn't send the answer: {error}",

  // lib/flow
  Agente: "Agent",
  Comando: "Command",
  Verificação: "Check",
  Decisão: "Decision",
  Aprovação: "Approval",
  Fim: "End",
  Paralelo: "Parallel",
  Juntar: "Join",
  Chat: "Chat",
  Gatilho: "Trigger",
  'Nó "{id}"{where}: {message}': 'Step "{id}"{where}: {message}',
  'Aresta "{id}"{where}: {message}': 'Connection "{id}"{where}: {message}',
  Grafo: "Graph",
  "Novo agente": "New agent",
  agente: "agent",
  Dividir: "Split",
  sempre: "always",
  "pode chamar": "can call",
  paralelo: "parallel",
  senão: "otherwise",

  // lib/commands
  '"{name}" não é um pipeline (.json).': '"{name}" isn\'t a pipeline (.json).',
  "Este pipeline foi alterado na nuvem (em outro computador?) depois que você o abriu.\n\nOK = gravar por cima, descartando a versão da nuvem.\nCancelar = manter a da nuvem (abra-a de novo em Nuvem para ver as diferenças).":
    "This pipeline was changed in the cloud (on another computer?) after you opened it.\n\nOK = overwrite it, discarding the cloud version.\nCancel = keep the cloud version (open it again from Cloud to see the differences).",
};
export default en;
