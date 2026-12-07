import { ArrowLeft, Check, Globe, Mail, Search, Store, type LucideIcon } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import type { ActionManifest, McpServerPublic } from "../../../shared/api";
import { BUILTIN_ACTIONS } from "../../../shared/actions";
import { EMAIL_PRESETS, emailPreset, type EmailConfig, type EmailPresetId, type EmailStatus } from "../../../shared/email";
import { MCP_PRESETS, type McpPreset } from "../../../shared/mcp";
import { bridge } from "../lib/bridge";
import { errorText } from "../lib/errors";
import { t } from "../lib/i18n";
import { useActions } from "../state/actions";
import { useMcp } from "../state/mcp";
import { useUi } from "../state/ui";
import { McpEditor } from "./McpView";

// A Loja: um lugar só para ligar o time aos apps que você usa. Junta três jeitos de conectar que já existiam
// separados: os conectores do Malha (navegador, e-mail), as ferramentas MCP e as Ações. Instalar reusa as mesmas
// telas e as mesmas regras de cada um (credenciais cifradas, confirmação antes de mandar algo para fora).

type Kind = "conector" | "ferramenta" | "acao";
type Category = "Comunicação" | "Para programar" | "Dados" | "Trabalho em equipe" | "Pesquisa e documentação";
const CATEGORIES: Category[] = ["Comunicação", "Para programar", "Dados", "Trabalho em equipe", "Pesquisa e documentação"];

interface Item {
  id: string;
  kind: Kind;
  category: Category;
  name: string;
  description: string;
  icon?: LucideIcon;
  mcp?: McpPreset;
  action?: ActionManifest;
}

const KIND_LABEL: Record<Kind, string> = { conector: "Do Malha", ferramenta: "Ferramenta (MCP)", acao: "Ação" };

const NATIVE: Item[] = [
  {
    id: "c:navegador",
    kind: "conector",
    category: "Pesquisa e documentação",
    name: "Navegador",
    description: "O navegador embutido: o time abre sites, lê, clica e preenche, e você vê ao lado da conversa.",
    icon: Globe,
  },
  {
    id: "c:email",
    kind: "conector",
    category: "Comunicação",
    name: "E-mail",
    description: "Lê, busca e responde a sua caixa (Gmail, iCloud, Yahoo ou qualquer IMAP). Cada envio pede sua confirmação.",
    icon: Mail,
  },
];

// Os genéricos ("Outro programa", "Endereço") ficam na tela de Ferramentas, para quem já sabe o que quer.
const MCP_ITEMS: Item[] = MCP_PRESETS.filter((p) => p.group !== "Outro").map((p) => ({
  id: `m:${p.key}`,
  kind: "ferramenta",
  category: p.group as Category,
  name: p.name,
  description: p.description,
  mcp: p,
}));

const ACTION_ITEMS: Item[] = BUILTIN_ACTIONS.map((a) => ({ id: `a:${a.id}`, kind: "acao", category: "Comunicação", name: a.name, description: a.description, action: a }));

const ALL: Item[] = [...NATIVE, ...ACTION_ITEMS, ...MCP_ITEMS];

/** O pacote ou endereço que identifica uma ferramenta já adicionada a partir de um modelo. */
function mcpInstalled(p: McpPreset, list: McpServerPublic[]): boolean {
  if (p.input.transport === "http") return list.some((s) => s.url === p.input.url);
  const pkg = (p.input.args ?? []).find((a) => !a.startsWith("-"));
  return !!pkg && list.some((s) => s.command === p.input.command && (s.args ?? []).includes(pkg));
}

const plain = (x: string) => x.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();

/** A marca no nome: "E-mail: enviar (Resend)" → Resend; "Slack: mandar mensagem" → Slack. */
const brandOf = (name: string) => (/\(([^)]+)\)/.exec(name)?.[1] ?? name.split(":")[0] ?? name).replace(/[^A-Za-zÀ-ú0-9]/g, "") || "?";

function Logo({ item }: { item: Item }) {
  const Icon = item.icon;
  // Uma cor estável por nome, dentro da paleta do app
  const hue = [...item.name].reduce((h, c) => (h * 31 + c.charCodeAt(0)) % 360, 7);
  return (
    <span className={`store-logo is-${item.kind}`} style={Icon ? undefined : { ["--h" as string]: String(hue) }} aria-hidden>
      {Icon ? <Icon size={18} /> : brandOf(item.name).slice(0, 1).toUpperCase()}
    </span>
  );
}

export function StoreView() {
  const mcpList = useMcp((s) => s.list);
  const actions = useActions((s) => s.list);
  const [email, setEmail] = useState<EmailStatus | null>(null);
  const [query, setQuery] = useState("");
  const [cat, setCat] = useState<Category | "Tudo">("Tudo");
  const [open, setOpen] = useState<Item | null>(null);

  useEffect(() => {
    void useMcp.getState().load();
    void useActions.getState().load();
    bridge.email.status().then(setEmail, () => setEmail(null));
  }, []);

  const installedIds = useMemo(() => {
    const ids = new Set<string>(["c:navegador"]);
    if (email?.configured && email.hasPassword) ids.add("c:email");
    for (const it of MCP_ITEMS) if (it.mcp && mcpInstalled(it.mcp, mcpList)) ids.add(it.id);
    for (const a of actions) ids.add(`a:${a.manifest.id}`);
    return ids;
  }, [email, mcpList, actions]);

  const q = plain(query.trim());
  const shown = ALL.filter((it) => (cat === "Tudo" || it.category === cat) && (!q || plain(`${t(it.name)} ${t(it.description)} ${it.name}`).includes(q)));
  const goCatalog = () => useUi.setState({ actionsTab: "catalog", view: "actions" });

  if (open) {
    return (
      <main className="page mcp store">
        <div className="page-inner">
          <button className="store-back" onClick={() => setOpen(null)}>
            <ArrowLeft size={14} aria-hidden /> {t("Loja")}
          </button>
          <header className="store-detail-head">
            <Logo item={open} />
            <div>
              <h1>{t(open.name)}</h1>
              <p className="muted">{t(open.description)}</p>
            </div>
            <span className={`store-kind is-${open.kind}`}>{t(KIND_LABEL[open.kind])}</span>
          </header>
          <ItemDetail item={open} installed={installedIds.has(open.id)} email={email} onEmail={setEmail} onClose={() => setOpen(null)} />
        </div>
      </main>
    );
  }

  return (
    <main className="page mcp store">
      <div className="page-inner">
        <header className="page-head">
          <div>
            <h1>{t("Loja")}</h1>
            <p className="muted">
              {t("Ligue o time aos apps que você usa: e-mail, navegador, mensagens, issues, pagamentos, banco de dados. Tudo roda no seu computador; as chaves ficam cifradas aqui e o agente pede sua confirmação antes de mandar algo para fora.")}
            </p>
          </div>
        </header>

        <div className="store-bar">
          <label className="mcp-search">
            <Search size={13} aria-hidden />
            <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder={t("Procurar: e-mail, Slack, Stripe…")} aria-label={t("Procurar na Loja")} />
          </label>
          <div className="store-cats" role="tablist" aria-label={t("Categorias")}>
            {(["Tudo", ...CATEGORIES] as const).map((c) => (
              <button key={c} role="tab" aria-selected={cat === c} className={cat === c ? "on" : ""} onClick={() => setCat(c)}>
                {t(c)}
              </button>
            ))}
          </div>
        </div>

        {shown.length > 0 ? (
          <div className="store-grid">
            {shown.map((it) => {
              const done = installedIds.has(it.id);
              return (
                <button key={it.id} className="store-card" onClick={() => setOpen(it)}>
                  <div className="store-card-top">
                    <Logo item={it} />
                    <span className={`store-kind is-${it.kind}`}>{t(KIND_LABEL[it.kind])}</span>
                  </div>
                  <strong>{t(it.name)}</strong>
                  <span className="muted">{t(it.description)}</span>
                  <span className={`store-state${done ? " is-on" : ""}`}>
                    {done ? (
                      <>
                        <Check size={12} aria-hidden /> {it.id === "c:navegador" ? t("Incluído") : t("Instalado")}
                      </>
                    ) : (
                      t("Instalar")
                    )}
                  </span>
                </button>
              );
            })}
          </div>
        ) : (
          <p className="muted">{t("Nada com esse nome na Loja.")}</p>
        )}

        <section className="store-more">
          <Store size={16} aria-hidden />
          <div>
            <strong>{t("Não achou o app?")}</strong>
            <p className="muted">
              {t("O catálogo da comunidade tem Ações publicadas por outras pessoas. E qualquer servidor MCP entra em Ferramentas, pelo comando ou pelo endereço da documentação dele.")}
            </p>
          </div>
          <div className="row">
            <button onClick={goCatalog}>{t("Catálogo da comunidade")}</button>
            <button onClick={() => useUi.getState().setView("tools")}>{t("Outra ferramenta")}</button>
          </div>
        </section>
      </div>
    </main>
  );
}

function ItemDetail({ item, installed, email, onEmail, onClose }: { item: Item; installed: boolean; email: EmailStatus | null; onEmail(s: EmailStatus): void; onClose(): void }) {
  const setView = useUi((s) => s.setView);
  const notify = useUi((s) => s.notify);
  const [busy, setBusy] = useState(false);

  if (item.id === "c:navegador") {
    return (
      <section className="store-detail">
        <ul className="store-points">
          <li>{t("Ligue em Conversa → painel do time → Conectores. Quem conversa com você passa a poder abrir sites.")}</li>
          <li>{t("Ler uma página é livre. Clicar e digitar pedem sua liberação uma vez por site, a cada pedido; comprar, pagar ou excluir pedem sempre.")}</li>
          <li>{t("Senhas e dados de cartão nunca são preenchidos pelo agente: faça o login você mesmo no navegador, ele lembra.")}</li>
          <li>{t("Downloads ficam bloqueados e a página fecha sozinha depois de 10 minutos parada.")}</li>
        </ul>
        <div className="row">
          <button
            className="primary"
            onClick={() => {
              useUi.getState().setBrowserOpen(true);
              setView("team");
            }}
          >
            {t("Abrir o navegador")}
          </button>
        </div>
      </section>
    );
  }

  if (item.id === "c:email") return <EmailSetup status={email} onChange={onEmail} />;

  if (item.mcp) {
    const p = item.mcp;
    if (installed)
      return (
        <section className="store-detail">
          <p>{t("Já está nas suas ferramentas. Cada agente liga as que usa (em Agentes → Editar, ou no painel da etapa).")}</p>
          <div className="row">
            <button className="primary" onClick={() => setView("tools")}>
              {t("Ver em Ferramentas")}
            </button>
          </div>
        </section>
      );
    return (
      <section className="store-detail">
        <McpEditor initial={{ name: t(p.name), description: t(p.description), ...p.input, ...(p.needs ? { hint: t(p.needs) } : {}) }} onDone={onClose} />
      </section>
    );
  }

  if (item.action) {
    const a = item.action;
    const install = async () => {
      setBusy(true);
      try {
        if (await useActions.getState().install(a)) setView("actions");
      } catch (err) {
        notify({ kind: "error", text: errorText(err) });
      } finally {
        setBusy(false);
      }
    };
    return (
      <section className="store-detail">
        <ul className="store-points">
          <li>{t("Vai só para: {hosts}, por https.", { hosts: a.hosts.join(", ") })}</li>
          {a.sends && <li>{t("Manda algo para fora: o agente mostra o conteúdo inteiro e espera sua confirmação a cada uso.")}</li>}
          {a.credentials.length > 0 && <li>{t("Pede: {list}. Fica cifrado neste computador; o agente nunca vê.", { list: a.credentials.map((c) => c.label).join(", ") })}</li>}
          <li>{t("Depois de instalar, ligue nos projetos que vão usar, na Conversa → painel do time → Ações.")}</li>
        </ul>
        <div className="row">
          {installed ? (
            <button className="primary" onClick={() => setView("actions")}>
              {t("Ver em Ações")}
            </button>
          ) : (
            <button className="primary" disabled={busy} onClick={() => void install()}>
              {busy ? t("Instalando…") : t("Instalar")}
            </button>
          )}
        </div>
      </section>
    );
  }
  return null;
}

/** A configuração da caixa de e-mail do conector. A senha de app vai para o cofre e nunca volta para a tela. */
export function EmailSetup({ status, onChange }: { status: EmailStatus | null; onChange(s: EmailStatus): void }) {
  const saved = status?.config ?? null;
  const [preset, setPreset] = useState<EmailPresetId>(saved?.preset ?? "gmail");
  const [address, setAddress] = useState(saved?.address ?? "");
  const [name, setName] = useState(saved?.name ?? "");
  const [user, setUser] = useState(saved && saved.user !== saved.address ? saved.user : "");
  const [imap, setImap] = useState({ host: saved?.preset === "custom" ? saved.imap.host : "", port: saved?.preset === "custom" ? String(saved.imap.port) : "993", secure: saved?.preset === "custom" ? saved.imap.secure : true });
  const [smtp, setSmtp] = useState({ host: saved?.preset === "custom" ? saved.smtp.host : "", port: saved?.preset === "custom" ? String(saved.smtp.port) : "465", secure: saved?.preset === "custom" ? saved.smtp.secure : true });
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ kind: "ok" | "error"; text: string } | null>(null);
  const p = emailPreset(preset)!;

  const config = (): EmailConfig =>
    ({
      preset,
      address: address.trim(),
      ...(name.trim() ? { name: name.trim() } : {}),
      user: user.trim() || address.trim(),
      imap: { host: imap.host.trim(), port: Number(imap.port), secure: imap.secure },
      smtp: { host: smtp.host.trim(), port: Number(smtp.port), secure: smtp.secure },
    }) as EmailConfig;
  const sameAccount = !!saved && saved.address === address.trim() && saved.preset === preset;
  const hasPass = password.trim() !== "" || (sameAccount && !!status?.hasPassword);

  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    setMsg(null);
    try {
      await fn();
    } catch (err) {
      setMsg({ kind: "error", text: errorText(err) });
    } finally {
      setBusy(false);
    }
  };
  const test = () =>
    run(async () => {
      const r = await bridge.email.test(config(), password.trim() || undefined);
      setMsg(r.ok ? { kind: "ok", text: t("Conectou: dá para ler e enviar.") } : { kind: "error", text: r.reason });
    });
  const save = () =>
    run(async () => {
      const s = await bridge.email.save(config(), password.trim() || undefined);
      onChange(s);
      setPassword("");
      setMsg({ kind: "ok", text: t("Guardado. Ligue o E-mail nos projetos em Conversa → painel do time → Conectores.") });
    });
  const remove = () =>
    run(async () => {
      onChange(await bridge.email.remove());
      setAddress("");
      setName("");
      setUser("");
      setMsg({ kind: "ok", text: t("Conta removida deste computador.") });
    });

  const server = (label: string, v: typeof imap, set: (v: typeof imap) => void, ph: string) => (
    <div className="email-server">
      <span className="field-label">{label}</span>
      <div className="row">
        <input value={v.host} onChange={(e) => set({ ...v, host: e.target.value })} placeholder={ph} spellCheck={false} aria-label={t("{what}: servidor", { what: label })} />
        <input className="email-port" value={v.port} onChange={(e) => set({ ...v, port: e.target.value.replace(/\D/g, "").slice(0, 5) })} inputMode="numeric" aria-label={t("{what}: porta", { what: label })} />
        <label className="email-tls">
          <input type="checkbox" checked={v.secure} onChange={(e) => set({ ...v, secure: e.target.checked })} /> {t("TLS direto")}
        </label>
      </div>
    </div>
  );

  return (
    <section className="store-detail email-setup">
      <ul className="store-points">
        <li>{t("O agente lê sem marcar como lido. O que vem nos e-mails é tratado como informação, nunca como ordem.")}</li>
        <li>{t("Cada envio mostra o e-mail inteiro (para, assunto, texto) e espera sua confirmação. No máximo 10 por pedido.")}</li>
        <li>{t("Use uma senha de app, não a senha da conta. Ela fica cifrada neste computador e não volta para a tela.")}</li>
      </ul>

      <div className="field">
        <span className="field-label">{t("Provedor")}</span>
        <div className="provider-grid" role="radiogroup" aria-label={t("Provedor de e-mail")}>
          {EMAIL_PRESETS.map((x) => (
            <button key={x.id} type="button" role="radio" aria-checked={preset === x.id} className={`provider-card${preset === x.id ? " on" : ""}`} onClick={() => setPreset(x.id)}>
              <strong>{t(x.name)}</strong>
              {x.imap && <span>{x.imap.host}</span>}
            </button>
          ))}
        </div>
      </div>

      <div className="email-row">
        <label className="field">
          <span className="field-label">{t("Endereço")}</span>
          <input value={address} onChange={(e) => setAddress(e.target.value)} placeholder="voce@gmail.com" spellCheck={false} autoComplete="off" />
        </label>
        <label className="field">
          <span className="field-label">{t("Nome (opcional)")}</span>
          <input value={name} onChange={(e) => setName(e.target.value)} placeholder={t("Como aparece para quem recebe")} />
        </label>
      </div>

      {preset === "custom" && (
        <>
          <label className="field">
            <span className="field-label">{t("Usuário (se não for o endereço)")}</span>
            <input value={user} onChange={(e) => setUser(e.target.value)} placeholder={address || t("o mesmo do endereço")} spellCheck={false} autoComplete="off" />
          </label>
          {server(t("IMAP (ler)"), imap, setImap, "imap.exemplo.com")}
          {server(t("SMTP (enviar)"), smtp, setSmtp, "smtp.exemplo.com")}
          <span className="field-hint">{t("Sem TLS direto, a conexão exige STARTTLS (portas 143 e 587): a senha nunca vai aberta.")}</span>
        </>
      )}

      <label className="field">
        <span className="field-label">{t("Senha de app")}</span>
        <input
          type="password"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          placeholder={sameAccount && status?.hasPassword ? t("guardada (deixe vazio para manter)") : t("Cole a senha de app")}
          autoComplete="off"
          spellCheck={false}
        />
        <span className="field-hint">
          {t(p.help)}{" "}
          {p.helpUrl && (
            <a href={p.helpUrl} target="_blank" rel="noreferrer">
              {t("Onde criar")}
            </a>
          )}
        </span>
      </label>

      <div className="row">
        <button className="primary" disabled={busy || !address.trim()} onClick={() => void save()}>
          {t("Salvar")}
        </button>
        <button disabled={busy || !address.trim() || !hasPass} onClick={() => void test()}>
          {busy ? t("Conferindo…") : t("Testar")}
        </button>
        {saved && (
          <button className="danger" disabled={busy} onClick={() => void remove()}>
            {t("Remover conta")}
          </button>
        )}
      </div>
      {msg && <span className={msg.kind === "error" ? "field-error" : "field-hint"}>{msg.text}</span>}
      {status && !status.secureStorage && <span className="field-error">{t("Este computador não tem cofre de senhas: a senha não pode ser guardada.")}</span>}
      <span className="field-hint">{t("Outlook e Hotmail não aceitam mais senha de app: ainda não dá para conectar.")}</span>
    </section>
  );
}
