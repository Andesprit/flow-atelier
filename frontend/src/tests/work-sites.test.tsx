import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useLayout } from "@/features/work/layout";
import { Markdown } from "@/features/work/Markdown";

const asked: string[] = [];
vi.mock("@/config/env", async (load) => ({ ...(await load<object>()), HERE: false }));
beforeEach(() => {
  asked.length = 0;
  useLayout.setState({ space: "/repo", desks: {} });
  vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  vi.stubGlobal("fetch", vi.fn(async (input: string, init: RequestInit) => {
    asked.push(`${init.method} ${new URL(input, "http://localhost").pathname} ${init.body ?? ""}`);
    const answer = init.method === "POST" ? { port: 8500, key: "k" } : [{ port: 5173, name: "node", folder: "front", space: "/repo" }];
    return new Response(JSON.stringify(answer), { headers: { "Content-Type": "application/json" } });
  }));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

it("gives a phone the address at which the computer shows its site", async () => {
  const { BrowserPane, reach } = await import("@/features/work/BrowserPane");
  expect(await reach("http://localhost:3000/a?b=1#c")).toBe(`http://${window.location.hostname}:8500/a?b=1&atelier-site=k#c`);
  expect(asked).toEqual(['POST /work/sites {"port":3000}']);
  render(<BrowserPane space="/repo" pane="p" url="" focused={false} />);
  fireEvent.click(await screen.findByRole("button", { name: /localhost:5173.*node in repo\/front/ }));
  const [tab] = useLayout.getState().desks["/repo"].tabs;
  expect(JSON.stringify(tab.root)).toContain("http://localhost:5173");
});

it("opens a local address in a message next to the flow", () => {
  render(<Markdown space="/repo" text="It runs at http://0.0.0.0:3000/shop and at https://example.com" />);
  fireEvent.click(screen.getByRole("link", { name: "http://0.0.0.0:3000/shop" }));
  expect(JSON.stringify(useLayout.getState().desks["/repo"].tabs)).toContain("http://localhost:3000/shop");
  expect(screen.getByRole("link", { name: "https://example.com" }).getAttribute("target")).toBe("_blank");
});
