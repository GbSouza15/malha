// Aba Segurança (SonarQube + ZAP)
const en: Record<string, string> = {
  "SonarQube no código e ZAP no app": "SonarQube on the code and ZAP on the app",
  "Ainda não conferido.": "Not checked yet.",
  Alta: "High",
  Média: "Medium",
  Baixa: "Low",
  Info: "Info",
  "App rodando": "Running app",
  "As conferências rodam neste computador. Os achados são de ferramentas automáticas: o time confere no código antes de mudar.":
    "Checks run on this computer. Findings come from automated tools: the team checks the code before changing it.",
  "Como corrigir:": "How to fix:",
  "Conferir de novo": "Check again",
  "Configurar o SonarQube": "Set up SonarQube",
  "Corrigir o alto com o {lead}": "Fix the high one with {lead}",
  "Corrigir os {n} altos com o {lead}": "Fix the {n} high ones with {lead}",
  "Endereço do app": "App address",
  "Manda ataques de verdade ao app; pede confirmação": "Sends real attacks to the app; asks for confirmation",
  "Nada apontado nas últimas conferências.": "Nothing found in the latest checks.",
  "Passiva: só navega e observa as respostas. Roda no Docker.": "Passive: only browses and watches the responses. Runs in Docker.",
  "Pedir correção": "Ask for a fix",
  "Suba o app no Terminal ou escreva o endereço.": "Start the app in the Terminal or type its address.",
  "Só buscar o que já foi analisado": "Only fetch what was already analyzed",
  "Só endereços deste computador (localhost): varrer um site de outra pessoa sem autorização é ataque.":
    "Only addresses on this computer (localhost): scanning someone else's site without permission is an attack.",
  "Só para o app rodando neste computador (localhost)": "Only for the app running on this computer (localhost)",
  "Varredura ativa em {url}?\n\nO ZAP vai mandar ataques de verdade (injeção, XSS…) para o app: pode criar, mudar ou apagar dados dele. Use só no app em desenvolvimento, com dados de teste. Leva vários minutos.":
    "Active scan on {url}?\n\nZAP will send real attacks (injection, XSS…) to the app: it may create, change or delete its data. Use it only on the app in development, with test data. It takes several minutes.",
  "Varredura ativa…": "Active scan…",
  "a revisar": "to review",
  "analisando…": "analyzing…",
  "conferindo…": "checking…",
  "o código no SonarQube e o app rodando no ZAP": "the code in SonarQube and the running app in ZAP",
  passiva: "passive",
  "sem gate": "no gate",
  "varredura ativa": "active scan",
  "{n} achados · quality gate {gate} · {time}": "{n} findings · quality gate {gate} · {time}",
  "{n} achados · {mode} · {time}": "{n} findings · {mode} · {time}",
  "{n} achados, do mais grave para o menos": "{n} findings, most severe first",
};

export default en;
