// Linha do tempo (auditoria por projeto) e as decisões de aprovação no log da execução.
const en: Record<string, string> = {
  'Aprovado por você em "{node}"': 'Approved by you at "{node}"',
  'Aprovado por você em "{node}": {comment}': 'Approved by you at "{node}": {comment}',
  'Reprovado por você em "{node}"': 'Rejected by you at "{node}"',
  'Reprovado por você em "{node}": {comment}': 'Rejected by you at "{node}": {comment}',
  "Tudo o que aconteceu no projeto: execuções, aprovações, merges, PRs e lições, com quem fez e quanto custou":
    "Everything that happened in the project: runs, approvals, merges, PRs and lessons, who did it and what it cost",
  "{n} falharam": "{n} failed",
  Aprovações: "Approvals",
  Hoje: "Today",
  Ontem: "Yesterday",
  Mapeador: "Mapper",
  Memória: "Memory",
  "Nada aconteceu neste período ainda. Execute um pipeline ou converse com um agente e aparece aqui.":
    "Nothing happened in this period yet. Run a pipeline or talk to an agent and it shows up here.",
  Período: "Period",
  aprovação: "approval",
  aprovações: "approvals",
  execução: "run",
  execuções: "runs",
  lição: "lesson",
  lições: "lessons",
  rodando: "running",
  "{n} min": "{n} min",
};
export default en;
