import { ImapFlow, type SearchObject } from "imapflow";
import { simpleParser, type AddressObject } from "mailparser";
import { createTransport } from "nodemailer";
import type { EmailConfig } from "../shared/email";
import type { MailBackend, MailFull, MailQuery, MailSummary, OutgoingMail } from "./email";

// A caixa de e-mail de verdade: IMAP para ler (uma conexão por pedido, sempre TLS) e SMTP para enviar. Ler usa
// BODY.PEEK: nada é marcado como lido.

const TIMEOUT_MS = 30_000;

function imapOf(cfg: EmailConfig, password: string): ImapFlow {
  return new ImapFlow({
    host: cfg.imap.host,
    port: cfg.imap.port,
    secure: cfg.imap.secure,
    // Sem TLS desde o começo, exige STARTTLS: a senha nunca vai em texto aberto.
    doSTARTTLS: cfg.imap.secure ? undefined : true,
    auth: { user: cfg.user, pass: password },
    logger: false,
    connectionTimeout: TIMEOUT_MS,
    greetingTimeout: TIMEOUT_MS,
    socketTimeout: 120_000,
    disableAutoIdle: true,
  });
}

async function withImap<T>(cfg: EmailConfig, password: string, fn: (c: ImapFlow) => Promise<T>): Promise<T> {
  const client = imapOf(cfg, password);
  client.on("error", () => undefined); // erro de conexão já chega pela promessa; sem isto, derruba o processo
  await client.connect();
  try {
    return await fn(client);
  } finally {
    await client.logout().catch(() => client.close());
  }
}

const fmtDate = (d: Date | string | undefined) => {
  const date = d ? new Date(d) : null;
  return date && !Number.isNaN(date.getTime()) ? date.toISOString().slice(0, 16).replace("T", " ") : "";
};

const fmtAddr = (list: Array<{ name?: string; address?: string }> | undefined) =>
  (list ?? []).map((a) => (a.name ? `${a.name} <${a.address ?? ""}>` : (a.address ?? ""))).join(", ");

const fmtParsed = (a: AddressObject | AddressObject[] | undefined) => (Array.isArray(a) ? a.map((x) => x.text).join(", ") : (a?.text ?? ""));

export function imapSmtpBackend(cfg: EmailConfig, password: () => string | undefined): MailBackend {
  const pass = () => {
    const p = password();
    if (!p) throw new Error("a senha do e-mail não está guardada: configure de novo em Loja → E-mail");
    return p;
  };
  return {
    folders: () =>
      withImap(cfg, pass(), async (c) => {
        const list = await c.list();
        return list.map((f) => f.path).slice(0, 200);
      }),

    search: (q: MailQuery) =>
      withImap(cfg, pass(), async (c) => {
        const lock = await c.getMailboxLock(q.folder, { readOnly: true });
        try {
          const crit: SearchObject = {};
          if (q.from) crit.from = q.from;
          if (q.subject) crit.subject = q.subject;
          if (q.text) crit.body = q.text;
          if (q.unseen) crit.seen = false;
          if (q.sinceDays) crit.since = new Date(Date.now() - q.sinceDays * 86_400_000);
          const found = await c.search(Object.keys(crit).length ? crit : { all: true }, { uid: true });
          const uids = (Array.isArray(found) ? found : []).sort((a, b) => b - a).slice(0, q.limit);
          if (!uids.length) return [];
          const out: MailSummary[] = [];
          for await (const m of c.fetch(uids.join(","), { uid: true, envelope: true, flags: true, internalDate: true }, { uid: true })) {
            out.push({
              uid: m.uid,
              date: fmtDate(m.envelope?.date ?? m.internalDate),
              from: fmtAddr(m.envelope?.from),
              to: fmtAddr(m.envelope?.to),
              subject: m.envelope?.subject ?? "",
              seen: m.flags?.has("\\Seen") ?? false,
            });
          }
          return out.sort((a, b) => b.uid - a.uid);
        } finally {
          lock.release();
        }
      }),

    read: (folder: string, uid: number) =>
      withImap(cfg, pass(), async (c) => {
        const lock = await c.getMailboxLock(folder, { readOnly: true });
        try {
          const m = await c.fetchOne(String(uid), { uid: true, source: true, flags: true }, { uid: true });
          if (!m || !m.source) return null;
          if (m.source.length > 25 * 1024 * 1024) throw new Error("e-mail grande demais para ler (mais de 25 MB)");
          const p = await simpleParser(m.source, { skipImageLinks: true, skipTextToHtml: true });
          const text = p.text?.trim() || (p.html ? String(p.html).replace(/<style[\s\S]*?<\/style>|<script[\s\S]*?<\/script>/gi, "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim() : "");
          const full: MailFull = {
            uid,
            date: fmtDate(p.date),
            from: fmtParsed(p.from),
            to: fmtParsed(p.to),
            cc: fmtParsed(p.cc),
            replyTo: fmtParsed(p.replyTo),
            subject: p.subject ?? "",
            seen: m.flags?.has("\\Seen") ?? false,
            text,
            attachments: p.attachments.map((a) => a.filename ?? a.contentType).slice(0, 50),
            ...(p.messageId ? { messageId: p.messageId } : {}),
            ...(p.references ? { references: Array.isArray(p.references) ? p.references : [p.references] } : {}),
          };
          return full;
        } finally {
          lock.release();
        }
      }),

    async send(m: OutgoingMail) {
      const t = createTransport({
        host: cfg.smtp.host,
        port: cfg.smtp.port,
        secure: cfg.smtp.secure,
        requireTLS: !cfg.smtp.secure, // 587: só segue com STARTTLS
        auth: { user: cfg.user, pass: pass() },
        connectionTimeout: TIMEOUT_MS,
        greetingTimeout: TIMEOUT_MS,
        socketTimeout: 60_000,
      });
      try {
        const info = await t.sendMail({
          from: cfg.name ? { name: cfg.name, address: cfg.address } : cfg.address,
          to: m.to,
          ...(m.cc.length ? { cc: m.cc } : {}),
          subject: m.subject,
          text: m.text,
          ...(m.inReplyTo ? { inReplyTo: m.inReplyTo } : {}),
          ...(m.references?.length ? { references: m.references } : {}),
        });
        return { messageId: info.messageId };
      } finally {
        t.close();
      }
    },
  };
}

/** Confere login no IMAP e no SMTP (sem mandar nada). */
export async function verifyEmail(cfg: EmailConfig, password: string): Promise<void> {
  await withImap(cfg, password, async () => undefined).catch((err: unknown) => {
    throw new Error(`IMAP (ler): ${explain(err)}`);
  });
  const t = createTransport({ host: cfg.smtp.host, port: cfg.smtp.port, secure: cfg.smtp.secure, requireTLS: !cfg.smtp.secure, auth: { user: cfg.user, pass: password }, connectionTimeout: TIMEOUT_MS });
  try {
    await t.verify();
  } catch (err) {
    throw new Error(`SMTP (enviar): ${explain(err)}`);
  } finally {
    t.close();
  }
}

function explain(err: unknown): string {
  const e = err as { authenticationFailed?: boolean; responseCode?: number; code?: string; message?: string };
  if (e?.authenticationFailed || e?.responseCode === 535 || e?.code === "EAUTH") return "usuário ou senha recusados (use uma senha de app, não a senha da conta)";
  if (e?.code === "ENOTFOUND") return "servidor não encontrado";
  if (e?.code === "ETIMEDOUT" || e?.code === "ETIMEOUT") return "o servidor não respondeu a tempo";
  if (e?.code === "ECONNREFUSED") return "conexão recusada (confira a porta)";
  return e?.message ?? String(err);
}
