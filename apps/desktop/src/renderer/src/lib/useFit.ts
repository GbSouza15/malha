import { useReactFlow } from "@xyflow/react";
import { useCallback } from "react";
import { useEditor } from "../state/editor";

// Tamanho máximo de um nó no canvas (a janela de agente: largura e altura vêm do CSS).
const NODE_W = 280;
const NODE_H = 192;
// Área mínima enquadrada: um pipeline de duas etapas não deve aparecer gigante.
const MIN_W = 1000;
const MIN_H = 520;

/**
 * Enquadra todo o pipeline na tela. Calcula a área a partir das posições dos nós em vez de usar o
 * `fitView` do React Flow, que depende do tamanho *medido* dos nós: logo depois de abrir um pipeline
 * essa medida ainda não existe e o enquadramento sai errado (nós cortados).
 */
export function useFitToGraph(): (duration?: number) => void {
  const { fitBounds } = useReactFlow();
  return useCallback(
    (duration = 150) => {
      const { nodes } = useEditor.getState();
      if (nodes.length === 0) return;
      const xs = nodes.map((n) => n.position.x);
      const ys = nodes.map((n) => n.position.y);
      const minX = Math.min(...xs);
      const minY = Math.min(...ys);
      const w = Math.max(...xs) + NODE_W - minX;
      const h = Math.max(...ys) + NODE_H - minY;
      const width = Math.max(w, MIN_W);
      const height = Math.max(h, MIN_H);
      // Centraliza o pipeline dentro da área mínima.
      const x = minX - (width - w) / 2;
      const y = minY - (height - h) / 2;
      void fitBounds({ x, y, width, height }, { padding: 0.12, duration });
    },
    [fitBounds],
  );
}
