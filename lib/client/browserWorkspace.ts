import type { BrowserConnector, CheckInput, Credentials, SavedOffer, StageInput, SyncRun } from "../collectionTypes.ts";

type BrowserSettings = { connectors: Record<string, BrowserConnector>; lastFetchAt: string | null };
type BrowserOfferInput = Omit<SavedOffer, "staged" | "checked" | "checkedAt"> & Partial<Pick<SavedOffer, "staged" | "checked" | "checkedAt">>;

import { checkError, readOfferRecord, sameBenefitContent, validateCheckInput, validateStageInput } from "../offerRecord.ts";

const CREDENTIALS_KEY = "affitalink.session.credentials.v1";
const COUPON_STORE = "coupons";
const SYNC_STORE = "syncRuns";
const browserWorkspaces = {
  workspace: { settingsKey: "affitalink.browser.workspace.v1", database: "affitalink" },
  test: { settingsKey: "affitalink.browser.test.v1", database: "affitalink-test" },
};
type BrowserWorkspaceScope = keyof typeof browserWorkspaces;

function parseStoredJson<T>(storage: Storage, key: string, fallback: T): T {
  if (!storage) return fallback;
  try {
    const stored = storage.getItem(key);
    return stored ? JSON.parse(stored) || fallback : fallback;
  } catch {
    return fallback;
  }
}

function readSettings(scope: BrowserWorkspaceScope = "workspace"): BrowserSettings {
  if (typeof window === "undefined") return { connectors: {}, lastFetchAt: null };
  return parseStoredJson(window.localStorage, browserWorkspaces[scope].settingsKey, { connectors: {}, lastFetchAt: null });
}

function writeSettings(settings: BrowserSettings, scope: BrowserWorkspaceScope) {
  window.localStorage.setItem(browserWorkspaces[scope].settingsKey, JSON.stringify(settings));
  if (scope === "workspace") window.dispatchEvent(new Event("affitalink:workspace-change"));
}

export function listBrowserConnectors(scope: BrowserWorkspaceScope = "workspace") {
  return Object.values(readSettings(scope).connectors || {});
}

export function getBrowserConnector(network: string, scope: BrowserWorkspaceScope = "workspace") {
  return readSettings(scope).connectors?.[network] || null;
}

export function saveBrowserConnector(network: string, connector: Omit<BrowserConnector, "network"> & { network?: string }, scope: BrowserWorkspaceScope = "workspace") {
  const settings = readSettings(scope);
  settings.connectors = { ...settings.connectors, [network]: { ...connector, network } };
  writeSettings(settings, scope);
  return settings.connectors[network];
}

export function removeBrowserConnector(network: string, scope: BrowserWorkspaceScope = "workspace") {
  const settings = readSettings(scope);
  delete settings.connectors[network];
  writeSettings(settings, scope);
  if (scope === "test") return;
  const credentials = readSessionCredentials();
  delete credentials[network];
  window.sessionStorage.setItem(CREDENTIALS_KEY, JSON.stringify(credentials));
}

function readSessionCredentials(): Record<string, Credentials> {
  if (typeof window === "undefined") return {};
  return parseStoredJson(window.sessionStorage, CREDENTIALS_KEY, {});
}

export function getSessionCredentials(network: string) {
  return readSessionCredentials()[network] || null;
}

export function saveSessionCredentials(network: string, credentials: Credentials) {
  const allCredentials = readSessionCredentials();
  allCredentials[network] = credentials;
  window.sessionStorage.setItem(CREDENTIALS_KEY, JSON.stringify(allCredentials));
}

function openCouponDatabase(scope: BrowserWorkspaceScope) {
  return new Promise<IDBDatabase>((resolve, reject) => {
    if (typeof indexedDB === "undefined") return reject(new Error("Browser storage is unavailable"));
    const request = indexedDB.open(browserWorkspaces[scope].database, 2);
    request.onupgradeneeded = () => {
      const database = request.result;
      if (!database.objectStoreNames.contains(COUPON_STORE)) {
        const store = database.createObjectStore(COUPON_STORE, { keyPath: "id" });
        store.createIndex("network", "network");
      }
      if (!database.objectStoreNames.contains(SYNC_STORE)) {
        const store = database.createObjectStore(SYNC_STORE, { keyPath: "id" });
        store.createIndex("network", "network");
      }
    };
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      request.result.onversionchange = () => request.result.close();
      resolve(request.result);
    };
  });
}

async function runCouponTransaction<T>(
  scope: BrowserWorkspaceScope,
  stores: string | string[],
  mode: IDBTransactionMode,
  operation: (transaction: IDBTransaction, resolve: (value: T) => void, abort: (error: unknown) => void) => void
) {
  const database = await openCouponDatabase(scope);
  return new Promise<T>((resolve, reject) => {
    const transaction = database.transaction(stores, mode);
    let result: T;
    let operationError: unknown;
    const abort = (error: unknown) => { operationError = error; transaction.abort(); };
    transaction.onabort = () => { database.close(); reject(operationError || transaction.error || new Error("Browser storage was not saved")); };
    transaction.oncomplete = () => { database.close(); resolve(result); };
    try {
      operation(transaction, (value) => { result = value; }, abort);
    } catch (error) {
      abort(error);
    }
  });
}

export async function saveBrowserCoupons(coupons: BrowserOfferInput[], syncRuns: SyncRun[] = [], scope: BrowserWorkspaceScope = "workspace") {
  await runCouponTransaction<void>(scope, [COUPON_STORE, SYNC_STORE], "readwrite", (transaction, _resolve, abort) => {
    const store = transaction.objectStore(COUPON_STORE);
    coupons.forEach((coupon) => {
      const request = store.get(coupon.id);
      request.onsuccess = () => {
        try {
          const stored: BrowserOfferInput | undefined = request.result;
          const previous = stored && readOfferRecord(stored);
          const checked = previous && sameBenefitContent(previous, coupon) && previous.checked;
          store.put(readOfferRecord({
            ...coupon,
            staged: previous?.staged ?? false,
            checked: Boolean(checked),
            checkedAt: checked ? previous.checkedAt : null,
          }));
        } catch (error) { abort(error); }
      };
    });
    syncRuns.forEach((run) => transaction.objectStore(SYNC_STORE).put(run));
  });
  const settings = readSettings(scope);
  settings.lastFetchAt = new Date().toISOString();
  writeSettings(settings, scope);
}

export async function listBrowserCoupons(scope: BrowserWorkspaceScope = "workspace") {
  return runCouponTransaction<SavedOffer[]>(scope, COUPON_STORE, "readonly", (transaction, resolve) => {
    const request = transaction.objectStore(COUPON_STORE).getAll();
    request.onsuccess = () => {
      const rows: BrowserOfferInput[] = request.result || [];
      resolve(rows.map(readOfferRecord));
    };
  });
}

function updateBrowserCoupon(id: string, scope: BrowserWorkspaceScope, update: (stored: BrowserOfferInput) => BrowserOfferInput) {
  return runCouponTransaction<SavedOffer>(scope, COUPON_STORE, "readwrite", (transaction, resolve, abort) => {
    const store = transaction.objectStore(COUPON_STORE);
    const request = store.get(id);
    request.onsuccess = () => {
      try {
        const stored: BrowserOfferInput | undefined = request.result;
        if (!stored) throw checkError(404, "This link is no longer available");
        const saved = readOfferRecord(update(stored));
        store.put(saved);
        resolve(saved);
      } catch (error) { abort(error); }
    };
  });
}

export async function setBrowserCouponChecked(input: CheckInput, scope: BrowserWorkspaceScope = "workspace") {
  validateCheckInput(input);
  const { id, checked, expected } = input;
  return updateBrowserCoupon(id, scope, (stored) => {
    if (!sameBenefitContent(stored, expected)) throw checkError(409, "This link changed. Review it and try again.");
    return { ...stored, checked, checkedAt: checked ? new Date().toISOString() : null };
  });
}

export async function setBrowserCouponStaged(input: StageInput, scope: BrowserWorkspaceScope = "workspace") {
  validateStageInput(input);
  return updateBrowserCoupon(input.id, scope, (stored) => ({ ...stored, staged: input.staged }));
}

export async function listBrowserSyncRuns(network?: string) {
  return runCouponTransaction<SyncRun[]>("workspace", SYNC_STORE, "readonly", (transaction, resolve) => {
    const store = transaction.objectStore(SYNC_STORE);
    const request = network ? store.index("network").getAll(network) : store.getAll();
    request.onsuccess = () => {
      const runs: SyncRun[] = request.result || [];
      resolve(runs.sort((a, b) => b.createdAt.localeCompare(a.createdAt)));
    };
  });
}

export function getBrowserWorkspaceSummary() {
  const settings = readSettings();
  return { lastFetchAt: settings.lastFetchAt || null, connectors: Object.values(settings.connectors || {}) };
}
