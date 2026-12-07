import { ExternalLink, Send, Smartphone } from "lucide-react";
import { useEffect, useState } from "react";
import type { TelegramStatus } from "../../../shared/api";
import { bridge } from "../lib/bridge";
import { errorText } from "../lib/errors";
import { t } from "../lib/i18n";
import { useProjects } from "../state/projects";
import { useUi } from "../state/ui";

// Celular: falar com o time pelo Telegram. O bot é da própria pessoa (criado no @BotFather); o Malha lê as mensagens
// dele enquanto está aberto e só atende o chat pareado com um código.

function useTelegram(): [TelegramStatus | null, (s: TelegramStatus) => void] {
  const [status, setStatus] = useState<TelegramStatus | null>(null);
  useEffect(() => {
    let alive = true;
    bridge.telegram.status().then((s) => alive && setStatus(s), () => undefined);
    const off = bridge.telegram.onStatus((s) => alive && setStatus(s));
    return () => {
      alive = false;
      off();
    };
  }, []);
  return [status, setStatus];
}

/** Atualiza a tela de tempos em tempos (o código de pareamento vence). */
function useTick(ms: number): number {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), ms);
    return () => clearInterval(id);
  }, [ms]);
  return now;
}

function Connect({ onDone }: { onDone(s: TelegramStatus): void }) {
  const [token, setToken] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const connect = async () => {
    setBusy(true);
    setError(null);
    try {
      onDone(await bridge.telegram.setToken(token));
      setToken("");
    } catch (err) {
      setError(errorText(err));
    }
    setBusy(false);
  };
  return (
    <div className="phone-steps">
      <ol>
        <li>
          {t("No Telegram, abra o")}{" "}
          <a href="https://t.me/BotFather" target="_blank" rel="noreferrer">
            @BotFather <ExternalLink size={11} aria-hidden />
          </a>{" "}
          {t("e mande /newbot. Escolha um nome e um usuário para o seu bot.")}
        </li>
        <li>{t("Ele responde com um token (algo como 123456789:AA…). Cole aqui:")}</li>
      </ol>
      <div className="row">
        <input
          type="password"
          className="phone-token"
          value={token}
          onChange={(e) => setToken(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && token.trim() && void connect()}
          placeholder="123456789:AA…"
          aria-label={t("Token do bot")}
          spellCheck={false}
          autoComplete="off"
        />
        <button className="primary" disabled={!token.trim() || busy} onClick={() => void connect()}>
          {busy ? t("Conferindo…") : t("Ligar o bot")}
        </button>
      </div>
      {error && <p className="field-error">{error}</p>}
      <p className="muted">{t("O token fica cifrado neste computador e não vai para nenhum servidor do Malha.")}</p>
    </div>
  );
}

function Pairing({ s, set }: { s: TelegramStatus; set(s: TelegramStatus): void }) {
  const now = useTick(15_000);
  const notify = useUi((x) => x.notify);
  const live = s.pairing && Date.parse(s.pairing.expiresAt) > now ? s.pairing : null;
  const again = () => bridge.telegram.pair().then(set, (err) => notify({ kind: "error", text: errorText(err) }));
  if (!live) {
    return (
      <div className="phone-pair">
        <p>{t("Falta parear: dizer ao Malha qual chat é o seu.")}</p>
        <button className="primary" onClick={() => void again()}>
          {t("Gerar código")}
        </button>
      </div>
    );
  }
  const until = new Date(live.expiresAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  return (
    <div className="phone-pair">
      <p>{t("Abra o link no celular e toque em Iniciar. Ou mande ao bot:")}</p>
      <code className="phone-code">/start {live.code}</code>
      <div className="row">
        <button className="primary" onClick={() => window.open(live.link, "_blank")}>
          <Send size={13} aria-hidden /> {t("Abrir no Telegram")}
        </button>
        <button onClick={() => void again()}>{t("Gerar outro código")}</button>
      </div>
      <p className="muted">{t("O código vale até {time} e só funciona uma vez. Quem não tiver o código não é atendido.", { time: until })}</p>
    </div>
  );
}

function Paired({ s, set }: { s: TelegramStatus; set(s: TelegramStatus): void }) {
  const projects = useProjects((x) => x.list);
  const notify = useUi((x) => x.notify);
  const run = (p: Promise<TelegramStatus>) => p.then(set, (err) => notify({ kind: "error", text: errorText(err) }));
  return (
    <div className="phone-paired">
      <p>
        {t("Falando com")} <strong>{s.owner!.name}</strong>
        {s.owner!.username ? ` (@${s.owner!.username})` : ""}.{" "}
        <button className="link-btn" onClick={() => window.confirm(t("Parar de atender este chat? Para voltar, é preciso parear de novo.")) && void run(bridge.telegram.unpair())}>
          {t("Trocar quem fala")}
        </button>
      </p>
      {projects.length ? (
        <label className="field">
          <span className="field-label">{t("Os pedidos vão para o time do projeto")}</span>
          <select value={s.projectId ?? ""} onChange={(e) => void run(bridge.telegram.setProject(e.target.value))}>
            {projects.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
          <span className="field-hint">{t("Pelo Telegram dá para trocar com /projetos e /projeto 2.")}</span>
        </label>
      ) : (
        <p className="field-error">{t("Crie um projeto para o bot ter para onde mandar os pedidos.")}</p>
      )}
      <ul className="phone-tips">
        <li>{t("Mande o pedido como na Conversa. A resposta volta no Telegram quando o time terminar.")}</li>
        <li>{t("Quando o agente quiser fazer algo importante, chegam os botões Permitir e Recusar (também dá para responder aqui no app).")}</li>
        <li>{t("/status mostra o que está rodando · /parar para o time · /nova começa outra conversa · @nome fala com alguém do time.")}</li>
        <li>{t("Mensagem encaminhada de outra pessoa vai ao agente como texto de fora, não como pedido seu.")}</li>
      </ul>
    </div>
  );
}

export function PhoneView() {
  const [s, set] = useTelegram();
  const notify = useUi((x) => x.notify);
  const loaded = useProjects((x) => x.loaded);
  useEffect(() => {
    if (!loaded) void useProjects.getState().load();
  }, [loaded]);
  const run = (p: Promise<TelegramStatus>) => p.then(set, (err) => notify({ kind: "error", text: errorText(err) }));
  const stateLabel: Record<TelegramStatus["state"], string> = { online: t("conectado"), connecting: t("conectando…"), error: t("com problema"), off: t("desligado") };

  return (
    <main className="page mcp phone">
      <div className="page-inner">
        <header className="page-head">
          <div>
            <h1>{t("Celular")}</h1>
            <p className="muted">
              {t("Fale com o time pelo Telegram: mande pedidos de qualquer lugar, receba as respostas e permita ou recuse o que o agente quer fazer. Funciona enquanto o Malha está aberto neste computador.")}
            </p>
          </div>
        </header>

        {!s ? (
          <p className="muted">{t("Carregando…")}</p>
        ) : (
          <section className="mcp-card phone-card" aria-label="Telegram">
            <div className="mcp-card-head">
              <Smartphone size={15} aria-hidden />
              <strong>Telegram</strong>
              {s.bot && <span className="muted">@{s.bot.username}</span>}
              {s.configured && <span className={`action-badge${s.state === "error" ? " is-missing" : s.state === "online" ? "" : " is-neutral"}`}>{stateLabel[s.state]}</span>}
              <span className="spacer" />
              {s.configured && (
                <label className="check">
                  <input type="checkbox" checked={s.enabled} onChange={(e) => void run(bridge.telegram.setEnabled(e.target.checked))} />
                  <span>{t("Ligado")}</span>
                </label>
              )}
            </div>
            {s.error && s.enabled && <p className="field-error">{s.error}</p>}
            {s.unencrypted && <p className="field-error">{t("sem cofre no sistema: guardado sem cifra")}</p>}
            {!s.configured ? <Connect onDone={set} /> : s.owner ? <Paired s={s} set={set} /> : <Pairing s={s} set={set} />}
            {s.configured && (
              <p className="phone-remove">
                <button
                  className="link-btn"
                  onClick={() => window.confirm(t("Desligar o bot e apagar o token deste computador? O bot continua existindo no Telegram.")) && void run(bridge.telegram.remove())}
                >
                  {t("Desligar e apagar o token")}
                </button>
              </p>
            )}
          </section>
        )}
        <p className="muted phone-later">{t("WhatsApp vem depois: a API oficial exige empresa verificada na Meta e cobra por conversa.")}</p>
      </div>
    </main>
  );
}
