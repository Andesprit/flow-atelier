// This runs local-only workflows in a disposable user directory. Pass a built CLI path.
import { strict as assert } from "node:assert";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { readFile, writeFile, realpath, mkdir, mkdtemp, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { setTimeout as pause } from "node:timers/promises";
import { chromium } from "playwright";

const cli = resolve(process.argv[2]);
const base = await realpath(await mkdtemp(join(tmpdir(), "atelier-review-")));
const user = join(base, "user");
const first = join(base, "one");
const second = join(base, "two");
const env = {
  PATH: process.env.PATH,
  HOME: base,
  ATELIER_GLOBAL_ATELIER_DIR: user,
  ATELIER_NO_UPDATE_CHECK: "1",
  PYTHONDONTWRITEBYTECODE: "1",
  NO_COLOR: "1",
  COLUMNS: "140",
  TZ: "UTC",
};
let processExit,
  server,
  port = 0,
  output;
const recipe = (label, script) =>
  "name: review\ndescription: " +
  label +
  "\ninputs:\n  note:\n    description: A note\n    default: safe\ntasks:\n  - name: verify\n    description: Write once\n    tool: tool:bash\n    task: '" +
  script +
  "'\n";
async function writeRecipe(directory, content) {
  const path = join(directory, "conduits", "review");
  await mkdir(path, { recursive: true });
  await writeFile(join(path, "conduit.yaml"), content);
}
async function stop() {
  if (!server || server.exitCode !== null || server.signalCode) return;
  server.kill("SIGINT");
  await processExit;
}
async function serve(project, scheduler = false) {
  await stop();
  output = "";
  server = spawn(
    cli,
    ["serve", "--port", String(port), ...(scheduler ? ["--reload-interval", "1"] : ["--no-scheduler"])],
    { cwd: project, env, stdio: ["ignore", "pipe", "pipe"] },
  );
  processExit = once(server, "exit");
  for (const stream of [server.stdout, server.stderr])
    stream.on("data", (chunk) => {
      output += chunk.toString();
    });
  for (let i = 0; i < 280 && server.exitCode === null; i++) {
    const match = output.match(/http:\/\/127\.0\.0\.1:([0-9]+)/);
    if (match) {
      if (port) assert.equal(Number(match[1]), port);
      port = Number(match[1]);
      const url = "http://127.0.0.1:" + port;
      if (
        await fetch(url)
          .then((r) => r.ok)
          .catch(() => false)
      )
        return url;
    }
    await pause(100);
  }
  throw new Error(output);
}
const browser = await chromium.launch();
const context = await browser.newContext({ viewport: { width: 1430, height: 950 } });
let page;
const ws = [],
  errors = [];
async function navigate(url, fresh = false) {
  if (fresh || !page) {
    page = await context.newPage();
    page.setDefaultTimeout(7500);
    page.on("pageerror", (error) => errors.push(String(error)));
    page.on("websocket", (socket) =>
      socket.on("framesent", ({ payload }) => {
        try {
          const m = JSON.parse(payload);
          if (m.type === "run") ws.push(m);
        } catch {}
      }),
    );
    page.on("response", (r) => {
      if (r.status() >= 500) errors.push(r.url() + ": " + r.status());
    });
  }
  await page.goto(url, { waitUntil: "domcontentloaded" });
}
async function view() {
  await pause(550);
  console.log(
    (await page.locator("body").ariaSnapshot())
      .replaceAll(base, "TEST")
      .split("\n")
      .filter((line) => !/img|separator|^ *- generic(?:$|:)/.test(line))
      .join("\n")
      .slice(0, 3150),
  );
}
const visible = (selector) => page.locator(selector).first().waitFor();
const click = (selector) => page.locator(selector).click();
const type = (selector, value) => page.locator(selector).fill(value);
async function checkPreview() {
  await visible('[aria-label="Review before launch"] pre');
  return page.locator('[aria-label="Review before launch"]').first().innerText();
}
// The review names the folder only when it is not the one in the field.
async function checkRunFolder(path) {
  const review = await checkPreview();
  assert.equal(await page.locator("#run-path").inputValue(), path);
  assert.ok(!review.includes("Runs in"), review);
}
try {
  for (const directory of [first, second]) {
    await writeRecipe(
      join(directory, ".atelier"),
      recipe("Local review", "echo began >> starts.txt && sleep 4 && echo done >> results.txt"),
    );
  }
  await writeRecipe(user, recipe("Global fallback", "echo global >> global.txt"));
  await mkdir(join(first, "subfolder"));
  await mkdir(join(first, ".atelier/conduits/unavailable"));
  await writeFile(join(first, ".atelier/conduits/unavailable/conduit.yaml"), "tasks: [");
  const origin = await serve(first);
  await navigate(origin + "/dashboard");

  const text = async (selector) => page.locator(selector).innerText();
  const file = async (path) => (await readFile(path, "utf8").catch(() => "")).trim();
  async function until(found) {
    for (let i = 0; i < 120; i++) {
      if (await found()) return;
      await pause(100);
    }
    throw new Error("Expected change not observed");
  }
  const getButton = (name, options) => page.getByRole("button", { name, ...options });
  const launch = '[data-testid="run-conduit"]';
  const code = "private-value-592819";
  const script = "echo began >> starts.txt && sleep 4 && echo done >> results.txt";
  assert.match(await checkPreview(), /Project workflow/);
  assert.match(await text("body"), /unavailable[\s\S]*cannot run/i);
  await type("#input-note", code);
  await type("#run-path", join(first, "subfolder"));
  await page.getByRole("checkbox", { name: /remember this folder/i }).check();
  await checkRunFolder(join(first, "subfolder"));
  await page.reload();
  await checkRunFolder(join(first, "subfolder"));
  assert.notEqual(await page.locator("#input-note").inputValue(), code);
  await type("#input-note", code);
  await click(launch);
  const starts = join(first, "subfolder", "starts.txt"),
    results = join(first, "subfolder", "results.txt");
  await until(async () => (await file(starts)) === "began");
  assert.equal(ws.length, 1);
  assert.match(ws[0].launchDigest ?? ws[0].launch_digest, /^[0-9a-f]{64}$/);
  assert.equal(ws[0].runPath ?? ws[0].run_path, join(first, "subfolder"));
  await page.close();
  await navigate(origin + "/dashboard", true);
  await visible("#run-path");
  await until(async () => (await file(results)) === "done");
  await pause(500);
  assert.equal(await file(starts), "began");
  assert.equal(await file(results), "done");
  assert.equal(ws.length, 1);
  const saved = await page.evaluate(() => JSON.stringify([localStorage, sessionStorage]));
  assert.ok(!saved.includes(code));
  console.log("PASS broken recipe listing, ephemeral inputs, close/reopen and exactly one execution");

  await click('[href="/kanban"]');
  await getButton("Add", { exact: true }).click();
  await getButton(/A workflow/).click();
  await page.getByRole("dialog").getByRole("button", { name: /Local review/ }).click();
  await checkPreview();
  await page.getByRole("dialog").locator('input[placeholder="safe"]').fill("board-ready");
  await getButton("Add to the board").click();
  await page.getByRole("dialog").waitFor({ state: "hidden" });

  await click('[data-testid="task-card"] h3 button');
  await checkPreview();
  assert.equal(
    await page.getByRole("dialog").locator('input[placeholder="safe"]').inputValue(),
    "board-ready",
  );
  const index = ws.length;
  await click('[data-testid="ntd-submit"]');
  await until(async () => (await file(join(first, "starts.txt"))) === "began");
  assert.equal(ws.length, index + 1);
  assert.equal(ws[index].origin, "kanban");
  assert.equal(ws[index].run_path, first);
  assert.match(ws[index].launch_digest, /^[0-9a-f]{64}$/);
  assert.deepEqual(ws[index].inputs, { note: "board-ready" });
  await until(async () => (await file(join(first, "results.txt"))) === "done");
  await pause(600);
  assert.equal(await file(join(first, "starts.txt")), "began");
  console.log("PASS board launched one reviewed command with the chosen inputs");

  await click('nav [href="/designer"]');
  await getButton(/open another workflow/).click();
  await getButton(/Local review/).click();
  await page.getByText("Write once", { exact: true }).first().click();
  const description = page.getByRole("complementary").getByRole("textbox").nth(1);
  assert.equal(await description.inputValue(), "Write once");
  await description.fill("Write once edited");
  await getButton("Save workflow").click();

  await visible("#run-path");
  await page.reload();
  const stored = await file(join(first, ".atelier/conduits/review/conduit.yaml"));
  assert.ok(stored.includes("Write once edited"));
  assert.ok(stored.includes(script));
  assert.ok(stored.includes("default: safe"));
  assert.ok((await checkPreview()).includes(script));
  assert.equal(await page.locator("#input-note").getAttribute("placeholder"), "safe");
  console.log("PASS Designer description changed, command and default preserved on disk and on reload");

  await type("#run-path", join(first, "subfolder"));
  await page.getByRole("checkbox", { name: /remember this folder/i }).check();
  await type("#input-note", code);
  await checkPreview();
  await page.goto("about:blank");
  assert.equal(await serve(second), origin);
  await navigate(origin + "/dashboard");
  const otherPreview = await checkPreview();
  assert.match(otherPreview, /Project workflow/);
  assert.ok(!otherPreview.includes(first));
  await checkRunFolder(second);
  assert.equal(await page.locator("#input-note").inputValue(), "");
  assert.ok(!(await page.getByRole("checkbox", { name: /remember this folder/i }).isChecked()));
  await click('nav [href="/kanban"]');
  await getButton("Add", { exact: true }).waitFor();
  assert.equal(await page.locator('[data-testid="task-card"]').count(), 0);
  await click('nav [href="/dashboard"]');
  await type("#run-path", join(second, ".atelier"));
  await page.getByRole("checkbox", { name: /remember this folder/i }).check();
  await type("#input-note", code);
  await checkPreview();
  await rm(join(second, ".atelier/conduits/review/conduit.yaml"));
  await page.reload();
  const globalPreview = await checkPreview();
  assert.match(globalPreview, /Global workflow/);
  assert.equal(await page.locator("#run-path").inputValue(), second);
  assert.equal(await page.locator("#input-note").inputValue(), "");
  assert.ok(!(await page.getByRole("checkbox", { name: /remember this folder/i }).isChecked()));
  console.log("PASS same address and name, independent project path, board and inputs, global fallback");

  await page.getByRole("tab", { name: /Scheduled/ }).click();
  await page.getByText("Scheduler off", { exact: true }).waitFor();
  await page.goto("about:blank");
  assert.equal(await serve(second, true), origin);
  await navigate(origin + "/dashboard");
  await checkPreview();
  const request = async (path, data) => {
    const res = await page.request.fetch(origin + path, {
      method: data ? "POST" : "GET",
      headers: { Origin: origin },
      data,
    });
    if (!res.ok()) throw new Error(path + " returned " + res.status() + " " + (await res.text()));
    return res.json();
  };
  const recipeInfo = await request("/conduits/review");
  const preview = await request("/conduits/review/preview", {
    recipe_scope: recipeInfo.recipe_scope,
    run_path: second,
    schedule: true,
  });
  assert.equal(preview.source, "global");
  const job = await request("/schedules", {
    conduit_name: "review",
    run_path: second,
    inputs: { note: "safe" },
    launch_digest: preview.launch_digest,
    schedule: {
      mode: "once",
      name: "Check once",
      timezone: "UTC",
      run_at: new Date(Date.now() + 4800).toISOString(),
    },
  });
  const status = await request("/schedules/status");
  assert.equal(status.active, true);
  assert.equal(status.entries[0].id, job.id);
  assert.equal(status.entries[0].folder, second);
  assert.equal(status.entries[0].timezone, "UTC");
  assert.ok(status.entries[0].next_fire);
  await page.reload();
  await page.getByRole("tab", { name: /Scheduled/ }).click();
  await page.getByText("Scheduler active", { exact: true }).first().waitFor();
  await until(async () => (await file(join(second, "global.txt"))) === "global");
  await until(async () => !!(await request("/schedules/status")).entries[0].last_flow_id);
  const after = await request("/schedules/status");
  assert.equal(after.entries[0].last_status, "succeeded");
  assert.equal(after.entries[0].next_fire, null);
  await page.goto("about:blank");
  await serve(second, true);
  await pause(1750);
  assert.equal(await file(join(second, "global.txt")), "global");
  console.log("PASS scheduler off and on, timezone, folder, next fire, one execution after restart");

  await navigate(origin);
  await visible('[data-testid="workspace"]');
  await getButton(/Open a terminal/).click();
  await visible(".xterm-screen");
  await page.keyboard.type("echo typed-$((40+2)) > typed.txt\n");
  await until(async () => (await file(join(second, "typed.txt"))) === "typed-42");
  await page.reload();
  await visible(".xterm-screen");
  await getButton("Files", { exact: true }).click();
  await page.getByRole("complementary", { name: "Files" }).getByText("typed.txt").click();
  await page.locator(".cm-content").getByText("typed-42").waitFor();
  console.log("PASS workspace terminal survives a reload, and the editor opens what it wrote");

  assert.deepEqual(errors, []);
} catch (error) {
  if (page && !page.isClosed()) await view().catch(() => {});
  console.log(output.slice(-1200));
  throw error;
} finally {
  await browser.close();
  await stop();
  await rm(base, { recursive: true, force: true });
}
