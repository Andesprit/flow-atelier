import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useDrafts } from "@/features/work/actions";
import { useLayout } from "@/features/work/layout";
import { Markdown } from "@/features/work/Markdown";
import { useWork } from "@/features/work/store";
import type { Session } from "@/features/work/types";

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

it("gives an agent what a person pointed at in a page, and what went wrong in it", async () => {
  const { BrowserPane } = await import("@/features/work/BrowserPane");
  useDrafts.setState({ drafts: {} });
  useWork.setState({ sessions: [{ id: "a", kind: "agent", space: "/repo", title: "Shop", harness: "fake", state: "idle" } as Session] });
  render(<BrowserPane space="/repo" pane="p" url="http://localhost:5173" focused={false} />);
  const frame = await screen.findByTitle("Page at http://localhost:5173") as HTMLIFrameElement;
  const origin = new URL(frame.src).origin;
  const said = vi.spyOn(frame.contentWindow!, "postMessage").mockImplementation(() => {});
  const tell = (data: object, source: Window = frame.contentWindow!) =>
    act(() => { window.dispatchEvent(new MessageEvent("message", { data, source, origin })); });

  fireEvent.load(frame);
  expect(said).toHaveBeenCalledWith({ atelier: "hello" }, origin);
  tell({ atelier: "place", path: "/elsewhere" }, window);
  expect((screen.getByLabelText("Address") as HTMLInputElement).value).toBe("http://localhost:5173");
  tell({ atelier: "place", path: "/fruit?kind=red" });
  expect((screen.getByLabelText("Address") as HTMLInputElement).value).toBe("http://localhost:5173/fruit?kind=red");

  fireEvent.click(screen.getByRole("button", { name: "Point at something in the page" }));
  expect(said).toHaveBeenLastCalledWith({ atelier: "point", on: true }, origin);
  tell({ atelier: "picked", what: {
    selector: "button.add", tag: "button", text: "Add", html: "<button>Add</button>", names: ["Card", "Shop"], file: "src/Card.tsx:6",
    path: "/fruit", size: [98, 21], window: [600, 700], style: { color: "red" },
  } });
  fireEvent.change(screen.getByLabelText("What should change"), { target: { value: "Make it green" } });
  fireEvent.keyDown(screen.getByLabelText("What should change"), { key: "Enter" });
  await waitFor(() => expect(asked.at(-1)).toContain("POST /work/chats/a/messages"));
  const { text } = JSON.parse(asked.at(-1)!.split(" ").slice(2).join(" "));
  for (const part of ["Make it green", "http://localhost:5173/fruit", "`button.add`", "`Card` in `Shop`", "src/Card.tsx:6", "<button>Add</button>"]) expect(text).toContain(part);
  // The person can point at the next thing right away.
  await waitFor(() => expect(screen.queryByLabelText("What should change")).toBeNull());
  expect(screen.getByRole("button", { name: "Point at something in the page" }).getAttribute("aria-pressed")).toBe("true");

  for (let times = 0; times < 2; times += 1) tell({ atelier: "wrong", text: `Broken at ${origin}/main.js` });
  fireEvent.click(screen.getByRole("button", { name: "1 error in the page" }));
  fireEvent.click(screen.getByRole("button", { name: "Give it to the agent" }));
  await waitFor(() => expect(useDrafts.getState().drafts.a.text).toContain("Broken at http://localhost:5173/main.js"));
});
