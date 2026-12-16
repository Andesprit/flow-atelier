// @vitest-environment jsdom
import { describe, it, expect, beforeEach } from "vitest";
import { forgetLegacyValues, loadRunPath, saveRunPath } from "@/services/api/conduit-run-path";
import { CONDUIT_INPUTS_STORAGE_KEY, CONDUIT_RUN_PATHS_STORAGE_KEY } from "@/constants/dashboard";

describe("project-scoped launch storage", () => {
  beforeEach(() => { localStorage.clear(); sessionStorage.clear(); });

  it("discards saved input values and legacy name-only paths, including unexpired ones", () => {
    localStorage.setItem(CONDUIT_INPUTS_STORAGE_KEY, JSON.stringify({ review: { inputs: { token: "private" }, savedAt: Date.now() } }));
    localStorage.setItem(CONDUIT_RUN_PATHS_STORAGE_KEY, JSON.stringify({ review: "/wrong" }));
    forgetLegacyValues();
    expect(localStorage.length).toBe(0);
    expect(loadRunPath("A")).toBeNull();
  });

  it("keeps opted-in paths only for the specific scope in this tab", () => {
    saveRunPath("A", "/first");
    saveRunPath("B", "/second");
    expect(loadRunPath("A")).toBe("/first");
    expect(loadRunPath("B")).toBe("/second");
    expect(loadRunPath("C")).toBeNull();
    expect(loadRunPath(undefined)).toBeNull();
    expect(localStorage.length).toBe(0);
    saveRunPath("A", null);
    expect(loadRunPath("A")).toBeNull();
    expect(loadRunPath("B")).toBe("/second");
  });

  it("does not guess a path if storage is corrupt", () => {
    sessionStorage.setItem(CONDUIT_RUN_PATHS_STORAGE_KEY, "bad");
    expect(loadRunPath("A")).toBeNull();
    expect(saveRunPath("A", "/p")).toBe(false);
  });
});
