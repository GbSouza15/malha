// Aprovação por agente (Inspector, MalhaNode, GateDialog).
const en: Record<string, string> = {
  "Precisa da minha aprovação": "Needs my approval",
  "Quando ele terminar, o fluxo espera você: aprovar segue; devolver com um pedido faz ele refazer; reprovar para a execução.":
    "When it finishes, the flow waits for you: approve to continue; send it back with a request to have it redo the work; reject to stop the run.",
  "Desligado, ele decide sozinho e o fluxo segue assim que ele termina.": "When off, it decides on its own and the flow continues as soon as it finishes.",
  "O trabalho dele passa pela sua aprovação antes de o fluxo seguir": "Its work goes through your approval before the flow continues",
  "Aprovação": "Approval",
  "Aprovar o trabalho de {name}": "Approve {name}'s work",
  "Há mais 1 aprovação pendente em outros ramos.": "There's 1 more approval pending in other branches.",
  "Há mais {n} aprovações pendentes em outros ramos.": "There are {n} more approvals pending in other branches.",
  "{name} terminou. O fluxo só segue depois da sua decisão.": "{name} finished. The flow only continues after your decision.",
  "O que ajustar (para devolver a {name})": "What to change (to send back to {name})",
  "Ex.: use mensagens de erro em inglês": "E.g.: use English error messages",
  "Para a execução aqui": "Stops the run here",
  "Reprovar e parar": "Reject and stop",
  "Ele refaz com o seu pedido (conta como mais uma visita da etapa)": "It redoes the work with your request (counts as another visit to the step)",
  "Devolver com o pedido": "Send back with request",
  "Aprovar e seguir": "Approve and continue",
};
export default en;
