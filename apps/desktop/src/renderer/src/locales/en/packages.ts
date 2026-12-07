// Pacotes .malha (exportar, importar, avisos que vêm do processo principal).
const en: Record<string, string> = {
  Exportar: "Export",
  "Veio de um pacote: preencha {keys} (Editar) antes de usar.": "Came from a package: fill in {keys} (Edit) before using it.",
  Documentos: "Documents",
  Importar: "Import",
  nova: "new",
  // Avisos da prévia (vêm do processo principal)
  "Este pacote traz ferramentas que rodam programas no seu computador quando um agente as usa. Confira os comandos e só importe de quem você confia.":
    "This package brings tools that run programs on your computer when an agent uses them. Check the commands and only import from people you trust.",
  "Algumas ferramentas precisam de chaves: preencha em Ferramentas depois de importar (até lá, os agentes que as usam não começam).":
    "Some tools need keys: fill them in Tools after importing (until then, agents that use them won't start).",
};
export default en;
