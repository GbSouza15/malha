// As Ações: o formato vem do pacote @malha/actions (o mesmo que o servidor do catálogo usa para conferir).
export * from "@malha/actions";
import type { ActionManifest } from "@malha/actions";

/** O que a tela e o processo de renderização veem de uma Ação instalada (nunca os valores das credenciais). */
export interface ActionPublic {
  manifest: ActionManifest;
  installedAt: string;
  /** Pede confirmação antes de o agente usar (só vale para as que mandam algo para fora). */
  confirm: boolean;
  /** Credenciais ainda sem valor: a Ação não roda até preencher. */
  missing: string[];
  /** Sem cofre no sistema, as credenciais ficaram sem cifra. */
  unencrypted?: boolean;
  /** Veio do catálogo do servidor (sem isto: das que vêm com o app, ou importada colando o JSON). */
  origin?: "catalog";
}

