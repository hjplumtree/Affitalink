import type { CollectionExclusion, CollectionFailure, Credentials, Offer, SourceOffer, StoredConnector, SyncRun, WorkspaceOptions } from "../collectionTypes.ts";
import { collectionWindow, matchesCollection, sameAdvertisers, type CollectionWindow, type CollectionWindowInput } from "../collectionPeriod.ts";
import { errorDetails } from "../errorDetails.ts";
import { TEST_NETWORK } from "../networks.ts";

type CollectionResult = {
  offers: Offer[];
  failures: CollectionFailure[];
  excluded: CollectionExclusion[];
  fetchedCount: number;
  window: CollectionWindow;
  advertiserIds?: string[];
};

import { createHash } from "crypto";
import {
  createId,
  latestSuccessfulCollection,
  listSnapshots,
  saveSyncResult,
} from "./supabaseStore.ts";
import { ConnectorError } from "./connectorError.ts";
import { fetchOffers, getConnector } from "./connectors.ts";
import { offerFailure, readText } from "./offerBatch.ts";

function normalizeOptionalDate(value: unknown, network: string, field: string) {
  if (value === undefined || value === null || value === "") return null;
  // CJ and Rakuten define unzoned source timestamps as UTC/GMT. Never use the host timezone.
  const parts = typeof value === "string" && value.match(/^(\d{4}-\d{2}-\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2})(\.\d{1,9})?)?(Z|[+-]\d{2}:?\d{2})?)?$/);
  const invalid = () => new ConnectorError("validation", `${field} has an invalid or unspecified timezone/date`);
  if (!parts) throw invalid();
  const [, day, hour, minute, second, fraction, zone] = parts;
  const midnight = new Date(`${day}T00:00:00.000Z`);
  if (!Number.isFinite(midnight.getTime()) || midnight.toISOString().slice(0, 10) !== day ||
      Number(hour || 0) > 23 || Number(minute || 0) > 59 || Number(second || 0) > 59) throw invalid();
  if (hour && !zone && network !== "cj" && network !== "rakuten") throw invalid();
  const timestamp = Date.parse(`${day}T${hour || "00"}:${minute || "00"}:${second || "00"}${fraction || ""}${zone || "Z"}`);
  if (!Number.isFinite(timestamp)) throw invalid();
  return new Date(timestamp).toISOString();
}

function isCalendarDay(value: unknown): value is string {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().startsWith(value);
}

function validateCollectionWindow({ since, day, through, fullScan }: CollectionWindowInput): CollectionWindow {
  const invalid = () => new ConnectorError("validation", "Invalid collection period");
  if (since == null && day === undefined && through === undefined) return { since: null };
  if (typeof since !== "string") throw invalid();
  const timestamp = new Date(since);
  if (!Number.isFinite(timestamp.getTime()) || timestamp.toISOString() !== since || timestamp.getTime() > Date.now()) throw invalid();
  if (day === undefined && through === undefined) return fullScan === true ? { since, fullScan } : { since };
  if (!isCalendarDay(day) || !isCalendarDay(through) || day > through ||
      Math.abs(Date.parse(day) - timestamp.getTime()) >= 86_400_000 ||
      Date.parse(through) - Date.parse(day) > 6 * 86_400_000) throw invalid();
  return { since, day, through };
}

function createOfferId(connectorId: string, logicalKey: string) {
  return `coupon_${createHash("sha256").update(`${connectorId}:${logicalKey}`).digest("hex")}`;
}

function normalizeOffer(network: string, offer: SourceOffer): Offer {
  const normalized: Omit<Offer, "logicalKey" | "id"> = {
    network,
    sourceOfferId: readText(offer.sourceOfferId, "sourceOfferId"),
    merchantId: readText(offer.merchantId, "merchantId"),
    merchantName: readText(offer.merchantName, "merchantName"),
    title: readText(offer.title, "title"),
    description: readText(offer.description, "description"),
    couponCode: readText(offer.couponCode, "couponCode"),
    destinationUrl: readText(offer.destinationUrl, "destinationUrl"),
    sourceUrl: readText(offer.sourceUrl ?? offer.destinationUrl, "sourceUrl"),
    startsAt: normalizeOptionalDate(offer.startsAt, network, "startsAt"),
    endsAt: normalizeOptionalDate(offer.endsAt, network, "endsAt"),
    terms: readText(offer.terms, "terms"),
    raw: offer.raw && typeof offer.raw === "object" && !Array.isArray(offer.raw)
      ? offer.raw as Record<string, unknown>
      : {},
    status: "active",
  };
  if (!normalized.sourceOfferId.trim() || !normalized.merchantId.trim() || !normalized.merchantName.trim() ||
      (!normalized.title.trim() && !normalized.description.trim() && !normalized.couponCode.trim())) {
    throw new ConnectorError("validation", "Offer is missing required identity or benefit information");
  }
  if (normalized.startsAt && normalized.endsAt && normalized.startsAt > normalized.endsAt) {
    throw new ConnectorError("validation", "Offer ends before it starts");
  }
  const logicalKey = `${network}:${normalized.merchantId}:${normalized.sourceOfferId}`;
  return { ...normalized, logicalKey, id: logicalKey };
}

function requireSelectedAdvertisers(merchantIds: string[]) {
  if (!Array.isArray(merchantIds) || merchantIds.length === 0) {
    throw new ConnectorError("validation", "Select at least one advertiser");
  }
}

async function fetchNormalizedOffers(network: string, auth: Credentials, merchantIds: string[], options: CollectionWindowInput & { offerFetcher?: typeof fetchOffers } = {}) {
  requireSelectedAdvertisers(merchantIds);
  return collectOffers(network, auth, merchantIds, validateCollectionWindow(options), options.offerFetcher);
}

async function collectOffers(network: string, auth: Credentials, merchantIds: string[], window: CollectionWindow, offerFetcher = fetchOffers): Promise<CollectionResult> {
  const batch = await offerFetcher(network, auth, merchantIds, window.fullScan ? undefined : window.since ?? undefined);
  const failures = [...batch.failures];
  const offersByKey = new Map<string, Offer>();
  for (const rawOffer of batch.offers) {
    try {
      const offer = normalizeOffer(network, rawOffer);
      offersByKey.set(offer.logicalKey, offer);
    } catch (error) {
      failures.push(offerFailure(error, "conversion", rawOffer.raw));
    }
  }
  return {
    offers: [...offersByKey.values()],
    failures,
    excluded: batch.excluded,
    fetchedCount: batch.fetchedCount,
    window,
    advertiserIds: network === "cj" ? merchantIds : undefined,
  };
}

function createSyncRun(network: string, result: CollectionResult, createdAt = new Date().toISOString()): SyncRun {
  return {
    id: createId("sync"), network,
    status: result.failures.length ? (result.offers.length ? "partial_failure" : "failed") : "success",
    fetchedCount: result.fetchedCount, normalizedCount: result.offers.length,
    partialFailures: result.failures, excluded: result.excluded,
    requestedFrom: result.window.day ?? result.window.since?.slice(0, 10) ?? null,
    ...(result.advertiserIds ? { advertiserIds: result.advertiserIds } : {}),
    createdAt, completedAt: new Date().toISOString(),
  };
}

async function runManualSync(network: unknown, options: WorkspaceOptions & CollectionWindowInput & { fetchOffers?: typeof fetchOffers }) {
  let window = validateCollectionWindow(options);
  if (network === TEST_NETWORK.id) throw new ConnectorError("validation", "Test Network is available in the browser workspace");
  const { workspaceId } = options;
  const connector = await getConnector(network, { workspaceId });
  const connectorNetwork = connector.network;
  if (!connector.auth) throw new ConnectorError("validation", "Connect this network first");
  const merchantIds = connector.merchants.filter((merchant) => merchant.selected).map((merchant) => merchant.id);
  if (options.since !== undefined && !window.day) {
    const history = await latestSuccessfulCollection(workspaceId, connector.id);
    window = collectionWindow("latest", history.lastSuccessfulSyncAt);
    if (connectorNetwork === "cj" && window.since && !sameAdvertisers(merchantIds, history.lastSuccessfulAdvertiserIds)) {
      window.fullScan = true;
    }
  }
  const fetchedAt = new Date().toISOString();
  let result;
  try {
    requireSelectedAdvertisers(merchantIds);
    result = await collectOffers(connectorNetwork, connector.auth, merchantIds, window, options.fetchOffers);
  } catch (error) {
    const connectorError = error instanceof ConnectorError ? error : new ConnectorError("transport", errorDetails(error).message || "Fetch failed");
    const failedRun = {
      ...createSyncRun(connectorNetwork, {
        offers: [], failures: [offerFailure(connectorError, "collection")],
        excluded: [], fetchedCount: 0, window,
      }, fetchedAt),
      workspaceId, connectorId: connector.id,
    };
    const connectorUpdate: StoredConnector = {
      ...connector, syncStatus: "failed", lastSyncAt: fetchedAt,
      lastError: { type: connectorError.type, message: connectorError.message },
    };
    try {
      await saveSyncResult({ connector: connectorUpdate, syncRun: failedRun, snapshots: [] });
    } catch (persistenceError) {
      connectorError.extra = {
        ...connectorError.extra,
        persistenceError: errorDetails(persistenceError).message,
      };
    }
    throw connectorError;
  }

  const syncRun = { ...createSyncRun(connectorNetwork, result, fetchedAt), workspaceId, connectorId: connector.id };
  const snapshots = result.offers.map((offer) => ({
    ...offer,
    id: createOfferId(connector.id, offer.logicalKey), workspaceId, connectorId: connector.id,
    lastSeenAt: fetchedAt, updatedAt: syncRun.completedAt,
  }));
  const connectorUpdate: StoredConnector = {
    ...connector, status: "connected", syncStatus: syncRun.status, lastSyncAt: fetchedAt,
    lastSuccessfulSyncAt: syncRun.status === "success" ? syncRun.completedAt : connector.lastSuccessfulSyncAt,
    lastError: syncRun.status === "success" ? null : result.failures[0],
  };
  // A failed transaction must propagate. Do not replace it with a zero-item run.
  let observations;
  try {
    observations = await saveSyncResult({ connector: connectorUpdate, syncRun, snapshots });
  } catch (error) {
    throw new ConnectorError("storage", errorDetails(error).message || "Could not save sync result");
  }
  const offersByKey = new Map(result.offers.map((offer) => [offer.logicalKey, offer]));
  const matchingIds = observations.flatMap(({ id, logical_key, observed_changed_at }) => {
    const offer = offersByKey.get(logical_key);
    return offer && matchesCollection({ ...offer, changedAt: observed_changed_at }, window, syncRun.completedAt) ? [id] : [];
  });
  return { ...syncRun, matchingIds };
}

async function getOffers({ network, status = "active", workspaceId }: WorkspaceOptions & { network?: string; status?: string }) {
  return (await listSnapshots({ workspaceId, network, status }))
    .sort((left, right) => Date.parse(right.updatedAt ?? "") - Date.parse(left.updatedAt ?? ""));
}

export {
  createSyncRun,
  fetchNormalizedOffers,
  getOffers,
  normalizeOffer,
  runManualSync,
};
