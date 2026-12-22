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
  const button = (label: string, doc = "document") =>
    `Array.from(${doc}?.querySelectorAll("button") || []).find(button => (button.getAttribute("aria-label") || button.textContent.trim()) === ${JSON.stringify(label)})`;
  const offerAction = (action: "Stage" | "Unstage", title: string, doc = "document") =>
    `${doc}?.querySelector(${JSON.stringify(`button[aria-label="${action}: ${title}"]`)})`;

  async function clickControl(selector: string, description: string) {
    await waitFor(description, () => tab.evaluate<boolean>(`Boolean(${selector} && !${selector}.disabled)`));
    await tab.evaluate(`${selector}.click()`);
  }

  async function click(label: string, doc = "document") {
    await clickControl(button(label, doc), `the ${label} button`);
  }

  async function waitForOffers(action: "Stage" | "Unstage", expected: string[], doc = "document") {
    await waitFor(`${action} offers ${expected.join(", ")}`, () => tab.evaluate<boolean>(
      `JSON.stringify(Array.from(${doc}?.querySelectorAll('tbody button[aria-label]') || []).map(button => button.getAttribute("aria-label")).sort()) === ${JSON.stringify(JSON.stringify(expected.map((title) => `${action}: ${title}`).sort()))}`,
    ));
  }

  async function selectOption(label: string, value: string, doc = "document") {
    const filter = `Array.from(${doc}?.querySelectorAll("label") || []).find(label => label.firstChild?.textContent.trim() === ${JSON.stringify(label)})?.querySelector("select")`;
    await waitFor(`the ${label} option ${value}`, () => tab.evaluate<boolean>(
      `Array.from(${filter}?.options || []).some(option => option.value === ${JSON.stringify(value)})`,
    ));
    await tab.evaluate(`(() => {
      const filter = ${filter};
      filter.value = ${JSON.stringify(value)};
      filter.dispatchEvent(new Event("change", { bubbles: true }));
    })()`);
  }

  async function downloadCsv(testNetwork = false, doc = "document") {
    const prefix = testNetwork ? "affitalink-test-links-" : "affitalink-links-";
    // Chromium may overwrite an earlier download that used the same filename.
    for (const file of await readdir(downloads)) {
      if (file.startsWith(prefix) && file.endsWith(".csv")) await rm(join(downloads, file));
    }
    await click("Export CSV", doc);
    const filename = await waitFor("the completed CSV download", async () => (await readdir(downloads))
      .find((file) => file.startsWith(prefix) && file.endsWith(".csv")));
    return readFile(join(downloads, filename), "utf8");
  }

  async function openLink(path: string) {
    const anchor = `document.querySelector(${JSON.stringify(`a[href="${path}"]`)})`;
    await waitFor(`the ${path} link`, () => tab.evaluate<boolean>(`Boolean(${anchor})`));
    await tab.evaluate(`${anchor}.click()`);
  }

  async function waitForHeading(title: string) {
    await waitFor(`the ${title} screen`, () => tab.evaluate<boolean>(
      `document.querySelector("h1")?.textContent === ${JSON.stringify(title)}`,
    ));
  }

  async function setAdvertiser(name: string, checked: boolean) {
    const input = `Array.from(document.querySelectorAll("label")).find(label => label.textContent.trim() === ${JSON.stringify(name)})?.querySelector('input[type="checkbox"]')`;
    await waitFor(`the ${name} choice`, () => tab.evaluate<boolean>(`Boolean(${input} && !${input}.disabled)`));
    await tab.evaluate(`if (${input}.checked !== ${checked}) ${input}.click()`);
    await waitFor(`${name} selection to save`, () => tab.evaluate<boolean>(
      `${input}?.checked === ${checked} && !${input}.disabled`,
    ));
  }

  await openLink("/");
  await waitForHeading("Dashboard");
  assert.equal(await tab.evaluate(`Boolean(document.querySelector('main a[href="/networks"]')?.textContent.includes("Connect network"))`), true);
  assert.equal(await tab.evaluate(`document.querySelector("main header").textContent.includes("Connect network")`), false);
  await tab.send("Page.navigate", { url: fixtureUrl });

  await click("Prepare test");
  await waitFor("the isolated Links fixture", () => tab.evaluate<boolean>(
    `Array.from(document.querySelectorAll('p[role="status"]')).some(status => status.textContent === "Links ready")`,
  ));
  await selectOption("Response", "partial");
  await click("Get links", links);
  const cjOffer = "CJ offer 1";
  await waitFor("the partial collection result", () => tab.evaluate<boolean>(
    `${links}?.body.innerText.includes("1 link collected. Collection incomplete.")`,
  ));
  await waitForOffers("Stage", [cjOffer], links);
  assert.equal(await tab.evaluate(`Boolean(${button("Export CSV", links)})`), false);
  assert.equal(await tab.evaluate(`Boolean(${links}?.querySelector('tbody input[type="checkbox"]'))`), false);

  const failSave = `Array.from(document.querySelectorAll("label")).find(label => label.textContent.trim() === "Fail row save")?.querySelector("input")`;
  await tab.evaluate(`${failSave}.click()`);
  await clickControl(offerAction("Stage", cjOffer, links), "the CJ Stage button");
  await waitFor("the stage error on the offer row", () => tab.evaluate<boolean>(
    `${links}?.querySelector("tbody [role=alert]")?.textContent.includes("Could not stage this link.")`,
  ));
  await tab.evaluate(`${failSave}.click()`);
  await clickControl(offerAction("Stage", cjOffer, links), "retrying the stage");
  await waitFor("the Inbox to empty after staging", () => tab.evaluate<boolean>(
    `${links}?.body.innerText.includes("No links in the Inbox.")`,
  ));
  await click("Staged", links);
  await waitForOffers("Unstage", [cjOffer], links);

  await click("Inbox", links);
  await selectOption("Response", "changed");
  await click("Get links", links);
  await waitForOffers("Stage", ["RAKUTEN offer 1"], links);
  await click("Staged", links);
  await waitForOffers("Unstage", [cjOffer], links);
  await tab.evaluate(`${frame}.contentWindow.affitalinkBeforeReload = true`);
  await click("Reload links");
  await waitFor("the fresh Links document", () => tab.evaluate<boolean>(
    `${frame}?.contentWindow?.affitalinkBeforeReload !== true && Boolean(${button("Staged", links)})`,
  ));
  await click("Staged", links);
  await waitForOffers("Unstage", [cjOffer], links);
  const csv = await downloadCsv(false, links);
  const [header, row, ...extra] = csv.split("\r\n");
  assert.match(header, /"destinationUrl"$/);
  assert.match(row, /^"cj","Sample Shop","CJ offer 1",/);
  assert.ok(row.includes('"New terms"'));
  assert.deepEqual(extra, []);
  console.log("PASS: partial collection, failed stage recovery, recollection, reload, and staged-only CSV");

  const liveSettings = await tab.evaluate<string>(`localStorage.getItem("affitalink.browser.workspace.v1")`);
  const liveCredentials = await tab.evaluate<string>(`sessionStorage.getItem("affitalink.session.credentials.v1")`);
  assert.ok(liveSettings && liveCredentials, "The fixture must populate the regular browser workspace");

  async function verifyNetworkList(testConnected: boolean) {
    await waitFor("regular statuses and four loaded provider logos", () => tab.evaluate<boolean>(
      `Boolean(document.querySelector('a[href="/networks/rakuten"]')?.textContent.includes("Connected")) &&
        Array.from(document.querySelectorAll('main a[href^="/networks/"] img')).filter(image => image.naturalWidth > 0).length === 4`,
    ));
    const list = await tab.evaluate<string[][]>(
      `Array.from(document.querySelectorAll('main a[href^="/networks/"]')).map(link =>
        [link.getAttribute("href"), ...Array.from(link.querySelectorAll("p")).map(text => text.textContent)])`,
    );
    assert.deepEqual(list.map(([href, name]) => [href, name]), [
      ["/networks/cj", "CJ Affiliate"],
      ["/networks/rakuten", "Rakuten Advertising"],
      ...(testConnected ? [["/networks/testnet", "Test Network"]] : []),
      ["/networks/ebay", "eBay Deals"],
      ["/networks/impact", "impact.com"],
      ...(!testConnected ? [["/networks/testnet", "Test Network"]] : []),
    ]);
    for (const [, name, ...details] of list) {
      assert.ok(details.every((detail) => /^\d+ advertisers selected$/.test(detail)), `${name} must only show connection details`);
    }
  }

  await openLink("/networks");
  await waitForHeading("Networks");
  await verifyNetworkList(false);
  await openLink("/networks/testnet");
  await waitForHeading("Test Network");
  await click("Connect");
  for (const name of ["24S", "Agoda", "Forever 21", "Saks Fifth Avenue", "Yoox"]) {
    await setAdvertiser(name, false);
  }
  await openLink("/links?network=testnet");
  await waitForHeading("Links");
  await waitFor("the empty Test Network Inbox", () => tab.evaluate<boolean>(
    `document.querySelector("main select")?.value === "testnet" && document.body.innerText.includes("No links in the Inbox.")`,
  ));
  await click("Get links");
  await waitFor("the empty advertiser selection error", () => tab.evaluate<boolean>(
    `Array.from(document.querySelectorAll('[role="alert"]')).some(alert => alert.textContent.includes("Select at least one advertiser"))`,
  ));

  await openLink("/networks");
  await openLink("/networks/testnet");
  for (const name of ["24S", "Forever 21", "Saks Fifth Avenue"]) await setAdvertiser(name, true);
  await openLink("/links?network=testnet");
  await click("Get links");
  const firstTestOffer = "15% OFF ON YOUR FIRST PURCHASE";
  const secondTestOffer = "Extra 40% Off Sale";
  await waitForOffers("Stage", [firstTestOffer, secondTestOffer, "Spring Sale"]);
  await clickControl(offerAction("Stage", firstTestOffer), "staging the 24S offer");
  await clickControl(offerAction("Stage", secondTestOffer), "staging the Forever 21 offer");
  await waitForOffers("Stage", ["Spring Sale"]);
  await tab.evaluate("window.affitalinkBeforeReload = true");
  await tab.send("Page.reload");
  await waitFor("the refreshed test Inbox", () => tab.evaluate<boolean>(
    `window.affitalinkBeforeReload !== true && document.querySelector("main select")?.value === "testnet"`,
  ));
  await waitForOffers("Stage", ["Spring Sale"]);
  await click("Staged");
  await waitForOffers("Unstage", [firstTestOffer, secondTestOffer]);
  assert.equal(await tab.evaluate(`Boolean(${button("Get links")})`), false);
  await selectOption("Advertiser", "Forever 21");
  await waitForOffers("Unstage", [secondTestOffer]);

  const testCsv = await downloadCsv(true);
  const [testHeader, testRow, ...testExtra] = testCsv.split("\r\n");
  assert.equal(testHeader, header);
  assert.match(testRow, /^"testnet","Forever 21","Extra 40% Off Sale",/);
  assert.deepEqual(testExtra, []);

  await clickControl(offerAction("Unstage", secondTestOffer), "unstaging the Forever 21 offer");
  await waitFor("filtered Staged becomes empty", () => tab.evaluate<boolean>(
    `document.body.innerText.includes("No links match these filters.") && ${button("Export CSV")}?.disabled`,
  ));
  await click("Clear filters");
  await waitForOffers("Unstage", [firstTestOffer]);
  await click("Inbox");
  await waitForOffers("Stage", [secondTestOffer, "Spring Sale"]);

  await openLink("/networks");
  await waitForHeading("Networks");
  await verifyNetworkList(true);
  assert.equal(await tab.evaluate(`document.body.innerText.includes("15% OFF ON YOUR FIRST PURCHASE")`), false);
  await openLink("/links");
  await click("Staged");
  await waitForOffers("Unstage", [cjOffer]);
  assert.equal(await tab.evaluate(`localStorage.getItem("affitalink.browser.workspace.v1")`), liveSettings);
  assert.equal(await tab.evaluate(`sessionStorage.getItem("affitalink.session.credentials.v1")`), liveCredentials);
  assert.equal(await downloadCsv(), csv);
  await selectOption("Network", "testnet");
  await waitFor("the Test Network scope in Links", () => tab.evaluate<boolean>(
    `location.search === "?network=testnet" && document.querySelector('button[aria-label="Staged"]')?.getAttribute("aria-pressed") === "true"`,
  ));
  await waitForOffers("Unstage", [firstTestOffer]);
  console.log("PASS: provider logos, connection order, Test Network isolation, staging, filtered CSV, and unstaging");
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
