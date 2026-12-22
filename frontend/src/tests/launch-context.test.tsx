// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { InputForm } from "@/features/dashboard/components/input-form";
import { ScheduledJobs } from "@/features/dashboard/components/scheduled-jobs";
import { fetchJson } from "@/services/client";

vi.mock("@/services/client", () => ({ BASE_URL: "", USE_MOCK: false, fetchJson: vi.fn() }));
const review = (path: string, scope: string) => ({
  name: "review", description: "", tasks: [], inputs: { text: "describe a change" },
  runPath: path, recipeScope: scope,
});
const preview = {
  runPath: "/A/folder", recipePath: "/A/.atelier/conduits/review/conduit.yaml", source: "project",
  launchDigest: "digest", effects: ["review.test · Shell · can change files", "review.agent · harness:codex · read-only"],
};
afterEach(() => {
  cleanup();
  vi.resetAllMocks();
  sessionStorage.clear();
  localStorage.clear();
});

it("clears unsaved inputs and paths when the same name changes project, source or definition", async () => {
  vi.mocked(fetchJson).mockResolvedValue(preview);
  const run = vi.fn();
  const form = (path: string, scope: string) => <InputForm conduit={review(path, scope)} onRun={run} />;
  const { rerender } = render(form("/A", "project-A"));
  const path = () => screen.getByLabelText("Working directory") as HTMLInputElement;
  const text = () => screen.getByLabelText("text") as HTMLInputElement;
  fireEvent.change(path(), { target: { value: "/A/folder" } });
  fireEvent.click(screen.getByLabelText(/Remember this folder/));
  fireEvent.change(text(), { target: { value: "sensitive value" } });
  fireEvent.blur(text());
  expect(JSON.stringify(localStorage) + JSON.stringify(sessionStorage)).not.toContain("sensitive value");
  expect(screen.getByTestId("run-conduit").hasAttribute("disabled")).toBe(true);
  await screen.findByText(/harness:codex · read-only/);
  fireEvent.click(screen.getByTestId("run-conduit"));
  expect(run).toHaveBeenCalledWith({ text: "sensitive value" }, "/A/folder", "digest");
  rerender(form("/B", "project-B"));
  expect(text().value).toBe("");
  expect(path().value).toBe("/B");
  expect(screen.getByTestId("run-conduit").hasAttribute("disabled")).toBe(true);
  rerender(form("/A", "global-A"));
  expect(path().value).toBe("/A");
  rerender(form("/A", "project-A"));
  expect(text().value).toBe("");
  expect(path().value).toBe("/A/folder");
  fireEvent.click(screen.getByLabelText(/Remember this folder/));
  expect(sessionStorage.length).toBe(0);
});

it("prevents a run when the folder or recipe cannot be reviewed", async () => {
  vi.mocked(fetchJson).mockRejectedValue(new Error("Review the new recipe"));
  const run = vi.fn();
  render(<InputForm conduit={review("/A", "scope")} onRun={run} />);
  await screen.findByRole("alert");
  expect(screen.getByRole("alert").textContent).toContain("Review the new recipe");
  fireEvent.submit(screen.getByTestId("input-form"));
  expect(run).not.toHaveBeenCalled();
});

it("labels the scheduler as off even though a future time is available", async () => {
  vi.mocked(fetchJson).mockResolvedValue({
    active: false, timezone: "America/Bogota",
    entries: [{ id: "SCH-1", folder: "/A", timezone: "UTC", nextFire: "2030-06-02T06:00:00+00:00" }],
  });
  render(<ScheduledJobs jobs={[{
    id: "SCH-1", conduitName: "review", inputs: {}, createdAt: 1, runsCompleted: 0, status: "active",
    schedule: { mode: "recurring", days: [1], times: ["06:00"] },
  }]} />);
  await waitFor(() => expect(screen.getByRole("status").textContent).toContain("Scheduler off"));
  expect(screen.getByText(/Planned while off/).textContent).toContain("UTC");
  expect(screen.getByText("/A")).toBeTruthy();
});
