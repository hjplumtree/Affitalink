import type { BrowserConnector, CheckInput, Credentials, SavedOffer, SyncRun } from "../collectionTypes.ts";

type BrowserSettings = { connectors: Record<string, BrowserConnector>; lastFetchAt: string | null };
type BrowserOfferInput = Omit<SavedOffer, "checked" | "checkedAt"> & Partial<Pick<SavedOffer, "checked" | "checkedAt">>;

import { checkError, readOfferRecord, sameBenefitContent, validateCheckInput } from "../offerRecord.ts";

const SETTINGS_KEY = "affitalink.browser.workspace.v1";
const CREDENTIALS_KEY = "affitalink.session.credentials.v1";
const DATABASE_NAME = "affitalink";
const COUPON_STORE = "coupons";
const SYNC_STORE = "syncRuns";

function parseStoredJson<T>(storage: Storage, key: string, fallback: T): T {
  if (!storage) return fallback;
  try {
    const stored = storage.getItem(key);
    return stored ? JSON.parse(stored) || fallback : fallback;
  } catch {
    return fallback;
  }
}

function readSettings(): BrowserSettings {
  if (typeof window === "undefined") return { connectors: {}, lastFetchAt: null };
  return parseStoredJson(window.localStorage, SETTINGS_KEY, { connectors: {}, lastFetchAt: null });
}

function writeSettings(settings: BrowserSettings) {
  window.localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
  window.dispatchEvent(new Event("affitalink:workspace-change"));
}

export function listBrowserConnectors() {
  return Object.values(readSettings().connectors || {});
}

export function getBrowserConnector(network: string) {
  return readSettings().connectors?.[network] || null;
}

export function saveBrowserConnector(network: string, connector: Omit<BrowserConnector, "network"> & { network?: string }) {
  const settings = readSettings();
  settings.connectors = { ...settings.connectors, [network]: { ...connector, network } };
  writeSettings(settings);
  return settings.connectors[network];
}

export function removeBrowserConnector(network: string) {
  const settings = readSettings();
  delete settings.connectors[network];
  writeSettings(settings);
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

function openCouponDatabase() {
  return new Promise<IDBDatabase>((resolve, reject) => {
    if (typeof indexedDB === "undefined") return reject(new Error("Browser storage is unavailable"));
    const request = indexedDB.open(DATABASE_NAME, 2);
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
  stores: string | string[],
  mode: IDBTransactionMode,
  operation: (transaction: IDBTransaction, resolve: (value: T) => void, abort: (error: unknown) => void) => void
) {
  const database = await openCouponDatabase();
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

export async function saveBrowserCoupons(coupons: BrowserOfferInput[], syncRuns: SyncRun[] = []) {
  await runCouponTransaction<void>([COUPON_STORE, SYNC_STORE], "readwrite", (transaction, _resolve, abort) => {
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
            checked: Boolean(checked),
            checkedAt: checked ? previous.checkedAt : null,
          }));
        } catch (error) { abort(error); }
      };
    });
    syncRuns.forEach((run) => transaction.objectStore(SYNC_STORE).put(run));
  });
  const settings = readSettings();
  settings.lastFetchAt = new Date().toISOString();
  writeSettings(settings);
}

export async function listBrowserCoupons() {
  return runCouponTransaction<SavedOffer[]>(COUPON_STORE, "readonly", (transaction, resolve) => {
    const request = transaction.objectStore(COUPON_STORE).getAll();
    request.onsuccess = () => {
      const rows: BrowserOfferInput[] = request.result || [];
      resolve(rows.map(readOfferRecord));
    };
  });
}

export async function setBrowserCouponChecked(input: CheckInput) {
  validateCheckInput(input);
  const { id, checked, expected } = input;
  return runCouponTransaction<SavedOffer>(COUPON_STORE, "readwrite", (transaction, resolve, abort) => {
    const store = transaction.objectStore(COUPON_STORE);
    const request = store.get(id);
    request.onsuccess = () => {
      try {
        const stored: BrowserOfferInput | undefined = request.result;
        if (!stored) throw checkError(404, "This link is no longer available");
        if (!sameBenefitContent(stored, expected)) {
          throw checkError(409, "This link changed. Review it and try again.");
        }
        const saved = readOfferRecord({
          ...stored, checked, checkedAt: checked ? new Date().toISOString() : null,
        });
        store.put(saved);
        resolve(saved);
      } catch (error) { abort(error); }
    };
  });
}

export async function listBrowserSyncRuns(network?: string) {
  return runCouponTransaction<SyncRun[]>(SYNC_STORE, "readonly", (transaction, resolve) => {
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
