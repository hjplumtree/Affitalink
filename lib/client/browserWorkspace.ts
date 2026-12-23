import type { BrowserConnector, Credentials, SavedOffer, StageInput, SyncRun } from "../collectionTypes.ts";
import { offerChanged } from "../collectionPeriod.ts";

type BrowserSettings = { connectors: Record<string, BrowserConnector> };
type BrowserOfferInput = Omit<SavedOffer, "staged"> & { staged?: boolean };

import { offerError, readOfferRecord, validateStageInput } from "../offerRecord.ts";

const CREDENTIALS_KEY = "affitalink.session.credentials.v1";
const OFFER_STORE = "offers";
const SYNC_STORE = "syncRuns";
const SYNC_HISTORY_INDEX = "network_status_started";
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
  if (typeof window === "undefined") return { connectors: {} };
  return parseStoredJson(window.localStorage, browserWorkspaces[scope].settingsKey, { connectors: {} });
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

function openWorkspaceDatabase(scope: BrowserWorkspaceScope) {
  return new Promise<IDBDatabase>((resolve, reject) => {
    if (typeof indexedDB === "undefined") return reject(new Error("Browser storage is unavailable"));
    const request = indexedDB.open(browserWorkspaces[scope].database, 4);
    request.onupgradeneeded = () => {
      const database = request.result;
      const transaction = request.transaction!;
      if (database.objectStoreNames.contains("coupons")) {
        transaction.objectStore("coupons").name = OFFER_STORE;
      }
      if (!database.objectStoreNames.contains(OFFER_STORE)) {
        const store = database.createObjectStore(OFFER_STORE, { keyPath: "id" });
        store.createIndex("network", "network");
      }
      if (!database.objectStoreNames.contains(SYNC_STORE)) {
        const store = database.createObjectStore(SYNC_STORE, { keyPath: "id" });
        store.createIndex("network", "network");
      }
      const syncs = transaction.objectStore(SYNC_STORE);
      if (!syncs.indexNames.contains(SYNC_HISTORY_INDEX)) {
        syncs.createIndex(SYNC_HISTORY_INDEX, ["network", "status", "createdAt"]);
      }
    };
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      request.result.onversionchange = () => request.result.close();
      resolve(request.result);
    };
  });
}

async function runWorkspaceTransaction<T>(
  scope: BrowserWorkspaceScope,
  stores: string | string[],
  mode: IDBTransactionMode,
  operation: (transaction: IDBTransaction, resolve: (value: T) => void, abort: (error: unknown) => void) => void
) {
  const database = await openWorkspaceDatabase(scope);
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

export async function saveBrowserOffers(offers: BrowserOfferInput[], syncRuns: SyncRun[] = [], scope: BrowserWorkspaceScope = "workspace") {
  const completedAt = new Map(syncRuns.map((run) => [run.network, run.completedAt]));
  const savedAt = new Date().toISOString();
  return runWorkspaceTransaction<SavedOffer[]>(scope, [OFFER_STORE, SYNC_STORE], "readwrite", (transaction, resolve, abort) => {
    const saved: SavedOffer[] = [];
    resolve(saved);
    const store = transaction.objectStore(OFFER_STORE);
    offers.forEach((offer) => {
      const request = store.get(offer.id);
      request.onsuccess = () => {
        try {
          const stored: BrowserOfferInput | undefined = request.result;
          if (stored?.fetchedAt && offer.fetchedAt && stored.fetchedAt > offer.fetchedAt) {
            return;
          }
          const observedAt = completedAt.get(offer.network) ?? offer.fetchedAt ?? savedAt;
          let changedAt = stored?.changedAt;
          if ((!stored || offerChanged(stored, offer)) && (!changedAt || Date.parse(observedAt) > Date.parse(changedAt))) {
            changedAt = observedAt;
          }
          const next = readOfferRecord({
            ...offer,
            createdAt: stored ? stored.createdAt : offer.createdAt ?? observedAt,
            changedAt,
            staged: stored?.staged === true,
          });
          store.put(next);
          saved.push(next);
        } catch (error) { abort(error); }
      };
    });
    syncRuns.forEach((run) => transaction.objectStore(SYNC_STORE).put(run));
  });
}

export function readBrowserCollectionHistory(scope: BrowserWorkspaceScope, network: string) {
  return runWorkspaceTransaction<SyncRun | undefined>(scope, SYNC_STORE, "readonly", (transaction, resolve) => {
    const history = transaction.objectStore(SYNC_STORE).index(SYNC_HISTORY_INDEX);
    const prefix = [network, "success"];
    const range = IDBKeyRange.bound([...prefix, ""], [...prefix, "\uffff"]);
    const request = history.openCursor(range, "prev");
    request.onsuccess = () => resolve(request.result?.value);
  });
}

export function listBrowserOffers(scope: BrowserWorkspaceScope = "workspace") {
  return runWorkspaceTransaction<SavedOffer[]>(scope, OFFER_STORE, "readonly", (transaction, resolve) => {
    const request = transaction.objectStore(OFFER_STORE).getAll();
    request.onsuccess = () => {
      const rows: BrowserOfferInput[] = request.result || [];
      resolve(rows.map(readOfferRecord));
    };
  });
}

export async function setBrowserOfferStaged(input: StageInput, scope: BrowserWorkspaceScope = "workspace") {
  validateStageInput(input);
  return runWorkspaceTransaction<SavedOffer>(scope, OFFER_STORE, "readwrite", (transaction, resolve, abort) => {
    const store = transaction.objectStore(OFFER_STORE);
    const request = store.get(input.id);
    request.onsuccess = () => {
      try {
        const stored: BrowserOfferInput | undefined = request.result;
        if (!stored) throw offerError(404, "This link is no longer available");
        const saved = readOfferRecord({ ...stored, staged: input.staged });
        store.put(saved);
        resolve(saved);
      } catch (error) { abort(error); }
    };
  });
}
