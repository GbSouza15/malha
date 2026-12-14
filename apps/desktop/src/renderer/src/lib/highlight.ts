// Cores da linguagem no diff e nos conflitos: palavra-chave, tipo, função, texto, número e comentário. Um leitor
// pequeno por linguagem (sem biblioteca): não entende o código, só separa os pedaços. O comentário de bloco e o texto
// de várias linhas passam de uma linha para a seguinte.

export type TokenKind = "kw" | "type" | "fn" | "str" | "num" | "com" | "tag" | "attr";
export interface Token {
  text: string;
  kind?: TokenKind;
}

interface Lang {
  line?: string[];
  block?: [string, string][];
  /** Aspas de texto; as de várias linhas (``` ` ```, `"""`) continuam na linha seguinte. */
  quotes: string[];
  multi?: string[];
  keywords: Set<string>;
  types?: Set<string>;
  /** Nome começando com maiúscula é tipo (C#, Java, TS, Go…). */
  upperIsType?: boolean;
  /** Maiúsculas e minúsculas são iguais nas palavras-chave (SQL). */
  caseless?: boolean;
  markup?: boolean;
}

const words = (s: string) => new Set(s.split(/\s+/).filter(Boolean));

const C_LIKE = "if else for while do switch case default break continue return try catch finally throw new this super class interface enum extends implements import export package public private protected static final abstract const void null true false";

const TS: Lang = {
  line: ["//"],
  block: [["/*", "*/"]],
  quotes: ['"', "'", "`"],
  multi: ["`"],
  keywords: words(`${C_LIKE} let var function async await yield typeof instanceof in of as from type declare readonly keyof satisfies namespace module get set undefined delete void is infer`),
  types: words("string number boolean any unknown never object bigint symbol Promise Record Partial Array Map Set"),
  upperIsType: true,
};

const LANGS: Record<string, Lang> = {
  ts: TS,
  js: TS,
  cs: {
    line: ["//"],
    block: [["/*", "*/"]],
    quotes: ['"', "'"],
    keywords: words(`${C_LIKE} using namespace var async await readonly sealed override virtual partial internal record struct get set init value out ref in is as base where yield lock foreach goto operator implicit explicit params checked unchecked fixed unsafe event delegate required`),
    types: words("string int long short byte bool double float decimal char object dynamic uint ulong ushort sbyte nint nuint Task List IEnumerable Dictionary"),
    upperIsType: true,
  },
  java: {
    line: ["//"],
    block: [["/*", "*/"]],
    quotes: ['"', "'"],
    keywords: words(`${C_LIKE} throws synchronized volatile transient native strictfp assert instanceof var record sealed permits yield`),
    types: words("int long short byte boolean double float char String Object List Map Optional"),
    upperIsType: true,
  },
  kt: {
    line: ["//"],
    block: [["/*", "*/"]],
    quotes: ['"', "'"],
    multi: ['"""'],
    keywords: words(`${C_LIKE} fun val var when is as in object companion data sealed open override internal lateinit suspend init by typealias`),
    upperIsType: true,
  },
  go: {
    line: ["//"],
    block: [["/*", "*/"]],
    quotes: ['"', "'", "`"],
    multi: ["`"],
    keywords: words("break case chan const continue default defer else fallthrough for func go goto if import interface map package range return select struct switch type var nil true false"),
    types: words("string int int8 int16 int32 int64 uint uint8 uint16 uint32 uint64 float32 float64 bool byte rune error any"),
    upperIsType: true,
  },
  rs: {
    line: ["//"],
    block: [["/*", "*/"]],
    quotes: ['"'],
    keywords: words("as async await break const continue crate dyn else enum extern false fn for if impl in let loop match mod move mut pub ref return self Self static struct super trait true type unsafe use where while"),
    types: words("i8 i16 i32 i64 i128 isize u8 u16 u32 u64 u128 usize f32 f64 bool char str String Vec Option Result Box"),
    upperIsType: true,
  },
  py: {
    line: ["#"],
    quotes: ['"', "'"],
    multi: ['"""', "'''"],
    keywords: words("and as assert async await break class continue def del elif else except finally for from global if import in is lambda nonlocal not or pass raise return try while with yield None True False self"),
    types: words("int str float bool list dict set tuple bytes object"),
    upperIsType: true,
  },
  rb: {
    line: ["#"],
    quotes: ['"', "'"],
    keywords: words("alias and begin break case class def defined do else elsif end ensure false for if in module next nil not or redo rescue retry return self super then true undef unless until when while yield require attr_accessor"),
    upperIsType: true,
  },
  php: {
    line: ["//", "#"],
    block: [["/*", "*/"]],
    quotes: ['"', "'"],
    keywords: words(`${C_LIKE} function echo fn match use namespace foreach as array isset unset empty require include require_once trait`),
    upperIsType: true,
  },
  sh: {
    line: ["#"],
    quotes: ['"', "'"],
    keywords: words("if then else elif fi for in do done while until case esac function return local export readonly set unset echo exit"),
  },
  ps1: {
    line: ["#"],
    block: [["<#", "#>"]],
    quotes: ['"', "'"],
    keywords: words("if else elseif foreach for while do switch function param return try catch finally throw begin process end"),
    caseless: true,
  },
  sql: {
    line: ["--"],
    block: [["/*", "*/"]],
    quotes: ["'", '"'],
    keywords: words("select from where and or not insert into values update set delete create table alter drop index view join left right inner outer full on as group by order having limit offset distinct union all case when then else end is null primary key foreign references default unique begin commit rollback with returning exists in like between"),
    types: words("int integer bigint smallint varchar char text boolean bool date timestamp numeric decimal uuid serial json jsonb"),
    caseless: true,
  },
  css: {
    block: [["/*", "*/"]],
    quotes: ['"', "'"],
    keywords: words("important media import supports keyframes from to and not only"),
  },
  json: { quotes: ['"'], keywords: words("true false null") },
  yaml: { line: ["#"], quotes: ['"', "'"], keywords: words("true false null yes no on off") },
  html: { block: [["<!--", "-->"]], quotes: ['"', "'"], keywords: new Set(), markup: true },
};

const EXT: Record<string, string> = {
  ts: "ts", tsx: "ts", mts: "ts", cts: "ts", js: "js", jsx: "js", mjs: "js", cjs: "js", vue: "html", svelte: "html",
  cs: "cs", csx: "cs", java: "java", kt: "kt", kts: "kt", go: "go", rs: "rs", py: "py", rb: "rb", php: "php",
  sh: "sh", bash: "sh", zsh: "sh", ps1: "ps1", psm1: "ps1", sql: "sql", css: "css", scss: "css", less: "css",
  json: "json", jsonc: "json", yml: "yaml", yaml: "yaml", html: "html", htm: "html", xml: "html", csproj: "html",
  props: "html", svg: "html", razor: "html", cshtml: "html",
};

/** A linguagem do arquivo pelo nome, ou null (texto puro). */
export function langOf(path: string): string | null {
  const ext = /\.([A-Za-z0-9]+)$/.exec(path)?.[1]?.toLowerCase();
  return ext ? (EXT[ext] ?? null) : null;
}

/** O que passa de uma linha para a seguinte: dentro de um comentário de bloco ou de um texto de várias linhas. */
export type HlState = { block?: string; multi?: string } | null;

const ID = /[A-Za-z_$][A-Za-z0-9_$]*/y;
const NUM = /(?:0[xX][0-9a-fA-F_]+|0[bB][01_]+|\d[\d_]*(?:\.\d[\d_]*)?(?:[eE][+-]?\d+)?)[a-zA-Z]*/y;

function push(out: Token[], text: string, kind?: TokenKind) {
  if (!text) return;
  const last = out[out.length - 1];
  if (last && last.kind === kind) last.text += text;
  else out.push(kind ? { text, kind } : { text });
}

/** Uma linha em pedaços coloridos, e o estado para a linha seguinte. */
export function highlightLine(langId: string | null, text: string, state: HlState = null): { tokens: Token[]; state: HlState } {
  const lang = langId ? LANGS[langId] : undefined;
  if (!lang || text.length > 2000) return { tokens: [{ text }], state: null };
  const out: Token[] = [];
  let i = 0;
  let st: HlState = state;

  // Continua o que veio da linha de cima.
  const close = (end: string, kind: TokenKind) => {
    const j = text.indexOf(end, i);
    if (j < 0) {
      push(out, text.slice(i), kind);
      i = text.length;
      return false;
    }
    push(out, text.slice(i, j + end.length), kind);
    i = j + end.length;
    return true;
  };
  if (st?.block) {
    if (close(st.block, "com")) st = null;
  } else if (st?.multi) {
    if (close(st.multi, "str")) st = null;
  }

  let inTag = false;
  while (i < text.length) {
    const rest = text.slice(i);
    const ch = text[i]!;
    // Comentário de linha
    const line = lang.line?.find((l) => rest.startsWith(l));
    if (line) {
      push(out, rest, "com");
      break;
    }
    // Comentário de bloco
    const block = lang.block?.find(([open]) => rest.startsWith(open));
    if (block) {
      push(out, block[0], "com");
      i += block[0].length;
      if (!close(block[1], "com")) {
        st = { block: block[1] };
        break;
      }
      continue;
    }
    // Texto de várias linhas
    const multi = lang.multi?.find((q) => rest.startsWith(q));
    if (multi) {
      push(out, multi, "str");
      i += multi.length;
      if (!close(multi, "str")) {
        st = { multi };
        break;
      }
      continue;
    }
    // Marcação: <tag atributo="…">
    if (lang.markup) {
      if (ch === "<" && /^<\/?[A-Za-z!]/.test(rest)) {
        const m = /^<\/?[A-Za-z][\w:.-]*/.exec(rest)!;
        push(out, m[0], "tag");
        i += m[0].length;
        inTag = true;
        continue;
      }
      if (inTag && (ch === ">" || rest.startsWith("/>"))) {
        const s = ch === ">" ? ">" : "/>";
        push(out, s, "tag");
        i += s.length;
        inTag = false;
        continue;
      }
      if (inTag && /[A-Za-z@:_-]/.test(ch)) {
        const m = /^[A-Za-z@:_][\w:.@-]*/.exec(rest);
        if (m) {
          push(out, m[0], "attr");
          i += m[0].length;
          continue;
        }
      }
      if (!inTag || !lang.quotes.includes(ch)) {
        push(out, ch);
        i++;
        continue;
      }
    }
    // Texto de uma linha
    if (lang.quotes.includes(ch)) {
      let j = i + 1;
      while (j < text.length && text[j] !== ch) j += text[j] === "\\" ? 2 : 1;
      push(out, text.slice(i, Math.min(j + 1, text.length)), "str");
      i = Math.min(j + 1, text.length);
      continue;
    }
    // Número
    if (/[0-9]/.test(ch) && !/[A-Za-z0-9_$]/.test(text[i - 1] ?? "")) {
      NUM.lastIndex = i;
      const m = NUM.exec(text);
      if (m) {
        push(out, m[0], "num");
        i += m[0].length;
        continue;
      }
    }
    // Nome: palavra-chave, tipo, função
    ID.lastIndex = i;
    const id = /[A-Za-z_$]/.test(ch) ? ID.exec(text) : null;
    if (id) {
      const w = id[0];
      const key = lang.caseless ? w.toLowerCase() : w;
      const after = text.slice(i + w.length).match(/^\s*(\S)/)?.[1];
      const kind: TokenKind | undefined = lang.keywords.has(key)
        ? "kw"
        : lang.types?.has(key)
          ? "type"
          : after === "(" && !lang.caseless
            ? "fn"
            : lang.upperIsType && /^[A-Z][A-Za-z0-9_]*[a-z][A-Za-z0-9_]*$/.test(w)
              ? "type"
              : undefined;
      // Em CSS, a propriedade antes de ":" fica como atributo.
      push(out, w, langId === "css" && after === ":" ? "attr" : kind);
      i += w.length;
      continue;
    }
    push(out, ch);
    i++;
  }
  return { tokens: out, state: st };
}

/** Várias linhas seguidas (o estado passa de uma para a outra). */
export function highlightLines(langId: string | null, lines: readonly string[]): Token[][] {
  let state: HlState = null;
  return lines.map((l) => {
    const r = highlightLine(langId, l, state);
    state = r.state;
    return r.tokens;
  });
}
