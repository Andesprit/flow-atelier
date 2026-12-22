import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import FilePane from "@/features/work/FilePane";
import { CopyIcon, Markdown } from "@/features/work/Markdown";
import { AttachedFile, shownAs, Showing } from "@/features/work/Shown";
import { Steps } from "@/features/work/Steps";
import type { ToolItem } from "@/features/work/types";

const space = "/repo";
const answers: Record<string, unknown> = {};
beforeEach(() => {
  vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  vi.stubGlobal("fetch", vi.fn(async (input: string) => {
    const url = new URL(input, "http://localhost");
    const answer = answers[`${url.pathname}?${url.searchParams.get("path") ?? ""}`] ?? answers[url.pathname];
    return new Response(JSON.stringify(answer), { headers: { "Content-Type": "application/json" } });
  }));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

it("shows a picture from the folder in a message, and never one from the web", () => {
  render(<Markdown space={space} text={"![The page](./out/shot one.png)\n\n![The page](<./out/shot one.png>)\n\n![Track](https://evil.example/a.png)\n\n![Data](notes.txt)"} />);
  const [picture] = screen.getAllByRole<HTMLImageElement>("img");
  const src = new URL(picture.src);
  expect([src.pathname, src.searchParams.get("path"), src.searchParams.get("space")]).toEqual(["/work/raw", "out/shot one.png", space]);
  expect(screen.getAllByRole("img").length).toBe(1);
  screen.getByText("[Track]");
  screen.getByText("[Data]");
  // One that is gone leaves its name.
  fireEvent.error(picture);
  screen.getByText("[The page]");
});

it("opens a picture large", async () => {
  render(<Markdown space={space} text="![The page](/tmp/shot.png)" />);
  fireEvent.click(screen.getByRole("button", { name: "The page" }));
  const large = await screen.findByRole("dialog", { name: "The page" });
  expect(large.querySelector("img")?.getAttribute("src")).toContain("path=%2Ftmp%2Fshot.png");
});

it("shows a step's screenshots under its folded group, each once", () => {
  const step = (id: string, pictures?: ToolItem["pictures"]): ToolItem => ({ kind: "tool", id, at: 0, title: `Step ${id}`, tool: "other", status: "completed", pictures });
  const shot = { id: "a".repeat(32), name: "picture.png" };
  render(<Steps live={false} steps={[step("1", [shot]), step("2"), step("3", [shot])]} />);
  expect(screen.getAllByRole("img").map((img) => new URL((img as HTMLImageElement).src).pathname)).toEqual([`/work/kept/${shot.id}/picture.png`]);
});

it("opens what came with a message", async () => {
  const id = "b".repeat(32);
  answers[`/work/kept/${id}/pasted%20text.txt/text`] = { text: "line one\nline two", digest: "d", size: 17, reason: null };
  render(<><AttachedFile file={{ id, name: "pasted text.txt" }} /><AttachedFile file={{ id, name: "plan.pdf" }} /></>);
  expect(new URL(screen.getByRole<HTMLAnchorElement>("link", { name: "plan.pdf" }).href).pathname).toBe(`/work/kept/${id}/plan.pdf`);
  fireEvent.click(screen.getByRole("button", { name: "pasted text.txt" }));
  expect((await screen.findByRole("dialog", { name: "pasted text.txt" })).textContent).toContain("line two");
});

it("shows a picture instead of saying that it is not text", async () => {
  answers["/work/file"] = { text: null, digest: "d1", size: 3, reason: "binary" };
  render(<FilePane space={space} path="logo.png" visible />);
  const picture = await screen.findByRole<HTMLImageElement>("img", { name: "logo.png" });
  expect(new URL(picture.src).searchParams.get("stamp")).toBe("d1");
});

it("opens a web page in a sandbox that is not this page's own", async () => {
  answers["/work/file"] = { text: "<h1>Report</h1>", digest: "d2", size: 3, reason: null };
  answers["/work/preview"] = { address: "/work/page/key/report.html" };
  const { container } = render(<FilePane space={space} path="report.html" visible />);
  fireEvent.click(await screen.findByRole("button", { name: "Preview" }));
  const page = await vi.waitFor(() => {
    const found = container.querySelector("iframe");
    if (!found) throw new Error("no page yet");
    return found;
  });
  expect(new URL(page.src).pathname).toBe("/work/page/key/report.html");
  expect(page.getAttribute("sandbox")).not.toContain("allow-same-origin");
});

it("knows what a browser shows", () => {
  expect(["a.PNG", "b/c.mov", "d.mp3", "e.pdf", "f.htm", "g.ts", "png"].map(shownAs))
    .toEqual(["picture", "video", "sound", "pdf", "page", undefined, undefined]);
});

it("copies without the browser's newer way, which plain http does not have", async () => {
  let taken = "";
  document.execCommand = () => { taken = (document.activeElement as HTMLTextAreaElement).value; return true; };
  render(<CopyIcon text="two words" />);
  fireEvent.click(screen.getByRole("button", { name: "Copy" }));
  await screen.findByRole("button", { name: "Copied" });
  expect(taken).toBe("two words");
  expect(document.querySelector("textarea")).toBeNull();
});

it("shows what an agent wants to show: a picture, or a page as high as it is", async () => {
  answers["/work/preview"] = { address: "/work/page/key/page.html" };
  const at = { id: "s1", at: 0, kind: "shown" as const };
  render(<><Showing item={{ ...at, text: "Sales", attached: [{ id: "a".repeat(32), name: "chart.png" }] }} />
    <Showing item={{ ...at, text: "Report", attached: [{ id: "b".repeat(32), name: "page.html" }] }} /></>);
  expect(new URL((screen.getByRole("img", { name: "Sales" }) as HTMLImageElement).src).pathname).toContain("/work/kept/aaa");
  const page = await screen.findByTitle<HTMLIFrameElement>("Report");
  expect(page.getAttribute("sandbox")).not.toContain("allow-same-origin");
  const tell = (height: number, source: Window) => act(() => { window.dispatchEvent(new MessageEvent("message", { data: { atelier: "height", height }, source })); });
  tell(333, window);
  expect(page.style.height).toBe("240px");
  tell(333, page.contentWindow!);
  expect(page.style.height).toBe("333px");
  tell(9000, page.contentWindow!);
  expect(page.style.height).toBe("720px");
  fireEvent.click(screen.getByRole("button", { name: "Show it large" }));
  await screen.findByRole("dialog", { name: "Report" });
});
