import { parseGraph, type Graph } from "@malha/graph-schema";

// Modelos prontos de pipeline. Ficam embutidos no app (funcionam offline) e o servidor os serve de novo
// por /v1/templates, para a lista poder crescer sem uma nova versão do app.

export interface Template {
  id: string;
  title: string;
  /** Uma frase: para que serve. */
  summary: string;
  category: "basico" | "qualidade" | "planejamento" | "pesquisa" | "conversa" | "demo";
  /** Aproximação para o usuário saber o que esperar; o limite real é `limits.maxBudgetUsd` do pipeline. */
  usesAi: boolean;
  graph: Graph;
}

const READ_ONLY = ["Read", "Glob", "Grep"];

const RAW: Array<Omit<Template, "graph"> & { graph: unknown }> = [
  {
    id: "agente-unico",
    title: "Um agente",
    summary: "O mínimo: um agente executa a tarefa e o pipeline termina. Bom ponto de partida para montar o seu.",
    category: "basico",
    usesAi: true,
    graph: {
      version: 1,
      id: "agente-unico",
      name: "Um agente",
      description: "Um agente executa a tarefa, com leitura e edição de arquivos na pasta de trabalho.",
      entry: "agente",
      limits: { maxVisitsPerNode: 2, maxBudgetUsd: 1 },
      nodes: [
        {
          id: "agente",
          type: "agent",
          label: "Agente",
          role: "assistente de código",
          systemPrompt: "Você executa a tarefa pedida no diretório atual. Seja direto e, ao final, resuma o que fez.",
          allowedTools: ["Read", "Write", "Edit", "Glob", "Grep"],
          permissionMode: "acceptEdits",
        },
        { id: "fim", type: "end", label: "Concluído" },
      ],
      edges: [{ id: "agente-fim", from: "agente", to: "fim" }],
    },
  },
  {
    id: "dev-teste-revisao",
    title: "Dev, testes e revisão",
    summary: "Um agente implementa, os testes rodam, um revisor aprova ou devolve, e você dá a palavra final. Corrige sozinho até passar.",
    category: "qualidade",
    usesAi: true,
    graph: {
      version: 1,
      id: "dev-teste-revisao",
      name: "Dev, testes e revisão",
      description:
        "Ciclo completo: implementa → roda os testes (ajuste o comando para o seu projeto) → revisão → aprovação humana. Falhas voltam ao desenvolvedor.",
      entry: "dev",
      limits: { maxVisitsPerNode: 4, maxBudgetUsd: 3 },
      nodes: [
        {
          id: "dev",
          type: "agent",
          label: "Dev",
          role: "desenvolvedor",
          systemPrompt:
            "Você implementa a tarefa no diretório atual, com testes. Se receber a saída de testes que falharam ou os problemas apontados pelo revisor, corrija-os. Seja conciso e, ao final, resuma o que mudou.",
          allowedTools: ["Read", "Write", "Edit", "Glob", "Grep", "Bash"],
          permissionMode: "acceptEdits",
        },
        { id: "test", type: "command", label: "Testes", command: "npm test", timeoutMs: 180000 },
        {
          id: "rev",
          type: "agent",
          label: "Revisor",
          role: "revisor de código, rigoroso e somente-leitura",
          systemPrompt:
            "Leia o código alterado e procure erros, casos de borda e riscos. Reprove (approved=false) SOMENTE se houver problema 'blocker' ou 'major'; problemas 'minor' não reprovam, apenas liste-os.",
          allowedTools: READ_ONLY,
          permissionMode: "dontAsk",
          outputSchema: {
            type: "object",
            properties: {
              approved: { type: "boolean" },
              issues: {
                type: "array",
                items: {
                  type: "object",
                  properties: { severity: { enum: ["blocker", "major", "minor"] }, description: { type: "string" } },
                  required: ["severity", "description"],
                },
              },
            },
            required: ["approved", "issues"],
          },
        },
        { id: "aprovacao", type: "gate", label: "Aprovação humana", prompt: "Código revisado e com testes passando. Aprovar?" },
        { id: "fim", type: "end", label: "Concluído" },
        { id: "desistiu", type: "end", label: "Reprovado por você", outcome: "failure" },
      ],
      edges: [
        { id: "dev-test", from: "dev", to: "test" },
        { id: "test-dev", from: "test", to: "dev", label: "falhou", condition: { path: "ok", equals: false } },
        { id: "test-rev", from: "test", to: "rev", label: "passou", condition: { path: "ok", equals: true } },
        { id: "rev-dev", from: "rev", to: "dev", label: "reprovado", condition: { path: "approved", equals: false } },
        { id: "rev-gate", from: "rev", to: "aprovacao", label: "aprovado", condition: { path: "approved", equals: true } },
        { id: "gate-fim", from: "aprovacao", to: "fim", label: "aprovou", condition: { path: "approved", equals: true } },
        { id: "gate-no", from: "aprovacao", to: "desistiu", label: "reprovou", condition: { path: "approved", equals: false } },
      ],
    },
  },
  {
    id: "corrigir-sonarqube",
    title: "Corrigir o que o SonarQube aponta",
    summary:
      "Um agente recebe os problemas que o SonarQube aponta no projeto, corrige os mais graves e sugere o resto; depois a verificação analisa de novo e, se o quality gate reprovar, ele recebe a lista e continua. Precisa do SonarQube conectado (sem ele, o agente segue sem a lista e a verificação é pulada).",
    category: "qualidade",
    usesAi: true,
    graph: {
      version: 1,
      id: "corrigir-sonarqube",
      name: "Corrigir o que o SonarQube aponta",
      description: "O agente corrige o que o SonarQube aponta; a verificação analisa de novo e devolve o que ainda falta.",
      entry: "corrigir",
      limits: { maxVisitsPerNode: 3, maxBudgetUsd: 3 },
      nodes: [
        {
          id: "corrigir",
          type: "agent",
          label: "Corrigir",
          role: "desenvolvedor",
          systemPrompt:
            "Você melhora a qualidade do código no diretório atual a partir do que o SonarQube aponta. Corrija primeiro os problemas mais graves, um de cada vez, sem mudar o comportamento e sem apagar nem desativar testes. Se receber o resultado de uma verificação com `problemas`, corrija exatamente o que está listado. Ao final, liste o que corrigiu (arquivo e regra) e o que sugere para depois.",
          allowedTools: ["Read", "Write", "Edit", "Glob", "Grep", "Bash"],
          permissionMode: "acceptEdits",
          sonar: "analyze",
        },
        {
          id: "conferir",
          type: "check",
          label: "SonarQube de novo",
          checks: [{ kind: "sonar" }, { kind: "tests" }],
          compare: false,
          failOn: "fail",
        },
        { id: "fim", type: "end", label: "Concluído" },
      ],
      edges: [
        { id: "corrigir-conferir", from: "corrigir", to: "conferir" },
        { id: "conferir-corrigir", from: "conferir", to: "corrigir", label: "ainda falta", condition: { path: "passou", equals: false } },
        { id: "conferir-fim", from: "conferir", to: "fim", label: "ok", condition: { path: "passou", equals: true } },
      ],
    },
  },
  {
    id: "implementar-verificar",
    title: "Implementar e verificar",
    summary:
      "Um agente implementa e uma verificação roda testes, tipos, lint e busca de segredos, comparando com o projeto antes das mudanças. Se algo piorar, ele recebe a lista e corrige.",
    category: "qualidade",
    usesAi: true,
    graph: {
      version: 1,
      id: "implementar-verificar",
      name: "Implementar e verificar",
      description: "Dev implementa; a verificação compara testes, tipos e lint com antes das mudanças e devolve o que piorou.",
      entry: "dev",
      limits: { maxVisitsPerNode: 4, maxBudgetUsd: 3 },
      nodes: [
        {
          id: "dev",
          type: "agent",
          label: "Dev",
          role: "desenvolvedor",
          systemPrompt:
            "Você implementa a tarefa no diretório atual. Se receber o resultado de uma verificação com `problemas`, corrija exatamente o que está listado sem apagar nem desativar testes. Ao final, resuma o que mudou.",
          allowedTools: ["Read", "Write", "Edit", "Glob", "Grep", "Bash"],
          permissionMode: "acceptEdits",
        },
        {
          id: "verificar",
          type: "check",
          label: "Verificação",
          checks: [{ kind: "tests" }, { kind: "types" }, { kind: "lint" }, { kind: "secrets" }],
          compare: true,
          failOn: "worse",
        },
        { id: "fim", type: "end", label: "Concluído" },
      ],
      edges: [
        { id: "dev-verificar", from: "dev", to: "verificar" },
        { id: "verificar-dev", from: "verificar", to: "dev", label: "piorou", condition: { path: "passou", equals: false } },
        { id: "verificar-fim", from: "verificar", to: "fim", label: "ok", condition: { path: "passou", equals: true } },
      ],
    },
  },
  {
    id: "revisao-paralela",
    title: "Revisão em paralelo",
    summary: "Três revisores (segurança, qualidade e testes) leem o código ao mesmo tempo e um quarto agente junta tudo num relatório.",
    category: "qualidade",
    usesAi: true,
    graph: {
      version: 1,
      id: "revisao-paralela",
      name: "Revisão em paralelo",
      description:
        "Fork com três revisores somente-leitura (segurança, qualidade, testes) e um sintetizador. Não altera arquivos; gasta menos tempo que revisar em sequência.",
      entry: "abre",
      limits: { maxVisitsPerNode: 2, maxBudgetUsd: 3 },
      nodes: [
        { id: "abre", type: "fork", label: "Abre as revisões", isolate: false },
        {
          id: "seguranca",
          type: "agent",
          label: "Segurança",
          role: "revisor de segurança",
          systemPrompt:
            "Revise o código do diretório atual (ou o que a tarefa indicar) só pelo ângulo de segurança: injeção, segredos no código, validação de entrada, permissões, dependências suspeitas. Liste cada achado com arquivo, linha e gravidade. Não altere arquivos.",
          allowedTools: READ_ONLY,
          permissionMode: "dontAsk",
        },
        {
          id: "qualidade",
          type: "agent",
          label: "Qualidade",
          role: "revisor de qualidade de código",
          systemPrompt:
            "Revise o código só pelo ângulo de qualidade: legibilidade, duplicação, tratamento de erros, nomes, complexidade desnecessária. Liste cada achado com arquivo, linha e gravidade. Não altere arquivos.",
          allowedTools: READ_ONLY,
          permissionMode: "dontAsk",
        },
        {
          id: "testes",
          type: "agent",
          label: "Testes",
          role: "revisor de testes",
          systemPrompt:
            "Avalie só a cobertura e a qualidade dos testes: o que está sem teste, casos de borda esquecidos, testes frágeis. Liste cada achado com arquivo e gravidade. Não altere arquivos.",
          allowedTools: READ_ONLY,
          permissionMode: "dontAsk",
        },
        { id: "junta", type: "join", label: "Espera os três" },
        {
          id: "relatorio",
          type: "agent",
          label: "Relatório",
          role: "sintetizador de revisões",
          systemPrompt:
            "Você recebe o resultado de três revisões (em 'results'). Se algum ramo falhou (ver 'failed'), diga qual. Produza um relatório único em português: resumo em 3 linhas, depois os achados por gravidade (blocker, major, minor), sem repetir o que foi apontado por mais de um revisor.",
          allowedTools: [],
          permissionMode: "dontAsk",
        },
        { id: "fim", type: "end", label: "Relatório pronto" },
      ],
      edges: [
        { id: "abre-seg", from: "abre", to: "seguranca" },
        { id: "abre-qual", from: "abre", to: "qualidade" },
        { id: "abre-test", from: "abre", to: "testes" },
        { id: "seg-junta", from: "seguranca", to: "junta" },
        { id: "qual-junta", from: "qualidade", to: "junta" },
        { id: "test-junta", from: "testes", to: "junta" },
        { id: "junta-rel", from: "junta", to: "relatorio" },
        { id: "rel-fim", from: "relatorio", to: "fim" },
      ],
    },
  },
  {
    id: "planejar-implementar-revisar",
    title: "Planejar, aprovar e implementar",
    summary: "Um agente só planeja; você aprova o plano; outro implementa; um revisor confere. Nada é alterado antes da sua aprovação.",
    category: "planejamento",
    usesAi: true,
    graph: {
      version: 1,
      id: "planejar-implementar-revisar",
      name: "Planejar, aprovar e implementar",
      description: "O planejador só lê o código (modo plano). Depois do seu OK, o implementador edita e o revisor confere, voltando ao implementador se reprovar.",
      entry: "planeja",
      limits: { maxVisitsPerNode: 3, maxBudgetUsd: 4 },
      nodes: [
        {
          id: "planeja",
          type: "agent",
          label: "Planejador",
          role: "arquiteto de software",
          systemPrompt:
            "Leia o código e escreva um plano de implementação para a tarefa: arquivos a alterar, passos em ordem, riscos e como testar. Não altere nada.",
          allowedTools: READ_ONLY,
          permissionMode: "plan",
        },
        { id: "ok-plano", type: "gate", label: "Aprovar o plano", prompt: "Leia o plano acima. Pode implementar?" },
        {
          id: "implementa",
          type: "agent",
          label: "Implementador",
          role: "desenvolvedor",
          systemPrompt:
            "Implemente exatamente o plano aprovado, no diretório atual, com testes. Se receber problemas apontados pelo revisor, corrija-os. Ao final, resuma o que mudou.",
          allowedTools: ["Read", "Write", "Edit", "Glob", "Grep", "Bash"],
          permissionMode: "acceptEdits",
        },
        {
          id: "revisa",
          type: "agent",
          label: "Revisor",
          role: "revisor de código somente-leitura",
          systemPrompt:
            "Confira se a implementação segue o plano e não tem erros graves. Reprove (approved=false) só por problema 'blocker' ou 'major'.",
          allowedTools: READ_ONLY,
          permissionMode: "dontAsk",
          outputSchema: {
            type: "object",
            properties: { approved: { type: "boolean" }, issues: { type: "array", items: { type: "string" } } },
            required: ["approved", "issues"],
          },
        },
        { id: "fim", type: "end", label: "Concluído" },
        { id: "cancelado", type: "end", label: "Plano rejeitado", outcome: "failure" },
      ],
      edges: [
        { id: "plano-gate", from: "planeja", to: "ok-plano" },
        { id: "gate-impl", from: "ok-plano", to: "implementa", label: "aprovou", condition: { path: "approved", equals: true } },
        { id: "gate-no", from: "ok-plano", to: "cancelado", label: "rejeitou", condition: { path: "approved", equals: false } },
        { id: "impl-rev", from: "implementa", to: "revisa" },
        { id: "rev-impl", from: "revisa", to: "implementa", label: "reprovado", condition: { path: "approved", equals: false } },
        { id: "rev-fim", from: "revisa", to: "fim", label: "aprovado", condition: { path: "approved", equals: true } },
      ],
    },
  },
  {
    id: "pesquisar-analisar",
    title: "Pesquisar e analisar",
    summary:
      "Um pesquisador busca na internet e junta os dados com as fontes; um analista compara, calcula e escreve um relatório em Markdown; um checador confere o relatório nas fontes e manda pesquisar de novo o que não bate. Não mexe no seu código: só cria o relatório.",
    category: "pesquisa",
    usesAi: true,
    graph: {
      version: 1,
      id: "pesquisar-analisar",
      name: "Pesquisar e analisar",
      description:
        "Pesquisa na internet → análise com relatório (relatorio-pesquisa.md na pasta de trabalho) → checagem das fontes. Se a checagem reprovar, volta ao pesquisador com o que falta.",
      entry: "pesquisa",
      limits: { maxVisitsPerNode: 3, maxBudgetUsd: 3 },
      nodes: [
        {
          id: "pesquisa",
          type: "agent",
          label: "Pesquisador",
          role: "pesquisador",
          systemPrompt:
            "Pesquise na internet o que a tarefa pede. Faça várias buscas com termos diferentes (em português e em inglês, se ajudar), abra as páginas mais confiáveis (fontes oficiais, estudos, documentação, veículos reconhecidos) e anote os dados concretos: números, datas, nomes, preços, citações curtas. Para cada dado, guarde o link e a data da fonte. Se receber o que o checador apontou, pesquise só o que falta ou não bateu. Não tire conclusões: entregue os achados organizados por tema, cada um com a fonte, e diga o que não encontrou.",
          allowedTools: ["WebSearch", "WebFetch"],
          permissionMode: "dontAsk",
        },
        {
          id: "analise",
          type: "agent",
          label: "Analista",
          role: "analista de dados",
          systemPrompt:
            "Você recebe os achados do pesquisador, com as fontes. Analise: compare, calcule o que der (totais, médias, variação, ranking), aponte tendências, contradições entre fontes e lacunas. Escreva o relatório em Markdown no arquivo relatorio-pesquisa.md, na pasta de trabalho: resumo em até 5 linhas, os dados em tabelas, a análise, as conclusões com o grau de confiança de cada uma e a lista de fontes com os links. Se o arquivo já existir, atualize-o com os novos achados e as correções. Não use dado sem fonte. Ao final, responda com o resumo.",
          allowedTools: ["Read", "Write", "Edit", "Glob", "Grep"],
          permissionMode: "acceptEdits",
        },
        {
          id: "checa",
          type: "agent",
          label: "Checador",
          role: "checador de fatos, somente-leitura",
          systemPrompt:
            "Leia relatorio-pesquisa.md e confira as afirmações mais importantes abrindo as fontes citadas. Reprove (approved=false) só se um número ou fato importante não bate com a fonte, se uma conclusão não se sustenta nos dados ou se algo central está sem fonte. Em problems, diga o que está errado; em missing, o que precisa ser pesquisado de novo. Não altere arquivos.",
          allowedTools: ["Read", "Glob", "Grep", "WebFetch"],
          permissionMode: "dontAsk",
          outputSchema: {
            type: "object",
            properties: {
              approved: { type: "boolean" },
              problems: { type: "array", items: { type: "string" } },
              missing: { type: "array", items: { type: "string" } },
            },
            required: ["approved", "problems", "missing"],
          },
        },
        { id: "fim", type: "end", label: "Relatório pronto" },
      ],
      edges: [
        { id: "pesquisa-analise", from: "pesquisa", to: "analise" },
        { id: "analise-checa", from: "analise", to: "checa" },
        { id: "checa-fim", from: "checa", to: "fim", label: "conferido", condition: { path: "approved", equals: true } },
        { id: "checa-pesquisa", from: "checa", to: "pesquisa", label: "pesquisar de novo", condition: { path: "approved", equals: false } },
      ],
    },
  },
  {
    id: "demo-paralelo",
    title: "Demo sem IA: dois ramos em paralelo",
    summary: "Não usa agentes nem gasta nada: dois comandos rodam ao mesmo tempo em worktrees separados. Bom para conhecer o app.",
    category: "demo",
    usesAi: false,
    graph: {
      version: 1,
      id: "demo-paralelo",
      name: "Dois ramos em paralelo (demo sem IA)",
      description: "Dois comandos criam arquivos diferentes ao mesmo tempo; o join junta os resultados. Exige uma pasta com repositório git para isolar os ramos.",
      entry: "fork",
      limits: { maxVisitsPerNode: 3 },
      nodes: [
        { id: "fork", type: "fork", label: "Abre os ramos", isolate: true },
        {
          id: "ramo-a",
          type: "command",
          label: "Ramo A",
          command: "node -e \"setTimeout(() => require('fs').writeFileSync('parte-a.txt', 'feito pelo ramo A\\n'), 300)\"",
        },
        {
          id: "ramo-b",
          type: "command",
          label: "Ramo B",
          command: "node -e \"setTimeout(() => require('fs').writeFileSync('parte-b.txt', 'feito pelo ramo B\\n'), 300)\"",
        },
        { id: "join", type: "join", label: "Espera os dois" },
        { id: "fim", type: "end", label: "Tudo certo" },
        { id: "falha", type: "end", label: "Algum ramo falhou", outcome: "failure" },
      ],
      edges: [
        { id: "fork-a", from: "fork", to: "ramo-a" },
        { id: "fork-b", from: "fork", to: "ramo-b" },
        { id: "a-join", from: "ramo-a", to: "join" },
        { id: "b-join", from: "ramo-b", to: "join" },
        { id: "join-fim", from: "join", to: "fim", label: "ok", condition: { path: "ok", equals: true } },
        { id: "join-falha", from: "join", to: "falha", label: "falhou", condition: { path: "ok", equals: false } },
      ],
    },
  },
  {
    id: "conversa-dev",
    title: "Conversa com um dev",
    summary:
      "Você conversa com um agente que implementa. Cada pedido passa por uma verificação (testes, tipos, lint e segredos); se algo piorar, ele corrige antes de responder. Ele lembra do que já fez na conversa.",
    category: "conversa",
    usesAi: true,
    graph: {
      version: 1,
      id: "conversa-dev",
      name: "Conversa com um dev",
      description: "Chat direto com um dev; cada pedido passa pela verificação antes de voltar para você.",
      entry: "chat",
      limits: { maxVisitsPerNode: 4 },
      nodes: [
        { id: "chat", type: "chat", label: "Chat", instructions: "", memory: true, readFiles: true, maxCostPerMessageUsd: 2, position: { x: 0, y: 0 } },
        {
          id: "dev",
          type: "agent",
          label: "Dev",
          role: "desenvolvedor",
          systemPrompt:
            "Você atende os pedidos de uma pessoa, um de cada vez, no diretório atual. Faça só o que foi pedido. Se receber o resultado de uma verificação com `problemas`, corrija exatamente o que está listado, sem apagar nem desativar testes. Ao terminar, conte em poucas linhas o que mudou.",
          allowedTools: ["Read", "Write", "Edit", "Glob", "Grep", "Bash"],
          permissionMode: "acceptEdits",
          position: { x: 400, y: 0 },
        },
        {
          id: "verificar",
          type: "check",
          label: "Verificação",
          checks: [{ kind: "tests" }, { kind: "types" }, { kind: "lint" }, { kind: "secrets" }],
          compare: true,
          failOn: "worse",
          position: { x: 800, y: 0 },
        },
      ],
      edges: [
        { id: "chat-dev", from: "chat", to: "dev" },
        { id: "dev-verificar", from: "dev", to: "verificar" },
        { id: "verificar-dev", from: "verificar", to: "dev", label: "piorou", condition: { path: "passou", equals: false } },
        { id: "verificar-chat", from: "verificar", to: "chat", label: "ok", condition: { path: "passou", equals: true } },
      ],
    },
  },
  {
    id: "conversa-equipe",
    title: "Conversa com uma equipe",
    summary:
      "Você pede pelo chat e um coordenador decide quem chamar: o Dev implementa (e tudo o que ele faz passa pela verificação) e o Revisor revisa. Perguntas sobre o código ele responde sozinho, lendo o projeto.",
    category: "conversa",
    usesAi: true,
    graph: {
      version: 1,
      id: "conversa-equipe",
      name: "Conversa com uma equipe",
      description: "Chat coordenador com Dev e Revisor; toda mudança do Dev passa pela verificação antes de a resposta voltar.",
      entry: "chat",
      limits: { maxVisitsPerNode: 6 },
      nodes: [
        {
          id: "chat",
          type: "chat",
          label: "Chat",
          instructions:
            "Para mudar o código, chame o Dev com um pedido completo. Depois de uma mudança, peça ao Revisor para revisar; se ele apontar problemas importantes, chame o Dev de novo com a lista. Responda em português, direto ao ponto.",
          memory: true,
          readFiles: true,
          maxCostPerMessageUsd: 3,
          maxCallsPerMessage: 6,
          position: { x: 0, y: 100 },
        },
        {
          id: "dev",
          type: "agent",
          label: "Dev",
          role: "desenvolvedor",
          systemPrompt:
            "Você implementa o que o coordenador pedir, no diretório atual. Faça só o que foi pedido. Se receber o resultado de uma verificação com `problemas`, corrija exatamente o que está listado, sem apagar nem desativar testes. Ao terminar, conte em poucas linhas o que mudou e em quais arquivos.",
          allowedTools: ["Read", "Write", "Edit", "Glob", "Grep", "Bash"],
          permissionMode: "acceptEdits",
          position: { x: 400, y: 0 },
        },
        {
          id: "verificar",
          type: "check",
          label: "Verificação",
          checks: [{ kind: "tests" }, { kind: "types" }, { kind: "lint" }, { kind: "secrets" }],
          compare: true,
          failOn: "worse",
          position: { x: 800, y: 0 },
        },
        {
          id: "rev",
          type: "agent",
          label: "Revisor",
          role: "revisor de código",
          systemPrompt:
            "Você revisa as mudanças que o coordenador indicar (leia os arquivos citados no pedido). Aponte bugs, riscos e o que falta, com arquivo e linha, do mais grave ao menos grave. Se estiver bom, diga que está aprovado. Não altere arquivos.",
          allowedTools: READ_ONLY,
          permissionMode: "dontAsk",
          memory: false,
          position: { x: 400, y: 240 },
        },
      ],
      edges: [
        { id: "chat-dev", from: "chat", to: "dev", kind: "call" },
        { id: "chat-rev", from: "chat", to: "rev", kind: "call" },
        { id: "dev-verificar", from: "dev", to: "verificar" },
        { id: "verificar-dev", from: "verificar", to: "dev", label: "piorou", condition: { path: "passou", equals: false } },
        { id: "verificar-chat", from: "verificar", to: "chat", label: "ok", condition: { path: "passou", equals: true } },
      ],
    },
  },
];

/** Todos os modelos, já validados: um modelo inválido derruba o carregamento (e o teste), nunca chega ao usuário. */
export const TEMPLATES: Template[] = RAW.map((t) => ({ ...t, graph: parseGraph(t.graph) }));

export function findTemplate(id: string): Template | undefined {
  return TEMPLATES.find((t) => t.id === id);
}

export const CATEGORY_LABEL: Record<Template["category"], string> = {
  basico: "Básico",
  qualidade: "Qualidade",
  planejamento: "Planejamento",
  pesquisa: "Pesquisa",
  conversa: "Conversa",
  demo: "Demonstração",
};
