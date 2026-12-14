import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { _electron as electron, expect, test, type ElectronApplication, type Page } from "@playwright/test";

const APP_DIR = path.resolve("apps/desktop");
const SAMPLE_CONFIG = path.resolve("examples/sample-team.json");

let userData: string;
let app: ElectronApplication | undefined;
const problems: string[] = [];

async function launch(): Promise<Page> {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined && key !== "ELECTRON_RUN_AS_NODE" && key !== "VITE_DEV_SERVER_URL") env[key] = value;
  }
  app = await electron.launch({ args: [APP_DIR], env: { ...env, AGENT_OFFICE_USER_DATA: userData } });
  const page = await app.firstWindow();
  page.on("pageerror", (error) => problems.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error") problems.push(message.text());
  });
  return page;
}

async function quit(): Promise<void> {
  await app?.close();
  app = undefined;
}

const canvasStats = (page: Page) => page.evaluate(() => window.__agentOfficeDebug?.stats() ?? null);

test.beforeEach(() => {
  userData = mkdtempSync(path.join(tmpdir(), "agent-office-e2e-"));
  problems.length = 0;
});

test.afterEach(async () => {
  await quit();
  rmSync(userData, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
});

test("imports a team, generates the office and restores it after a restart", async ({}, testInfo) => {
  let page = await launch();
  await expect(page.getByText("Your office is empty")).toBeVisible();

  await page.getByTestId("config-file-input").setInputFiles(SAMPLE_CONFIG);
  await expect(page.getByTestId("team-summary")).toHaveText("5 agents · 6 rooms");
  await expect(page.locator("[data-testid=agent-list] li.agent")).toHaveCount(5);
  await expect.poll(() => canvasStats(page)).toMatchObject({ rooms: 6, characters: 5 });
  await page.screenshot({ path: testInfo.outputPath("office.png") });

  await page.getByRole("button", { name: "Add agent" }).click();
  const form = page.getByTestId("agent-form");
  await form.getByLabel("Id").fill("coder-2");
  await form.getByLabel("Name").fill("Second Coder");
  await form.getByLabel("Role").fill("Developer");
  await form.getByLabel("Reports to").selectOption("orchestrator");
  await form.getByRole("button", { name: "Add agent" }).click();
  await expect(page.getByTestId("team-summary")).toHaveText("6 agents · 6 rooms");

  await page.locator('li[data-agent-id="reviewer"]').getByRole("button", { name: "Remove" }).click();
  await expect(page.getByTestId("team-summary")).toHaveText("5 agents · 5 rooms");

  await page.getByRole("tab", { name: "Office" }).click();
  const lock = page.locator('li[data-room-id="room-research"]').getByLabel("Lock");
  await lock.click();
  await expect(lock).toBeChecked();
  await expect.poll(() => canvasStats(page)).toMatchObject({ rooms: 5, characters: 5 });

  await quit();
  page = await launch();

  await expect(page.getByTestId("team-summary")).toHaveText("5 agents · 5 rooms");
  await expect(page.locator('li[data-agent-id="coder-2"]')).toContainText("Second Coder");
  await expect(page.locator('li[data-agent-id="reviewer"]')).toHaveCount(0);
  await expect.poll(() => canvasStats(page)).toMatchObject({ rooms: 5, characters: 5 });
  await page.getByRole("tab", { name: "Office" }).click();
  await expect(page.locator('li[data-room-id="room-research"]').getByLabel("Lock")).toBeChecked();
  await expect(page.locator('li[data-room-id="room-development"]')).toContainText("2 of 2 desks in use");

  expect(problems).toEqual([]);
});

test("characters react to simulated events and the feed records them", async () => {
  const page = await launch();
  await page.getByRole("button", { name: "Sample team", exact: true }).click();
  await expect(page.getByTestId("team-summary")).toHaveText("5 agents · 6 rooms");
  const character = (agentId: string) => page.evaluate((id) => window.__agentOfficeDebug?.character(id) ?? null, agentId);
  const trigger = async (label: string) => {
    await page.getByRole("tab", { name: "Setup" }).click();
    await page.getByTestId("mock-triggers").getByRole("button", { name: label, exact: true }).click();
  };

  await page.locator('li[data-agent-id="tester"] .agent-main').click();
  await expect(page.getByTestId("agent-status")).toHaveText("unknown");
  await trigger("Run command");
  await expect.poll(() => character("tester")).toMatchObject({ action: "running_command", status: "working" });
  await trigger("Tool fails");
  await expect.poll(() => character("tester")).toMatchObject({ action: "debugging", state: "debugging" });
  await trigger("Complete task");
  await expect.poll(() => character("tester"), { timeout: 10_000 }).toMatchObject({ action: "celebrating" });
  await page.getByRole("tab", { name: "Agent" }).click();
  await expect(page.getByTestId("agent-status")).toHaveText("completed");

  await page.getByRole("tab", { name: "Team" }).click();
  await page.locator('li[data-agent-id="orchestrator"] .agent-main').click();
  await trigger("Delegate");
  await expect.poll(() => character("orchestrator")).toMatchObject({ action: "walking", moving: true });

  await page.getByRole("tab", { name: "Feed" }).click();
  const rows = page.locator("[data-testid=event-list] li");
  await expect(rows.filter({ hasText: "Bash failed: 2 tests failed" })).toHaveCount(1);
  await expect(rows.filter({ hasText: "Assigned task to" })).toHaveCount(1);
  await page.getByLabel("Filter by event type").selectOption("tool.failed");
  await expect(rows).toHaveCount(1);
  await page.getByLabel("Filter by event type").selectOption("");
  await page.getByLabel("Filter by agent").selectOption("orchestrator");
  await expect(rows).toHaveCount(1);
  await page.getByLabel("Filter by agent").selectOption("");

  await page.getByRole("tab", { name: "Setup" }).click();
  await page.getByRole("button", { name: "Start mock activity" }).click();
  const busy = async () => {
    const views = await Promise.all(["researcher", "coder", "reviewer", "tester", "orchestrator"].map(character));
    return views.filter((view) => view && view.status !== "unknown").length;
  };
  await expect.poll(busy, { timeout: 30_000 }).toBeGreaterThanOrEqual(3);
  await page.getByRole("button", { name: "Stop mock activity" }).click();
  expect(problems).toEqual([]);
});

test("rejects a malformed configuration and keeps the current team", async () => {
  const page = await launch();
  await page.getByRole("button", { name: "Sample team", exact: true }).click();
  await expect(page.getByTestId("team-summary")).toHaveText("5 agents · 6 rooms");

  await page.getByRole("button", { name: "Paste JSON" }).click();
  const editor = page.getByLabel("Agent configuration JSON");
  await editor.fill('{ "agents": [ { "id": "a", "name": "A", "role": "Developer", "parentAgentId": "ghost" } ] }');
  await page.getByRole("button", { name: "Import", exact: true }).click();
  await expect(page.getByTestId("team-errors")).toContainText('"ghost", which does not exist');

  await editor.fill("{ not json");
  await page.getByRole("button", { name: "Import", exact: true }).click();
  await expect(page.getByTestId("team-errors")).toContainText("not valid JSON");
  await expect(page.getByTestId("team-summary")).toHaveText("5 agents · 6 rooms");
});
