import { useEffect, useLayoutEffect, useRef, type DependencyList, type RefObject } from "react";

// Seguir o fim de uma lista que cresce (conversa, saída do app) sem brigar com quem rolou para cima para ler:
// só desce sozinho quando a pessoa já está no fim. Voltar ao fim (ou mudar de conversa, ou mandar algo) volta a seguir.

/** Distância do fim, em px, que ainda conta como "no fim". */
const NEAR = 80;

export function isNearBottom(el: { scrollHeight: number; scrollTop: number; clientHeight: number }, near = NEAR): boolean {
  return el.scrollHeight - el.scrollTop - el.clientHeight <= near;
}

/**
 * @param scroller o elemento que rola
 * @param deps quando mudam, desce para o fim (se estiver seguindo)
 * @param resetKey quando muda, volta a seguir e desce (outra conversa, mensagem nova sua)
 * @param content opcional: o conteúdo dentro do scroller; se crescer (texto chegando aos poucos), desce junto
 */
export function useStickToBottom(scroller: RefObject<HTMLElement | null>, deps: DependencyList, resetKey?: unknown, content?: RefObject<HTMLElement | null>): void {
  const stuck = useRef(true);
  const frame = useRef(0);

  const toEnd = () => {
    cancelAnimationFrame(frame.current);
    // Um quadro só, mesmo que cheguem vários pedaços juntos.
    frame.current = requestAnimationFrame(() => {
      const el = scroller.current;
      if (el && stuck.current) el.scrollTop = el.scrollHeight;
    });
  };

  useEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const onScroll = () => {
      stuck.current = isNearBottom(el);
    };
    el.addEventListener("scroll", onScroll, { passive: true });
    const box = content?.current;
    const ro = box ? new ResizeObserver(() => stuck.current && toEnd()) : null;
    if (box) ro!.observe(box);
    return () => {
      el.removeEventListener("scroll", onScroll);
      ro?.disconnect();
      cancelAnimationFrame(frame.current);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scroller, content]);

  useLayoutEffect(() => {
    stuck.current = true;
    const el = scroller.current;
    if (el) el.scrollTop = el.scrollHeight;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [resetKey]);

  useLayoutEffect(() => {
    if (stuck.current) toEnd();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
}
