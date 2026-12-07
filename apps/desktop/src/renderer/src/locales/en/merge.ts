// Merge com conflitos (MergePanel, state/merge) e pull request (ReviewView, lib/prBody).
const en: Record<string, string> = {
  "Aprovar": "Approve",
  "Editar": "Edit",
  "O merge acontece numa cópia temporária: a sua pasta e a sua branch só mudam ao concluir, e dá para desfazer depois.":
    "The merge happens in a temporary copy: your folder and branch only change when you finish, and you can undo it afterwards.",
  "Fechar": "Close",
  "Deu conflito com a sua branch. Abrir o merge para resolver (bloco a bloco ou com um agente)?":
    "It conflicts with your branch. Open the merge to resolve it (block by block or with an agent)?",
  "Fazer o merge de {source} em {target}? Você vê e resolve os conflitos antes de qualquer mudança na sua branch.":
    "Merge {source} into {target}? You see and resolve the conflicts before anything changes on your branch.",
  "Envia a branch para o remoto origin e abre o pull request com o GitHub CLI (o login que você já fez nele).":
    "Pushes the branch to the origin remote and opens the pull request with the GitHub CLI (using the login you already did there).",
  "Enviando…": "Sending…",
  "Abrir pull request": "Open pull request",
  "Cancelar": "Cancel",
};
export default en;
