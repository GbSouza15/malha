// Projetos (ProjectsView, seletor na barra lateral, campo no agente, avisos).
const en: Record<string, string> = {
  "Escolher…": "Choose…",
  "Tudo o que rodar dentro desta pasta passa a ser deste projeto, e os agentes que trabalharem nela recebem a memória do projeto.":
    "Everything that runs inside this folder belongs to this project, and the agents working in it receive the project memory.",
  "Cancelar": "Cancel",
  "Apagar o projeto \"{name}\"?\n\nSó o projeto some: os agentes dele viram gerais, e os pipelines, os arquivos e o histórico continuam.":
    "Delete the project \"{name}\"?\n\nOnly the project goes away: its agents become general, and pipelines, files and history stay.",
  "Mapear o projeto": "Map the project",
  "Todo agente que trabalhar na pasta deste projeto recebe este texto antes de começar: o que é, as tecnologias, a estrutura, os comandos, as convenções e os cuidados. Você pode editar à vontade. Fica só no Malha.":
    "Every agent that works in this project's folder receives this text before starting: what it is, the technologies, the structure, the commands, the conventions and the caveats. Edit it freely. It stays in Malha only.",
  "Projetos": "Projects",
  "Um espaço de trabalho por aplicação: a pasta dela, os agentes e pipelines dela, e a memória que todo agente recebe.":
    "One workspace per application: its folder, its agents and pipelines, and the memory every agent receives.",
  "Nenhum projeto ainda. Crie um para cada aplicação em que você trabalha: os agentes passam a conhecer o projeto antes de mexer nele.":
    "No projects yet. Create one for each application you work on: agents get to know the project before touching it.",
  "Memória do projeto salva.": "Project memory saved.",
  "Memória do projeto pronta.": "Project memory ready.",
  "O mapeamento não terminou; a memória anterior continua.": "Mapping didn't finish; the previous memory stays.",
  "Todos os projetos": "All projects",
  "Projeto": "Project",
  "Geral (serve a todos os projetos)": "General (serves every project)",
  "Um agente de projeto recebe a memória do projeto e aparece só nele.": "A project agent receives the project memory and only shows up in that project.",
  // ── Memória do projeto (engrenagem) ──
  "Memória do projeto": "Project memory",
  "Um resumo do projeto que todo agente recebe. Fica só no Malha, não no repositório.": "A summary of the project that every agent receives. It stays in Malha, not in the repository.",
  "Ainda sem memória. Mapeie o projeto ou escreva aqui.": "No memory yet. Map the project or write here.",
  "Um agente lê o repositório (sem mudar nada) e escreve o resumo": "An agent reads the repository (without changing anything) and writes the summary",
  "Mapeando…": "Mapping…",
  "Atualizar a memória": "Update the memory",
  "Salvar a memória": "Save the memory",
};
export default en;
