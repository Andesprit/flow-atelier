import { beforeEach, expect, it, vi } from "vitest";

// Imported again in each test, since the page reads the store of pictures as it starts.
const store = vi.hoisted(() => ({ closed: false, opened: 0, kept: new Map<string, unknown>(), sent: 0 }));
vi.mock("@/features/work/api", () => ({ reason: String, api: { sendMessage: () => { store.sent += 1; return Promise.resolve(); } } }));
const later = (result: unknown) => {
  const asked: { result: unknown; onsuccess?: () => void } = { result };
  setTimeout(() => asked.onsuccess?.());
  return asked;
};
const picture = { mime: "image/png", data: "AAAA" };
const settle = () => new Promise((done) => setTimeout(done, 30));

beforeEach(() => {
  vi.resetModules();
  Object.assign(store, { closed: false, opened: 0, kept: new Map(), sent: 0 });
  vi.stubGlobal("indexedDB", { open: () => {
    let mine = true;  // This connection. A closed one stays closed, a new one works.
    store.opened += 1;
    return later({ transaction: () => {
      if (store.closed && store.opened === 1) mine = false;
      if (!mine) throw new DOMException("The database connection is closing.", "InvalidStateError");
      return { objectStore: () => ({
        openCursor: () => later(null), put: (value: unknown, id: string) => store.kept.set(id, value), delete: (id: string) => store.kept.delete(id),
      }) };
    } });
  } });
});

it("keeps pictures and sends them after the browser closed its store", async () => {
  const { deliver, setDraft, useDrafts } = await import("@/features/work/actions");
  const { useWork } = await import("@/features/work/store");
  useWork.setState({ link: "open" });
  await settle();
  store.closed = true;
  setDraft("a", { text: "Look", images: [picture] });
  await settle();
  expect([store.kept.get("a"), store.opened]).toEqual([[picture], 2]);
  expect(await deliver("a", { text: "Look", images: [picture] })).toBe(true);
  await settle();
  expect([store.sent, useDrafts.getState().drafts.a, store.kept.size]).toEqual([1, undefined, 0]);
});

it("goes on without a store, as in a private window", async () => {
  vi.stubGlobal("indexedDB", { open: () => { throw new Error("not here"); } });
  const { setDraft, useDrafts } = await import("@/features/work/actions");
  setDraft("a", { text: "Look", images: [picture] });
  await settle();
  expect(useDrafts.getState().drafts.a.images).toEqual([picture]);
});
