import { useMemo } from "react";
import { useEditor } from "../state/editor";
import { flowToGraphInput, validateGraph, type Validation } from "./flow";

/** Validação do documento em edição, recalculada só quando ele muda. */
export function useValidation(): Validation {
  const meta = useEditor((s) => s.meta);
  const nodes = useEditor((s) => s.nodes);
  const edges = useEditor((s) => s.edges);
  return useMemo(() => validateGraph(flowToGraphInput(meta, nodes, edges)), [meta, nodes, edges]);
}
