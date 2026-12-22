import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { FindBar, findIn } from "@/features/work/Find";
import { goBack } from "@/hooks/useLayer";
import { Menu } from "@/features/work/ui";

const pause = (ms = 90) => new Promise((done) => setTimeout(done, ms));
const chosen = vi.fn();
const start = () => render(<Menu label="More" items={[{ label: "Do it", onSelect: chosen }]}><button type="button">Open</button></Menu>);

beforeEach(() => {
  vi.stubGlobal("matchMedia", () => ({ matches: true, addEventListener() {}, removeEventListener() {} }));
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} unobserve() {} });
});
afterEach(cleanup);

it("Back closes what lies over the page, and stays on the page", async () => {
  window.history.pushState({ page: 1 }, "", "/here");
  start();
  fireEvent.click(screen.getByText("Open"));
  await pause();
  expect(window.history.state).toEqual({ page: 1, layer: true });
  window.history.back();
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  await pause();
  expect([window.location.pathname, window.history.state]).toEqual(["/here", { page: 1 }]);
});

it("Back closes the search in a flow", async () => {
  vi.stubGlobal("CSS", {});
  window.history.pushState({ page: 7 }, "", "/flow");
  findIn("a");
  render(<FindBar flow="a" />);
  screen.getByRole("search");
  await pause();
  window.history.back();
  await waitFor(() => expect(screen.queryByRole("search")).toBeNull());
  expect(window.history.state).toEqual({ page: 7 });
});

it("Back closes what was opened over a search, and then the search", async () => {
  vi.stubGlobal("CSS", {});
  const heard = vi.fn();
  window.history.pushState({ page: 8 }, "", "/flow");
  findIn("a");
  render(<FindBar flow="a" />);
  await pause();
  window.addEventListener("popstate", heard);
  window.history.pushState({ page: 9 }, "", "/flow");  // Such as the panel with the files.
  goBack(() => {});
  await pause();
  expect([heard.mock.calls.length, !!screen.queryByRole("search")]).toEqual([1, true]);
  goBack(() => {});
  await pause();
  expect([heard.mock.calls.length, !!screen.queryByRole("search"), window.history.state]).toEqual([1, false, { page: 8 }]);
  window.removeEventListener("popstate", heard);
});

it("a menu that closed by itself leaves no step behind", async () => {
  window.history.pushState({ page: 2 }, "", "/there");
  const before = window.history.length;
  start();
  fireEvent.click(screen.getByText("Open"));
  await pause();
  fireEvent.click(screen.getByText("Do it"));
  await waitFor(() => expect(window.history.state).toEqual({ page: 2 }));
  expect(chosen).toHaveBeenCalledOnce();
  expect(window.history.length).toBeLessThanOrEqual(before + 1);
});

it("the step below something that was opened from a menu is passed over", async () => {
  window.history.pushState({ page: 3 }, "", "/list");
  start();
  fireEvent.click(screen.getByText("Open"));
  await pause();
  window.history.pushState({ page: 4 }, "", "/open");
  fireEvent.click(screen.getByText("Do it"));
  await pause();
  expect(window.location.pathname).toBe("/open");
  window.history.back();
  await waitFor(() => expect([window.location.pathname, window.history.state]).toEqual(["/list", { page: 3 }]));
});

it("the router hears of a real step back only", async () => {
  const heard = vi.fn();
  window.addEventListener("popstate", heard);
  window.history.pushState({ page: 5 }, "", "/first");
  window.history.pushState({ page: 6 }, "", "/second");
  start();
  fireEvent.click(screen.getByText("Open"));
  await pause();
  fireEvent.click(screen.getByText("Do it"));
  await pause(150);
  expect(window.history.state).toEqual({ page: 6 });
  fireEvent.click(screen.getByText("Open"));
  await pause();
  window.history.back();
  await pause(150);
  expect(window.history.state).toEqual({ page: 6 });
  expect(heard).not.toHaveBeenCalled();
  window.history.back();
  await waitFor(() => expect(heard).toHaveBeenCalledOnce());
  expect(window.location.pathname).toBe("/first");
  window.removeEventListener("popstate", heard);
});
