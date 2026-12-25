import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { ThemeProvider } from "@/context/ThemeContext";
import { Markdown } from "@/features/work/Markdown";

const { draw } = vi.hoisted(() => ({ draw: vi.fn() }));
vi.mock("mermaid", () => ({ default: { initialize() {}, render: draw } }));

beforeEach(() => {
  draw.mockReset();
  vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const show = (text: string) => render(<ThemeProvider><Markdown text={text} /></ThemeProvider>);

it("draws a diagram, and shows its text when asked", async () => {
  draw.mockResolvedValue({ svg: '<svg width="100%"><script>no</script></svg>', width: 40.2, height: 20 });
  show("```mermaid\nflowchart LR\n A --> B\n```");
  const picture = await screen.findByAltText<HTMLImageElement>("Diagram");
  // Always as a picture, where nothing runs.
  expect(picture.tagName).toBe("IMG");
  expect(decodeURIComponent(picture.src)).toContain('<svg width="41" height="20">');
  fireEvent.click(screen.getByLabelText("Show its text"));
  expect(screen.getByText(/A --> B/)).toBeTruthy();
  fireEvent.click(screen.getByLabelText("Show the diagram"));
  expect(screen.getByAltText("Diagram")).toBeTruthy();
});

it("shows the text of one that cannot be drawn", async () => {
  draw.mockRejectedValue(new Error("Unclosed label"));
  show("```mermaid\nflowchart LR\n A[Sta\n```");
  await vi.waitFor(() => expect(draw).toHaveBeenCalled());
  expect(screen.getByText(/A\[Sta/)).toBeTruthy();
  expect(screen.queryByAltText("Diagram")).toBeNull();
});
