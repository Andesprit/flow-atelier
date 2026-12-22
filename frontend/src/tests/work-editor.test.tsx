import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { EditorView } from "@codemirror/view";
import { filesChanged } from "@/features/work/data";
import FilePane, { readText } from "@/features/work/FilePane";
import { useUnsaved } from "@/features/work/unsaved";

const disk = vi.hoisted(() => ({ text: "" as string | null, saved: [] as string[] }));

vi.mock("@/features/work/api", () => ({
  reason: (error: Error) => error.message,
  api: {
    file: () => disk.text === null
      ? Promise.reject(new Error("The file is gone"))
      : Promise.resolve({ text: disk.text, digest: `d:${disk.text}`, size: 1, reason: null }),
    saveFile: (_space: string, _path: string, text: string) => {
      disk.saved.push(text);
      disk.text = text;
      return Promise.resolve({ digest: `d:${text}` });
    },
  },
}));

const show = () => render(<FilePane space="/demo" path="a.txt" visible />);
const editor = async () => EditorView.findFromDOM(await screen.findByLabelText("Text of a.txt"))!;
const type = async (text: string) => {
  const view = await editor();
  act(() => view.dispatch({ changes: { from: 0, insert: text } }));
};
const save = () => fireEvent.click(screen.getByRole("button", { name: "Save" }));

beforeEach(() => {
  disk.text = "one\n";
  disk.saved = [];
  vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
});
afterEach(() => { cleanup(); useUnsaved.setState({}, true); });

it("keeps unsaved text when the tab is put away and opened again", async () => {
  show();
  await type("mine ");
  cleanup();
  expect(window.dispatchEvent(new Event("beforeunload", { cancelable: true }))).toBe(false);
  show();
  expect((await editor()).state.doc.toString()).toBe("mine one\n");
  save();
  await waitFor(() => expect(disk.saved).toEqual(["mine one\n"]));
  await waitFor(() => expect(Object.keys(useUnsaved.getState()).length).toBe(0));
  expect(window.dispatchEvent(new Event("beforeunload", { cancelable: true }))).toBe(true);
});

it("finds unsaved text again after the browser dropped the page", async () => {
  show();
  await type("mine ");
  await new Promise((done) => setTimeout(done, 450));
  // Nothing is lost any more, so nobody is asked.
  expect(window.dispatchEvent(new Event("beforeunload", { cancelable: true }))).toBe(true);
  vi.resetModules();
  const anew = await import("@/features/work/unsaved");
  expect(Object.values(anew.useUnsaved.getState())).toMatchObject([{ text: "mine one\n", saved: { digest: "d:one\n" } }]);
  save();
  await waitFor(() => expect(localStorage).toHaveLength(0));
});

it("keeps the editor when the file cannot be read again, and can write it back", async () => {
  show();
  await type("mine ");
  disk.text = null;
  act(filesChanged);
  await screen.findByText("The file is gone");
  expect((await editor()).state.doc.toString()).toBe("mine one\n");
  save();
  await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
  expect(disk.text).toBe("mine one\n");
});

it("says so when the file changed under unsaved text", async () => {
  show();
  await type("mine ");
  disk.text = "theirs\n";
  act(filesChanged);
  fireEvent.click(await screen.findByRole("button", { name: "Use the one on disk" }));
  await waitFor(async () => expect((await editor()).state.doc.toString()).toBe("theirs\n"));
  expect(Object.keys(useUnsaved.getState()).length).toBe(0);
});

it("saves a file with the line endings it had", async () => {
  disk.text = "one\r\ntwo\r\n";
  show();
  await editor();
  act(filesChanged);
  await type("0 ");
  expect(screen.queryByRole("alert")).toBeNull();
  save();
  await waitFor(() => expect(disk.saved).toEqual(["0 one\r\ntwo\r\n"]));
  await waitFor(() => expect(screen.getByRole<HTMLButtonElement>("button", { name: "Save" }).disabled).toBe(true));
});

it("leaves mixed line endings alone", async () => {
  disk.text = "one\r\ntwo\nthree\r";
  show();
  await type("0 ");
  save();
  await waitFor(() => expect(disk.saved).toEqual(["0 one\r\ntwo\nthree\r"]));
  expect(readText("plain\n")).toEqual({ text: "plain\n", crlf: false });
});
