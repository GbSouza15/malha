import { fenceExternal } from "../shared/fence";

// Modo design: a pessoa clica num elemento da página do navegador embutido e ele vai para a Conversa (o seletor, o
// trecho do HTML, os estilos que importam e um print só dele). Tudo o que vem da página é texto de fora: vai cercado.

/** O mundo isolado do script de seleção: a página não enxerga nem mexe nas variáveis dele. */
export const PICK_WORLD = 1771;

export interface PickedRaw {
  url: string;
  title: string;
  selector: string;
  tag: string;
  text: string;
  html: string;
  styles: Record<string, string>;
  rect: { x: number; y: number; width: number; height: number };
}

const STYLE_KEYS = [
  "display",
  "position",
  "width",
  "height",
  "margin",
  "padding",
  "color",
  "background-color",
  "font-family",
  "font-size",
  "font-weight",
  "line-height",
  "border",
  "border-radius",
  "box-shadow",
  "gap",
  "flex-direction",
  "justify-content",
  "align-items",
];

/** Destaca o que está sob o mouse; o clique escolhe (e não chega à página); Esc cancela. Resolve com PickedRaw ou null. */
export function pickScript(): string {
  return `(function () {
  if (window.__malhaPickDone) window.__malhaPickDone(null);
  return new Promise(function (resolve) {
    var KEYS = ${JSON.stringify(STYLE_KEYS)};
    var box = document.createElement("div");
    var tip = document.createElement("div");
    box.style.cssText = "position:fixed;z-index:2147483647;pointer-events:none;border:2px solid #FFAB60;background:rgba(255,171,96,.14);border-radius:2px;display:none;box-sizing:border-box";
    tip.style.cssText = "position:fixed;z-index:2147483647;pointer-events:none;font:600 11px/1.6 system-ui,sans-serif;color:#1a1410;background:#FFAB60;padding:0 6px;border-radius:2px;display:none;white-space:nowrap";
    document.documentElement.appendChild(box);
    document.documentElement.appendChild(tip);
    var cur = null;
    function label(el) {
      var s = el.tagName.toLowerCase();
      if (el.id) s += "#" + el.id;
      else if (typeof el.className === "string" && el.className.trim()) s += "." + el.className.trim().split(/\\s+/).slice(0, 2).join(".");
      return s;
    }
    function show(el) {
      var r = el.getBoundingClientRect();
      box.style.display = tip.style.display = "block";
      box.style.left = r.left + "px"; box.style.top = r.top + "px";
      box.style.width = r.width + "px"; box.style.height = r.height + "px";
      tip.textContent = label(el) + "  " + Math.round(r.width) + "×" + Math.round(r.height);
      tip.style.left = Math.max(0, r.left) + "px";
      tip.style.top = (r.top > 20 ? r.top - 19 : r.bottom + 2) + "px";
    }
    function selector(el) {
      var parts = [];
      while (el && el.nodeType === 1 && el !== document.documentElement && parts.length < 6) {
        if (el.id && document.querySelectorAll("#" + CSS.escape(el.id)).length === 1) { parts.unshift("#" + CSS.escape(el.id)); break; }
        var s = el.tagName.toLowerCase(), p = el.parentElement;
        if (p) {
          var same = Array.prototype.filter.call(p.children, function (c) { return c.tagName === el.tagName; });
          if (same.length > 1) s += ":nth-of-type(" + (same.indexOf(el) + 1) + ")";
        }
        parts.unshift(s);
        el = p;
      }
      return parts.join(" > ");
    }
    function describe(el) {
      var r = el.getBoundingClientRect(), cs = getComputedStyle(el), styles = {};
      KEYS.forEach(function (k) { var v = cs.getPropertyValue(k); if (v && v !== "none" && v !== "normal" && v !== "auto") styles[k] = v; });
      return {
        url: location.href, title: document.title, selector: selector(el), tag: label(el),
        text: (el.innerText || el.textContent || "").replace(/\\s+/g, " ").trim().slice(0, 300),
        html: el.outerHTML.slice(0, 2000), styles: styles,
        rect: { x: r.left, y: r.top, width: r.width, height: r.height }
      };
    }
    function block(e) { e.preventDefault(); e.stopPropagation(); e.stopImmediatePropagation(); }
    function move(e) { var el = e.target; if (el && el.nodeType === 1 && el !== box && el !== tip) { cur = el; show(el); } }
    function click(e) { block(e); var el = cur || e.target; done(el && el.nodeType === 1 ? describe(el) : null); }
    function key(e) { if (e.key === "Escape") { block(e); done(null); } }
    var EVENTS = ["mousedown", "mouseup", "pointerdown", "pointerup", "dblclick", "auxclick", "contextmenu"];
    function done(v) {
      window.removeEventListener("mousemove", move, true);
      window.removeEventListener("click", click, true);
      window.removeEventListener("keydown", key, true);
      EVENTS.forEach(function (n) { window.removeEventListener(n, block, true); });
      box.remove(); tip.remove();
      window.__malhaPickDone = null;
      resolve(v);
    }
    window.__malhaPickDone = done;
    window.addEventListener("mousemove", move, true);
    window.addEventListener("click", click, true);
    window.addEventListener("keydown", key, true);
    EVENTS.forEach(function (n) { window.addEventListener(n, block, true); });
  });
})()`;
}

export const cancelPickScript = "window.__malhaPickDone && window.__malhaPickDone(null), true";

/** O que a página mandou, conferido (a página pode ter mexido no DOM, mas não no script do mundo isolado). */
export function cleanPicked(v: unknown): PickedRaw | null {
  if (!v || typeof v !== "object") return null;
  const o = v as Record<string, unknown>;
  const str = (k: string, max: number) => (typeof o[k] === "string" ? (o[k] as string).slice(0, max) : "");
  const r = (o.rect ?? {}) as Record<string, unknown>;
  const num = (k: string) => (typeof r[k] === "number" && Number.isFinite(r[k]) ? (r[k] as number) : 0);
  const styles: Record<string, string> = {};
  if (o.styles && typeof o.styles === "object") {
    for (const k of STYLE_KEYS) {
      const s = (o.styles as Record<string, unknown>)[k];
      if (typeof s === "string" && s) styles[k] = s.slice(0, 200);
    }
  }
  const selector = str("selector", 600);
  if (!selector) return null;
  return {
    url: str("url", 2000),
    title: str("title", 200),
    selector,
    tag: str("tag", 120),
    text: str("text", 300),
    html: str("html", 2000),
    styles,
    rect: { x: num("x"), y: num("y"), width: num("width"), height: num("height") },
  };
}

/** O texto que entra no campo da Conversa. */
export function describePicked(p: PickedRaw): string {
  const css = Object.entries(p.styles)
    .map(([k, v]) => `${k}: ${v};`)
    .join("\n");
  const detail = [
    `Página: ${p.url}`,
    `Seletor: ${p.selector}`,
    `Tamanho na tela: ${Math.round(p.rect.width)}×${Math.round(p.rect.height)}px`,
    p.text ? `Texto: ${p.text}` : "",
    `HTML:\n${p.html}`,
    css ? `Estilos calculados:\n${css}` : "",
  ]
    .filter(Boolean)
    .join("\n\n");
  return `Sobre este elemento da página (${p.tag}):\n${fenceExternal("elemento-da-pagina", detail)}\n\n`;
}
