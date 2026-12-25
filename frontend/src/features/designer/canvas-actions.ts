import { createContext } from "react";

/** What a step or a line on the canvas can ask of it. */
export const CanvasActions = createContext<{
  /** Choose a step to come after this one, beside the point where it was asked for. */
  addAfter: (name: string, at: { x: number; y: number }) => void;
  /** Say when a line lets the flow through. */
  openLine: (line: { source: string; target: string; x: number; y: number }) => void;
}>({ addAfter: () => {}, openLine: () => {} });
