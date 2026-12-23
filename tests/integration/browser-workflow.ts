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

type DownloadEvent =
  | { method: "Browser.downloadWillBegin"; params: { guid: string; suggestedFilename: string } }
  | { method: "Browser.downloadProgress"; params: { guid: string; state: string } };

async function connectToPage(endpoint: string) {
  const targets = await fetch(`http://127.0.0.1:${endpoint}/json/list`).then((response) => response.json()) as
    { type: string; webSocketDebuggerUrl: string }[];
  const tab = targets.find((target) => target.type === "page");
  assert.ok(tab, "Chromium must expose the test tab");
  const socket = new WebSocket(tab.webSocketDebuggerUrl);
  await waitFor("Chromium DevTools to connect", async () => socket.readyState === WebSocket.OPEN);
  const downloadNames = new Map<string, string>();
  const completedDownloads: string[] = [];
  socket.addEventListener("message", (event) => {
    const download = JSON.parse(String(event.data)) as DownloadEvent;
    if (download.method === "Browser.downloadWillBegin") {
      downloadNames.set(download.params.guid, download.params.suggestedFilename);
    } else if (download.method === "Browser.downloadProgress" && download.params.state === "completed") {
      const name = downloadNames.get(download.params.guid);
      if (name) completedDownloads.push(name);
      downloadNames.delete(download.params.guid);
    }
  });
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

  return { send, evaluate, completedDownloads, close: () => socket.close() };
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
  await tab.send("Browser.setDownloadBehavior", { behavior: "allow", downloadPath: downloads, eventsEnabled: true });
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
      `JSON.stringify(Array.from(${doc}?.querySelectorAll('tbody button[aria-label^="Stage: "], tbody button[aria-label^="Unstage: "]') || []).map(button => button.getAttribute("aria-label")).sort()) === ${JSON.stringify(JSON.stringify(expected.map((title) => `${action}: ${title}`).sort()))}`,
    ));
  }

  function markedOffers(doc = "document") {
    return tab.evaluate<string[]>(`Array.from(${doc}.querySelectorAll("tbody tr"))
      .filter(row => Array.from(row.querySelectorAll(".sr-only")).some(label => label.textContent === "New or updated"))
      .map(row => row.querySelector('button[aria-label^="Stage: "]')?.getAttribute("aria-label"))
      .sort()`);
  }

  const collectionLegend = (doc = "document") =>
    `Array.from(${doc}.querySelectorAll("main p")).find(label => label.textContent.trim() === "New / Updated")`;

  function selectByLabel(label: string, doc = "document") {
    return `Array.from(${doc}?.querySelectorAll("label") || []).find(label => label.firstChild?.textContent.trim() === ${JSON.stringify(label)})?.querySelector("select")`;
  }

  function optionValues(label: string) {
    return tab.evaluate<string[]>(`Array.from(${selectByLabel(label)}?.options || [], option => option.value)`);
  }

  async function selectOption(label: string, value: string, doc = "document") {
    const filter = selectByLabel(label, doc);
    await waitFor(`the ${label} option ${value}`, () => tab.evaluate<boolean>(
      `Array.from(${filter}?.options || []).some(option => option.value === ${JSON.stringify(value)})`,
    ));
    await tab.evaluate(`(() => {
      const filter = ${filter};
      filter.value = ${JSON.stringify(value)};
      filter.dispatchEvent(new Event("change", { bubbles: true }));
    })()`);
  }

  async function downloadCsv(doc = "document") {
    const prefix = "affitalink-links-";
    // Chromium may overwrite an earlier download that used the same filename.
    for (const file of await readdir(downloads)) {
      if (file.startsWith(prefix) && file.endsWith(".csv")) await rm(join(downloads, file));
    }
    const before = tab.completedDownloads.length;
    await click("Export CSV", doc);
    const filename = await waitFor("the completed CSV download", async () => tab.completedDownloads.slice(before)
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

  async function waitForStorageResult(message: string) {
    return waitFor(message, async () => {
      const result = await tab.evaluate<string>(`document.querySelector('pre[role="status"]')?.textContent`);
      if (result?.startsWith("FAIL:")) throw new Error(result);
      return result?.includes(message) ? result : undefined;
    });
  }

  async function waitForDashboard(networks: number, advertisers: number, inbox: number, staged: number) {
    await waitForHeading("Dashboard");
    const summary = `${networks} connected ${networks === 1 ? "network" : "networks"} · ${advertisers} selected ${advertisers === 1 ? "advertiser" : "advertisers"}`.replaceAll(" ", "");
    const counts = inbox + staged ? [`${inbox}Inbox`, `${staged}Staged`] : [];
    await waitFor(`dashboard counts ${networks}, ${advertisers}, ${inbox}, ${staged}`, () => tab.evaluate<boolean>(
      `document.querySelector('main #network-summary')?.textContent.replace(/\\s/g, "") === ${JSON.stringify(summary)} &&
        JSON.stringify(Array.from(document.querySelectorAll('main nav[aria-label="Link counts"] a'), link => link.textContent.trim())) === ${JSON.stringify(JSON.stringify(counts))}`,
    ));
  }

  async function followDashboardAction(label: string, href: string) {
    const selector = `Array.from(document.querySelectorAll(${JSON.stringify(`main a[href="${href}"]`)})).find(link => !link.closest("#network-summary"))`;
    await waitFor(`the ${label} dashboard action`, () => tab.evaluate<boolean>(
      `${selector}?.textContent.trim() === ${JSON.stringify(label)}`,
    ));
    assert.equal(await tab.evaluate(`Array.from(document.querySelectorAll("main a, main button")).filter(control => !control.closest("#network-summary")).length`), 1);
    await tab.evaluate(`${selector}.click()`);
  }

  async function setAdvertiser(name: string, checked: boolean) {
    const input = `Array.from(document.querySelectorAll("label")).find(label => label.textContent.trim() === ${JSON.stringify(name)})?.querySelector('input[type="checkbox"]')`;
    await waitFor(`the ${name} choice`, () => tab.evaluate<boolean>(`Boolean(${input} && !${input}.disabled)`));
    await tab.evaluate(`if (${input}.checked !== ${checked}) ${input}.click()`);
    await waitFor(`${name} selection to save`, () => tab.evaluate<boolean>(
      `${input}?.checked === ${checked} && !${input}.disabled`,
    ));
  }

  async function disconnectNetwork() {
    await tab.send("Page.enable");
    await waitFor("the Disconnect button", () => tab.evaluate<boolean>(`Boolean(${button("Disconnect")} && !${button("Disconnect")}.disabled)`));
    await tab.evaluate(`void setTimeout(() => ${button("Disconnect")}.click(), 0)`);
    await waitFor("the disconnection confirmation", async () => {
      try {
        await tab.send("Page.handleJavaScriptDialog", { accept: true });
        return true;
      } catch { return false; }
    });
    await waitFor("the network to disconnect", () => tab.evaluate<boolean>(`Boolean(${button("Connect")})`));
  }

  async function verifyBrowserStorage() {
    const storageUrl = new URL("/__storage-check", fixtureUrl).href;
    const navigation = await tab.send<{ errorText?: string }>("Page.navigate", { url: storageUrl });
    assert.equal(navigation.errorText, undefined);
    await click("Run storage checks");
    const storageResult = await waitForStorageResult("CSV exports offer fields");
    assert.match(storageResult, /IndexedDB v1 → v4/);
    assert.match(storageResult, /storage failure rolls back links and history together/);
    await tab.evaluate("window.affitalinkBeforeReload = true");
    await tab.send("Page.reload");
    await waitFor("the fresh storage document", () => tab.evaluate<boolean>(
      `window.affitalinkBeforeReload !== true && Boolean(${button("Check after reload")})`,
    ));
    await click("Check after reload");
    await waitForStorageResult("full reload preserves fields, stage, raw data, and failure/exclusion records");
    await click("Clean test data");
    await waitForStorageResult("Test data removed");
    console.log("PASS: IndexedDB upgrade, atomic rollback, reload, and cleanup");
  }

  async function verifyDashboardOnboarding() {
    // Reset the temporary Chromium profile's fixture storage for onboarding checks.
    const origin = new URL(fixtureUrl).origin;
    await tab.send("Storage.clearDataForOrigin", { origin, storageTypes: "local_storage,indexeddb" });
    const emptyWorkspace = await tab.send<{ errorText?: string }>("Page.navigate", { url: `${origin}/` });
    assert.equal(emptyWorkspace.errorText, undefined);
    await waitForDashboard(0, 0, 0, 0);
    await followDashboardAction("Connect network", "/networks");
    await openLink("/networks/testnet");
    await click("Connect");
    await setAdvertiser("24S", true);
    await openLink("/");
    await waitForDashboard(1, 5, 0, 0);
    await clickControl(`document.querySelector('#network-summary a[href="/networks/testnet#advertisers"]')`, "the selected advertisers count");
    await waitFor("the advertiser settings in focus", () => tab.evaluate<boolean>(`document.activeElement?.id === "advertisers" && location.hash === "#advertisers"`));
    await openLink("/");
    await waitForDashboard(1, 5, 0, 0);
    await followDashboardAction("Get links", "/links");
    await waitForHeading("Links");
    await waitFor("the Links collection form", () => tab.evaluate<boolean>(`Boolean(${button("Get links")})`));
    await openLink("/networks");
    await openLink("/networks/testnet");
    for (const name of ["24S", "Agoda", "Forever 21", "Saks Fifth Avenue", "Yoox"]) await setAdvertiser(name, false);
    await openLink("/");
    await waitForDashboard(1, 0, 0, 0);
    await followDashboardAction("Choose advertisers", "/networks/testnet#advertisers");
    await waitForHeading("Test Network");
    console.log("PASS: dashboard empty states each show only the next action");
  }

  async function verifyGuestLogin() {
    const mainNavigation = `document.querySelector('nav[aria-label="Main navigation"]')`;
    await openLink("/login");
    await waitForHeading("Your links on any device.");
    await waitFor("the guest-only sign-in message", () => tab.evaluate<boolean>(
      `document.body.innerText.includes("Sign-in is unavailable. You can continue without an account.")`,
    ));
    assert.equal(await tab.evaluate(`Boolean(${mainNavigation})`), false);
    await clickControl(
      `Array.from(document.querySelectorAll('main a[href="/"]')).find(link => link.textContent.trim() === "Continue without an account")`,
      "the guest entry point",
    );
    await waitForDashboard(1, 0, 0, 0);
    assert.equal(await tab.evaluate(`Boolean(${mainNavigation})`), true);
    await openLink("/links");
    await waitForHeading("Links");
    assert.equal(await tab.evaluate(`Boolean(${mainNavigation})`), true);
    console.log("PASS: login uses the public shell and guest workspace pages show the sidebar");
  }

  await verifyBrowserStorage();

  await tab.send("Page.navigate", { url: new URL("/", fixtureUrl).href });
  await waitForDashboard(0, 0, 0, 0);
  await tab.send("Page.navigate", { url: fixtureUrl });

  await click("Prepare test");
  await waitFor("the isolated Links fixture", () => tab.evaluate<boolean>(
    `Array.from(document.querySelectorAll('p[role="status"]')).some(status => status.textContent === "Links ready")`,
  ));
  await selectOption("Response", "partial");
  await click("Get links", links);
  const cjOffer = "CJ offer 1";
  await waitFor("the partial collection result", () => tab.evaluate<boolean>(
    `${links}?.querySelector('[role="alert"]')?.textContent.includes("Rakuten Advertising: Network unavailable")`,
  ));
  await waitForOffers("Stage", [cjOffer], links);
  assert.deepEqual(await markedOffers(links), [`Stage: ${cjOffer}`]);
  assert.equal(await tab.evaluate(`Boolean(${button("Export CSV", links)})`), false);
  assert.equal(await tab.evaluate(`Boolean(${links}?.querySelector('tbody input[type="checkbox"]'))`), false);
  const headers = await tab.evaluate<string[]>(`Array.from(${links}.querySelectorAll("thead th"), cell => cell.textContent.trim())`);
  assert.deepEqual(headers, ["Link", "Advertiser", "Description", "Code", "Start date", "End date", "Action"]);
  assert.deepEqual(await tab.evaluate(`Array.from(${links}.querySelector("tbody tr").cells).slice(-3, -1).map(cell => cell.textContent.trim())`), ["", ""]);

  const openOffer = `${links}.querySelector('tbody a[aria-label="Open link: CJ offer 1"]')`;
  assert.equal(await tab.evaluate(`${openOffer}?.href`), "https://example.com/");
  assert.equal(await tab.evaluate(`${openOffer}?.target`), "_blank");
  await tab.evaluate(`(() => {
    const clipboard = ${frame}.contentWindow.navigator.clipboard;
    clipboard.writeText = async (url) => { window.copiedOfferUrl = url; };
  })()`);
  await click("Copy link: CJ offer 1", links);
  await waitFor("the copied offer URL and confirmation", () => tab.evaluate<boolean>(
    `window.copiedOfferUrl === "https://example.com/" && ${links}.querySelector('tbody [role="status"]')?.textContent === "Link copied"`,
  ));
  await tab.evaluate(`${frame}.contentWindow.navigator.clipboard.writeText = async () => { throw new Error("Clipboard unavailable"); }`);
  await click("Copy link: CJ offer 1", links);
  await waitFor("copy failure feedback", () => tab.evaluate<boolean>(
    `${links}.querySelector('tbody [role="alert"]')?.textContent === "Could not copy link."`,
  ));
  await tab.evaluate(`delete ${frame}.contentWindow.navigator.clipboard.writeText`);

  await tab.send("Emulation.setDeviceMetricsOverride", { width: 500, height: 900, deviceScaleFactor: 1, mobile: false });
  const pinned = await tab.evaluate<{ overflow: number; scrolled: number; before: number[]; after: number[] }>(`(() => {
    const table = ${links}.querySelector("table");
    const scroll = table.parentElement;
    const action = [table.querySelector("thead th:last-child"), table.querySelector("tbody td:last-child")];
    const edgeOffsets = () => action.map(cell => scroll.getBoundingClientRect().right - cell.getBoundingClientRect().right);
    const before = edgeOffsets();
    const overflow = scroll.scrollWidth - scroll.clientWidth;
    scroll.scrollLeft = overflow;
    return { overflow, scrolled: scroll.scrollLeft, before, after: edgeOffsets() };
  })()`);
  assert.ok(pinned.overflow > 0 && pinned.scrolled === pinned.overflow, "The narrow table must scroll horizontally");
  assert.ok([...pinned.before, ...pinned.after].every((offset) => Math.abs(offset) <= 1), "Action header and cell stay at the right edge");
  await tab.send("Emulation.clearDeviceMetricsOverride");
  console.log("PASS: link controls, clipboard feedback, and pinned Action column on a narrow viewport");

  const failSave = `Array.from(document.querySelectorAll("label")).find(label => label.textContent.trim() === "Fail row save")?.querySelector("input")`;
  await tab.evaluate(`${failSave}.click()`);
  await clickControl(offerAction("Stage", cjOffer, links), "the CJ Stage button");
  await waitFor("the stage error on the offer row", () => tab.evaluate<boolean>(
    `${links}?.querySelector("tbody td:last-child [role=alert]")?.textContent.includes("Could not stage this link.")`,
  ));
  await tab.evaluate(`${failSave}.click()`);
  await clickControl(offerAction("Stage", cjOffer, links), "retrying the stage");
  await waitFor("the Inbox to empty after staging", () => tab.evaluate<boolean>(
    `${links}?.body.innerText.includes("No links in the Inbox.")`,
  ));
  await click("Staged", links);
  await waitForOffers("Unstage", [cjOffer], links);
  assert.deepEqual(await markedOffers(links), []);
  assert.equal(await tab.evaluate(`Boolean(${collectionLegend(links)})`), false);

  await click("Inbox", links);
  await selectOption("Response", "changed");
  await click("Get links", links);
  await waitForOffers("Stage", ["RAKUTEN offer 1"], links);
  assert.deepEqual(await tab.evaluate(`Array.from(${links}.querySelector("tbody tr").cells).slice(-3, -1).map(cell => cell.querySelector("time")?.dateTime ?? cell.textContent.trim())`), ["2026-12-21T12:00:00Z", ""]);
  await click("Staged", links);
  await waitForOffers("Unstage", [cjOffer], links);
  assert.deepEqual(await tab.evaluate(`Array.from(${links}.querySelectorAll("tbody time"), time => time.dateTime)`), ["2026-12-21T12:00:00Z", "2026-12-27T12:00:00Z"]);
  await tab.evaluate(`${frame}.contentWindow.affitalinkBeforeReload = true`);
  await click("Reload links");
  await waitFor("the fresh Links document", () => tab.evaluate<boolean>(
    `${frame}?.contentWindow?.affitalinkBeforeReload !== true && Boolean(${button("Staged", links)})`,
  ));
  await click("Staged", links);
  await waitForOffers("Unstage", [cjOffer], links);
  const csv = await downloadCsv(links);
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
    await waitFor("the connected Rakuten entry", () => tab.evaluate<boolean>(
      `Boolean(document.querySelector('a[href="/networks/rakuten"]')?.textContent.includes("Connected"))`,
    ));
    await waitFor("four loaded provider logos", () => tab.evaluate<boolean>(
      `Array.from(document.querySelectorAll('main a[href^="/networks/"] img')).filter(image => image.naturalWidth > 0).length === 4`,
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
  await openLink("/networks/cj");
  await waitForHeading("CJ Affiliate");
  await clickControl(`document.querySelector('main form summary')`, "the credential help disclosure");
  assert.equal(await tab.evaluate(`document.querySelector('main form details[open] a')?.href`), "https://developers.cj.com/account/personal-access-tokens");
  await openLink("/networks");
  await openLink("/networks/testnet");
  await waitForHeading("Test Network");
  await tab.evaluate(`(() => {
    const nativeFetch = window.fetch.bind(window);
    window.testConnections = [];
    window.fetch = (url, options) => {
      const path = String(url);
      if (path.startsWith("/api/guest/connectors/testnet/")) window.testConnections.push([path, JSON.parse(options.body)]);
      return nativeFetch(url, options);
    };
  })()`);
  await click("Connect");
  await waitFor("the sample commission next to 24S", () => tab.evaluate<boolean>(
    `Array.from(document.querySelectorAll("label")).find(label => label.textContent.trim() === "24S")?.parentElement.textContent.includes("Commission · 8% on first orders")`,
  ));
  assert.deepEqual(await tab.evaluate("window.testConnections"), [["/api/guest/connectors/testnet/test", {}]]);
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
  await openLink("/");
  await waitForDashboard(3, 5, 1, 1);
  await clickControl(`document.querySelector('#network-summary a[href="/networks"]')`, "the connected networks count");
  await waitForHeading("Networks");
  await openLink("/");
  await waitForDashboard(3, 5, 1, 1);
  await clickControl(`document.querySelector('main a[href="/links?view=staged"]')`, "the Staged dashboard count");
  await waitForOffers("Unstage", [cjOffer]);
  await tab.evaluate("window.affitalinkBeforeReload = true");
  await tab.send("Page.reload");
  await waitFor("the Staged view after reload", () => tab.evaluate<boolean>(
    `window.affitalinkBeforeReload !== true && ${button("Staged")}?.getAttribute("aria-pressed") === "true"`,
  ));
  await waitForOffers("Unstage", [cjOffer]);
  await openLink("/");
  await waitForDashboard(3, 5, 1, 1);
  await clickControl(`document.querySelector('main a[href="/links"]')`, "the Inbox dashboard count");
  await waitForOffers("Stage", ["RAKUTEN offer 1"]);
  console.log("PASS: dashboard counts open both Links views and Staged survives a reload");
  await openLink("/networks");
  await openLink("/networks/testnet");
  await setAdvertiser("Agoda", true);
  await setAdvertiser("Yoox", true);
  await openLink("/links?network=testnet");
  await click("Get links");
  const firstTestOffer = "15% OFF ON YOUR FIRST PURCHASE";
  const secondTestOffer = "Extra 40% Off Sale";
  await waitForOffers("Stage", [firstTestOffer, secondTestOffer, "Spring Sale", "15% Off City Stays", "Weekend Hotel Deals", "25% Off Designer Shoes", "Free Shipping on Orders Over $150"]);
  const sampleDates = await tab.evaluate<string[]>(`Array.from(document.querySelector('[aria-label="Stage: Extra 40% Off Sale"]').closest("tr").querySelectorAll("time"), cell => cell.dateTime)`);
  assert.equal(sampleDates.length, 2);
  assert.ok(sampleDates[0] < sampleDates[1]);
  assert.equal(await tab.evaluate(`document.querySelector('[aria-label="Stage: Spring Sale"]').closest("tr").querySelectorAll("time").length`), 0);
  assert.deepEqual(await tab.evaluate(`Array.from(${selectByLabel("Collection period")}.options, option => option.text)`), [
    "Since last fetch", "Today", "Since yesterday", "This week",
  ]);
  assert.equal(await tab.evaluate(`Boolean(document.querySelector('main input[type="date"]'))`), false);
  const firstCollection = [firstTestOffer, secondTestOffer, "Spring Sale", "15% Off City Stays", "Weekend Hotel Deals", "25% Off Designer Shoes", "Free Shipping on Orders Over $150"];
  assert.deepEqual(await markedOffers(), firstCollection.map((offer) => `Stage: ${offer}`).sort());
  const highlights = await tab.evaluate<{ rightOffset: number; dot: string; rows: string[][] }>(`(() => {
    const legend = ${collectionLegend()};
    const contents = document.createRange();
    contents.selectNodeContents(legend);
    return {
      rightOffset: legend.getBoundingClientRect().right - parseFloat(getComputedStyle(legend).paddingRight)
        - contents.getBoundingClientRect().right,
      dot: getComputedStyle(legend.firstElementChild).backgroundColor,
      rows: Array.from(document.querySelectorAll("tbody tr"), row => [
        getComputedStyle(row).backgroundColor, getComputedStyle(row.lastElementChild).backgroundColor,
      ]),
    };
  })()`);
  assert.ok(Math.abs(highlights.rightOffset) <= 1, "The legend aligns to the right");
  assert.notEqual(highlights.dot, "rgba(0, 0, 0, 0)", "The legend dot has a visible background");
  assert.deepEqual(highlights.rows, firstCollection.map(() => [highlights.dot, highlights.dot]), "The legend dot matches each highlighted row and Action cell");
  assert.equal(await tab.evaluate(`Array.from(document.querySelectorAll("tbody td:last-child span")).some(label => label.textContent === "New")`), false);
  assert.equal(await tab.evaluate(`Boolean(${button("Show all saved links")}) || /links? collected\\./.test(document.body.innerText)`), false);
  for (const [label, column] of [["Advertiser", 1], ["Start date", 4], ["End date", 5]] as const) {
    for (const direction of ["ascending", "descending"]) {
      await clickControl(`document.querySelector('[aria-label="Sort by ${label}"]')`, `sorting by ${label}`);
      await waitFor(`${label} ${direction}`, () => tab.evaluate<boolean>(
        `document.querySelector('[aria-label="Sort by ${label}"]').closest("th").getAttribute("aria-sort") === "${direction}"`,
      ));
      const values = await tab.evaluate<string[]>(`Array.from(document.querySelectorAll("tbody tr"), row => {
        const cell = row.cells[${column}];
        return cell.querySelector("time")?.dateTime ?? cell.textContent.trim();
      })`);
      const sorted = values.filter(Boolean).sort((a, b) => direction === "ascending" ? a.localeCompare(b) : b.localeCompare(a));
      assert.deepEqual(values, [...sorted, ...values.filter((value) => !value)], `${label} ${direction}`);
    }
  }
  await selectOption("Advertiser", "Yoox");
  await click("Get links");
  await waitFor("an unchanged collection to finish", () => tab.evaluate<boolean>(
    `Boolean(${button("Get links")} && !${button("Get links")}.disabled)`,
  ));
  await waitForOffers("Stage", ["25% Off Designer Shoes", "Free Shipping on Orders Over $150"]);
  assert.deepEqual(await markedOffers(), []);
  assert.equal(await tab.evaluate(`Boolean(${collectionLegend()})`), false);
  await selectOption("Advertiser", "");
  await waitForOffers("Stage", firstCollection);
  await selectOption("Collection period", "today");
  await waitForOffers("Stage", firstCollection);
  await click("Get links");
  await waitFor("the Today collection to finish", () => tab.evaluate<boolean>(
    `Boolean(${button("Get links")} && !${button("Get links")}.disabled)`,
  ));
  await waitForOffers("Stage", firstCollection);
  assert.deepEqual(await markedOffers(), firstCollection.map((offer) => `Stage: ${offer}`).sort());
  console.log("PASS: common collection periods, row highlights and legend, retained Inbox and filters, and all three sorts");
  await openLink("/networks");
  await openLink("/networks/testnet");
  await setAdvertiser("Agoda", false);
  await setAdvertiser("Yoox", false);
  await openLink("/links?network=testnet");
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

  const testCsv = await downloadCsv();
  const [testHeader, testRow, ...testExtra] = testCsv.split("\r\n");
  assert.equal(testHeader, header);
  assert.match(testRow, /^"testnet","Forever 21","Extra 40% Off Sale",/);
  assert.ok(testRow.includes(sampleDates.map((date) => `"${date}"`).join(",")), "The downloaded CSV should contain both sample dates");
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
  await waitForOffers("Unstage", [cjOffer, firstTestOffer]);
  assert.equal(await tab.evaluate(`localStorage.getItem("affitalink.browser.workspace.v1")`), liveSettings);
  assert.equal(await tab.evaluate(`sessionStorage.getItem("affitalink.session.credentials.v1")`), liveCredentials);
  const allOptions = await optionValues("Network");
  assert.deepEqual(allOptions, ["all", "cj", "rakuten", "testnet"]);
  assert.deepEqual(await optionValues("Advertiser"), ["", "24S", "Sample Shop"]);
  const [mixedHeader, ...mixedRows] = (await downloadCsv()).split("\r\n");
  assert.equal(mixedHeader, header);
  assert.equal(mixedRows.length, 2);
  assert.ok(mixedRows.includes(row));
  const testOfferRow = mixedRows.find((line) => line.startsWith('"testnet","24S",'));
  assert.ok(testOfferRow);

  await selectOption("Advertiser", "24S");
  await waitForOffers("Unstage", [firstTestOffer]);
  assert.equal(await downloadCsv(), [header, testOfferRow].join("\r\n"));
  await selectOption("Advertiser", "");
  await selectOption("Network", "testnet");
  await waitForOffers("Unstage", [firstTestOffer]);
  assert.deepEqual(await optionValues("Network"), allOptions);
  assert.deepEqual(await optionValues("Advertiser"), ["", "24S"]);

  await selectOption("Network", "all");
  await waitForOffers("Unstage", [cjOffer, firstTestOffer]);
  await click("Inbox");
  await waitForOffers("Stage", ["RAKUTEN offer 1", secondTestOffer, "Spring Sale"]);

  await selectOption("Network", "testnet");
  await waitForOffers("Stage", [secondTestOffer, "Spring Sale"]);
  await selectOption("Network", "cj");
  await waitFor("CJ selected directly from Test Network", () => tab.evaluate<boolean>(
    `location.search === "" && ${selectByLabel("Network")}?.value === "cj"`,
  ));
  await click("Staged");
  await waitForOffers("Unstage", [cjOffer]);
  assert.deepEqual(await optionValues("Advertiser"), ["", "Sample Shop"]);

  // CJ and Rakuten share an advertiser ID in this fixture. The selection applies per network.
  await openLink("/networks");
  await tab.evaluate(`(() => {
    const nativeFetch = window.fetch.bind(window);
    window.fixtureCommissionFailure = true;
    window.fetch = (url, options) => {
      if (String(url) !== "/api/connectors/cj/commissions") return nativeFetch(url, options);
      if (window.fixtureCommissionFailure) return Promise.resolve(Response.json({ ok: false, error: { message: "Could not load commissions" } }, { status: 502 }));
      return Promise.resolve(Response.json({ ok: true, commissions: [
        { advertiserId: "9", program: "Publisher terms", rules: ["Online sale: 5% · New customers"] },
        { advertiserId: "99", program: "Other advertiser", rules: ["Unlisted terms"] },
      ] }));
    };
  })()`);
  await openLink("/networks/cj");
  await waitFor("a commission error beside the advertiser list", () => tab.evaluate<boolean>(
    `document.querySelector('[role="alert"]')?.textContent === "Could not load commissions"`,
  ));
  await setAdvertiser("Sample Shop", false);
  await openLink("/networks");
  await tab.evaluate("window.fixtureCommissionFailure = false");
  await openLink("/networks/cj");
  await waitFor("active commission details in the advertiser row", () => tab.evaluate<boolean>(
    `Array.from(document.querySelectorAll("label")).find(label => label.textContent.trim() === "Sample Shop")?.parentElement.textContent.includes("Online sale: 5% · New customers")`,
  ));
  assert.equal(await tab.evaluate(`document.body.innerText.includes("Unlisted terms")`), false);
  await openLink("/links");
  await waitForOffers("Stage", ["RAKUTEN offer 1", secondTestOffer, "Spring Sale"]);
  await click("Staged");
  await waitForOffers("Unstage", [firstTestOffer]);
  assert.equal(await tab.evaluate(`document.body.innerText.includes("Online sale: 5%")`), false);
  assert.deepEqual(await optionValues("Advertiser"), ["", "24S"]);
  assert.equal(await downloadCsv(), [header, testOfferRow].join("\r\n"));
  await openLink("/networks");
  await openLink("/networks/cj");
  await setAdvertiser("Sample Shop", true);
  await openLink("/networks");
  await openLink("/networks/testnet");
  await setAdvertiser("24S", false);
  await setAdvertiser("Forever 21", false);
  await openLink("/");
  await waitForDashboard(3, 3, 2, 1);
  await openLink("/links");
  await waitForOffers("Stage", ["RAKUTEN offer 1", "Spring Sale"]);
  assert.deepEqual(await optionValues("Advertiser"), ["", "Saks Fifth Avenue", "Sample Shop"]);
  await click("Staged");
  await waitForOffers("Unstage", [cjOffer]);
  assert.equal(await downloadCsv(), csv);

  await openLink("/networks");
  await openLink("/networks/testnet");
  await disconnectNetwork();
  await openLink("/");
  await waitForDashboard(2, 2, 1, 1);
  await openLink("/links");
  await waitForOffers("Stage", ["RAKUTEN offer 1"]);
  assert.deepEqual(await optionValues("Network"), ["all", "cj", "rakuten"]);
  assert.deepEqual(await optionValues("Advertiser"), ["", "Sample Shop"]);

  await openLink("/networks");
  await openLink("/networks/testnet");
  await click("Connect");
  await openLink("/links?network=testnet");
  await click("Staged");
  await waitForOffers("Unstage", [firstTestOffer]);
  assert.equal(await downloadCsv(), [header, testOfferRow].join("\r\n"));

  // Keep the regular providers mocked while All networks exercises the real Test Network endpoint.
  await tab.evaluate(`(() => {
    const nativeFetch = window.fetch.bind(window);
    window.fixtureCollections = [];
    window.fetch = (url, options) => {
      const path = String(url);
      if (!path.startsWith("/api/guest/fetch/")) return nativeFetch(url, options);
      window.fixtureCollections.push(path);
      if (path === "/api/guest/fetch/testnet") {
        window.testCollectionBody = JSON.parse(options.body);
        return nativeFetch(url, options);
      }
      const now = new Date().toISOString();
      const syncRun = { id: crypto.randomUUID(), network: path.split("/").at(-1), status: "success", normalizedCount: 0,
        fetchedCount: 0, partialFailures: [], excluded: [], createdAt: now, completedAt: now };
      return Promise.resolve(Response.json({ ok: true, offers: [], syncRun }));
    };
  })()`);
  await click("Inbox");
  await selectOption("Network", "all");
  await click("Get links");
  await waitFor("collection across the available networks", () => tab.evaluate<boolean>(
    `window.fixtureCollections.length === 3 && Boolean(${button("Get links")} && !${button("Get links")}.disabled)`,
  ));
  assert.deepEqual(await tab.evaluate<string[]>("window.fixtureCollections"), [
    "/api/guest/fetch/cj", "/api/guest/fetch/rakuten", "/api/guest/fetch/testnet",
  ]);
  assert.equal(await tab.evaluate(`"auth" in window.testCollectionBody`), false);
  await click("Staged");
  await waitForOffers("Unstage", [cjOffer, firstTestOffer]);
  console.log("PASS: combined dashboard, filtered CSV, and visibility after advertiser deselection, disconnect, and reconnect");

  await tab.evaluate(`(() => {
    const nativeFetch = window.fetch.bind(window);
    window.commissionRequests = [];
    window.commissionErrors = [];
    window.addEventListener("unhandledrejection", event => window.commissionErrors.push(String(event.reason)));
    window.fetch = (url, options) => {
      if (String(url) !== "/api/connectors/testnet/commissions") return nativeFetch(url, options);
      return new Promise(resolve => window.commissionRequests.push({ signal: options?.signal, resolve }));
    };
  })()`);
  await openLink("/networks");
  await openLink("/networks/testnet");
  await waitFor("an in-flight commission request", () => tab.evaluate<boolean>(`window.commissionRequests.length > 0`));
  await openLink("/networks");
  await waitForHeading("Networks");
  assert.equal(await tab.evaluate(`window.commissionRequests.some(({ signal }) => signal?.aborted)`), false);
  await tab.evaluate(`window.commissionRequests.forEach(({ resolve }) => resolve(Response.json({ ok: true, commissions: [] })))`);

  assert.deepEqual(await tab.evaluate<string[]>("window.commissionErrors"), []);
  console.log("PASS: leaving during commission loading without a runtime error");

  await openLink("/links");
  await selectOption("Network", "rakuten");
  await tab.evaluate(`(() => {
    const fetchOriginal = window.fetch.bind(window);
    window.fetch = (url, options) => {
      if (String(url) !== "/api/guest/fetch/rakuten") return fetchOriginal(url, options);
      const now = new Date().toISOString();
      const offers = Array.from({ length: 52 }, (_, index) => {
        const key = "rakuten:9:page-" + String(index).padStart(2, "0");
        return { id: key, logicalKey: key, merchantId: "9", merchantName: "Sample Shop", network: "rakuten",
          sourceOfferId: key.split(":").at(-1), title: "Paged offer " + index, couponCode: "", destinationUrl: "",
          startsAt: new Date(Date.UTC(2026, 0, 52 - index)).toISOString(), endsAt: null, raw: {}, fetchedAt: now };
      });
      offers.push({
        id: "rakuten:9:fixture-0", logicalKey: "rakuten:9:fixture-0", merchantId: "9", merchantName: "Sample Shop",
        network: "rakuten", sourceOfferId: "fixture-0", title: "RAKUTEN offer 1", description: "20% off selected items",
        couponCode: "SAVE20", terms: "New terms", destinationUrl: "https://example.com/", sourceUrl: "https://example.com/",
        startsAt: "2026-12-21T12:00:00Z", endsAt: null, raw: { original: [0, false] }, fetchedAt: now,
      });
      return Promise.resolve(Response.json({ ok: true, offers, syncRun: {
        id: crypto.randomUUID(), network: "rakuten", status: "success", normalizedCount: offers.length,
        fetchedCount: offers.length, partialFailures: [], excluded: [], createdAt: now, completedAt: now,
      } }));
    };
  })()`);
  await clickControl(`document.querySelector('[aria-label="Sort by Start date"]')`, "selecting a sort before collection");
  await click("Get links");
  await waitFor("the first page of the large collection", () => tab.evaluate<boolean>(
    `document.querySelector('nav[aria-label="Link pages"]')?.textContent.includes("Page 1 of 2")`,
  ));
  assert.equal((await markedOffers()).length, 50, "The first page contains only New links after a collection that finds changes");
  assert.equal(await tab.evaluate(`document.querySelector("th[aria-sort]")`), null);
  const firstStart = () => tab.evaluate<string>(`document.querySelector("tbody tr time")?.dateTime`);
  await clickControl(`document.querySelector('[aria-label="Sort by Start date"]')`, "sorting across both pages");
  await waitFor("the earliest start date on page one", async () => await firstStart() === "2026-01-01T00:00:00.000Z");
  await click("Next");
  await waitFor("the next sorted start date on page two", async () => await firstStart() === "2026-02-20T00:00:00.000Z");
  await waitForOffers("Stage", ["Paged offer 1", "Paged offer 0", "RAKUTEN offer 1"]);
  assert.deepEqual(await markedOffers(), ["Stage: Paged offer 0", "Stage: Paged offer 1"]);
  assert.equal(await tab.evaluate(`(() => {
    const swatch = ${collectionLegend()}.firstElementChild;
    const unchanged = document.querySelector('[aria-label="Stage: RAKUTEN offer 1"]').closest("tr");
    return getComputedStyle(unchanged).backgroundColor !== getComputedStyle(swatch).backgroundColor;
  })()`), true);
  console.log("PASS: sorting applies before pagination and older links remain visible without a highlight");

  await verifyDashboardOnboarding();

  await verifyGuestLogin();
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
