import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { waitFor } from "./waitFor.ts";

const port = process.env.BROWSER_TEST_PORT || "7777";
const fixturePath = "/__links-check";
const fixtureHost = "affitalink-storage.localhost";
const fixtureUrl = `http://${fixtureHost}:${port}${fixturePath}`;

type ProtocolResponse = {
  id?: number;
  result?: unknown;
  error?: { message: string };
};

async function connectToPage(endpoint: string) {
  const targets = await fetch(`http://127.0.0.1:${endpoint}/json/list`).then((response) => response.json()) as
    { type: string; webSocketDebuggerUrl: string }[];
  const tab = targets.find((target) => target.type === "page");
  assert.ok(tab, "Chromium must expose the test tab");
  const socket = new WebSocket(tab.webSocketDebuggerUrl);
  await waitFor("Chromium DevTools to connect", async () => socket.readyState === WebSocket.OPEN);
  let nextId = 0;

  function send<T>(method: string, params: object = {}) {
    const id = ++nextId;
    return new Promise<T>((resolve, reject) => {
      const timeout = setTimeout(() => {
        socket.removeEventListener("message", receive);
        reject(new Error(`Chromium did not respond to ${method}`));
      }, 5000);
      function receive(event: MessageEvent) {
        const response = JSON.parse(String(event.data)) as ProtocolResponse;
        if (response.id !== id) return;
        clearTimeout(timeout);
        socket.removeEventListener("message", receive);
        if (response.error) reject(new Error(`${method}: ${response.error.message}`));
        else resolve(response.result as T);
      }
      socket.addEventListener("message", receive);
      socket.send(JSON.stringify({ id, method, params }));
    });
  }

  async function evaluate<T>(expression: string): Promise<T> {
    const response = await send<{ result: { value: T }; exceptionDetails?: { text: string } }>(
      "Runtime.evaluate", { expression, returnByValue: true },
    );
    if (response.exceptionDetails) throw new Error(response.exceptionDetails.text);
    return response.result.value;
  }

  return { send, evaluate, close: () => socket.close() };
}

await waitFor("Next.js to serve the browser fixture", async () => {
  const response = await fetch(`http://127.0.0.1:${port}${fixturePath}`, {
    signal: AbortSignal.timeout(15_000),
  }).catch(() => null);
  const markup = await response?.text();
  return response?.ok && Boolean(markup?.includes("Workflow checks"));
}, 60_000);

const profile = await mkdtemp(join(tmpdir(), "affitalink-chrome-"));
const downloads = await mkdtemp(join(tmpdir(), "affitalink-downloads-"));
const chrome = spawn(process.env.CHROME_BIN || "google-chrome", [
  "--headless", "--disable-background-networking", "--no-first-run", "--no-default-browser-check",
  "--remote-debugging-address=127.0.0.1", "--remote-debugging-port=0", `--user-data-dir=${profile}`,
  `--host-resolver-rules=MAP ${fixtureHost} 127.0.0.1`, "about:blank",
], { stdio: ["ignore", "ignore", "pipe"] });
const closed = new Promise<void>((resolve) => chrome.once("close", () => resolve()));
let chromeError: Error | undefined;
let stderr = "";
chrome.once("error", (error) => { chromeError = error; });
chrome.stderr.setEncoding("utf8").on("data", (chunk: string) => { stderr += chunk; });
let page: Awaited<ReturnType<typeof connectToPage>> | undefined;

try {
  const endpoint = await waitFor("Chromium to start", async () => {
    if (chromeError) throw chromeError;
    if (chrome.exitCode !== null) throw new Error(`Chromium exited with ${chrome.exitCode}\n${stderr}`);
    const portFile = await readFile(join(profile, "DevToolsActivePort"), "utf8").catch(() => "");
    return portFile.split("\n")[0] || undefined;
  });
  const tab = await connectToPage(endpoint);
  page = tab;
  await tab.send("Browser.setDownloadBehavior", { behavior: "allow", downloadPath: downloads });
  const navigation = await tab.send<{ errorText?: string }>("Page.navigate", { url: fixtureUrl });
  assert.equal(navigation.errorText, undefined);

  const frame = `document.querySelector('iframe[title="Links under test"]')`;
  const links = `${frame}?.contentDocument`;
  const checkbox = `${links}?.querySelector('input[aria-label="Checked: CJ offer 1"]')`;
  const savedTime = `${links}?.querySelector("time")?.dateTime`;
  const button = (label: string, doc = "document") =>
    `Array.from(${doc}?.querySelectorAll("button") || []).find(button => button.textContent.trim() === ${JSON.stringify(label)})`;

  async function click(label: string, doc = "document") {
    const selector = button(label, doc);
    await waitFor(`the ${label} button`, () => tab.evaluate<boolean>(`Boolean(${selector} && !${selector}.disabled)`));
    await tab.evaluate(`${selector}.click()`);
  }

  await click("Prepare test");
  await waitFor("the isolated Links fixture", () => tab.evaluate<boolean>(
    `Array.from(document.querySelectorAll('p[role="status"]')).some(status => status.textContent === "Links ready")`,
  ));
  await tab.evaluate(`(() => {
    const response = document.querySelector("select");
    response.value = "partial";
    response.dispatchEvent(new Event("change", { bubbles: true }));
  })()`);
  await click("Get links", links);
  await waitFor("the partial collection result and saved offer", () => tab.evaluate<boolean>(
    `Boolean(${checkbox}) && ${links}.body.innerText.includes("1 link saved. Collection incomplete.")`,
  ));

  await tab.evaluate(`${checkbox}.click()`);
  const checkedAt = await waitFor("the checked timestamp", () => tab.evaluate<string | undefined>(savedTime));
  assert.ok(Number.isFinite(Date.parse(checkedAt)), "The check must save a valid timestamp");
  await tab.evaluate(`${frame}.contentWindow.affitalinkBeforeReload = true`);
  await click("Reload links");
  await waitFor("the checked offer in the reloaded document", () => tab.evaluate<boolean>(
    `${frame}?.contentWindow?.affitalinkBeforeReload !== true && Boolean(${checkbox}?.checked) && ${savedTime} === ${JSON.stringify(checkedAt)}`,
  ));

  await click("Export CSV", links);
  const filename = await waitFor("the completed CSV download", async () =>
    (await readdir(downloads)).find((file) => file.endsWith(".csv")));
  const csv = await readFile(join(downloads, filename), "utf8");
  const [header, row, ...extra] = csv.split("\r\n");
  assert.match(header, /"checked","checkedAt"$/);
  assert.match(row, /^"cj","Sample Shop","CJ offer 1",/);
  assert.ok(row.endsWith(`,"true","${checkedAt}"`));
  assert.deepEqual(extra, []);
  console.log("PASS: partial collection, check and reload, and a CSV file with the saved time");
} catch (error) {
  const status = await page?.evaluate<string>(
    `Array.from(document.querySelectorAll('[role="status"], [role="alert"]')).map(element => element.textContent).join("\\n")`,
  ).catch(() => undefined);
  if (status) console.error(`Fixture status\n${status}`);
  throw error;
} finally {
  page?.close();
  chrome.kill();
  await closed;
  await rm(profile, { recursive: true, force: true });
  await rm(downloads, { recursive: true, force: true });
}
