import type { CollectionExclusion, CollectionFailure, Credentials, DateRange, DateRangeInput, Offer, SourceOffer, StoredConnector, SyncRun, WorkspaceOptions } from "../collectionTypes.ts";
import { errorDetails } from "../errorDetails.ts";
import { TEST_NETWORK } from "../networks.ts";

type CollectionResult = {
  offers: Offer[];
  failures: CollectionFailure[];
  excluded: CollectionExclusion[];
  fetchedCount: number;
  range: DateRange;
};

import { createHash } from "crypto";
import {
  createId,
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

function parseDateInput(value: unknown, label: string) {
  if (!value) return null;
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    throw new ConnectorError("validation", `${label} must use YYYY-MM-DD`);
  }
  const parsed = new Date(`${value}T00:00:00Z`);
  if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== value) {
    throw new ConnectorError("validation", `${label} is not a valid date`);
  }
  return value;
}

function validateDateRange(from: unknown, to: unknown): DateRange {
  const validFrom = parseDateInput(from, "Start date");
  const validTo = parseDateInput(to, "End date");
  if (validFrom && validTo && validFrom > validTo) {
    throw new ConnectorError("validation", "Start date must be before end date");
  }
  return { from: validFrom, to: validTo };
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

function isOfferInRange(offer: Partial<Pick<Offer, "startsAt" | "endsAt">>, from: string | null, to: string | null) {
  const startsAt = offer.startsAt ? Date.parse(offer.startsAt) : NaN;
  const endsAt = offer.endsAt ? Date.parse(offer.endsAt) : NaN;
  const fromTime = from ? Date.parse(`${from}T00:00:00Z`) : NaN;
  const toTime = to ? Date.parse(`${to}T23:59:59.999Z`) : NaN;
  if (Number.isFinite(fromTime) && Number.isFinite(endsAt) && endsAt < fromTime) return false;
  if (Number.isFinite(toTime) && Number.isFinite(startsAt) && startsAt > toTime) return false;
  return true;
}

function requireSelectedAdvertisers(merchantIds: string[]) {
  if (!Array.isArray(merchantIds) || merchantIds.length === 0) {
    throw new ConnectorError("validation", "Select at least one advertiser");
  }
}

async function fetchNormalizedOffers(network: string, auth: Credentials, merchantIds: string[], options: DateRangeInput & { offerFetcher?: typeof fetchOffers } = {}) {
  requireSelectedAdvertisers(merchantIds);
  const range = validateDateRange(options.from, options.to);
  return collectOffersInRange(network, auth, merchantIds, range, options.offerFetcher);
}

async function collectOffersInRange(network: string, auth: Credentials, merchantIds: string[], range: DateRange, offerFetcher = fetchOffers): Promise<CollectionResult> {
  const batch = await offerFetcher(network, auth, merchantIds);
  const failures = [...batch.failures];
  const excluded = [...batch.excluded];
  const offersByKey = new Map<string, Offer>();
  for (const rawOffer of batch.offers) {
    try {
      const offer = normalizeOffer(network, rawOffer);
      if (isOfferInRange(offer, range.from, range.to)) {
        offersByKey.set(offer.logicalKey, offer);
      } else {
        excluded.push({ reason: "outside_date_range", raw: offer.raw });
      }
    } catch (error) {
      failures.push(offerFailure(error, "conversion", rawOffer.raw));
    }
  }
  return {
    offers: [...offersByKey.values()],
    failures,
    excluded,
    fetchedCount: batch.fetchedCount,
    range,
  };
}

function createSyncRun(network: string, result: CollectionResult, createdAt = new Date().toISOString()): SyncRun {
  return {
    id: createId("sync"), network,
    status: result.failures.length ? (result.offers.length ? "partial_failure" : "failed") : "success",
    fetchedCount: result.fetchedCount, normalizedCount: result.offers.length,
    partialFailures: result.failures, excluded: result.excluded,
    requestedFrom: result.range.from, requestedTo: result.range.to,
    createdAt, completedAt: new Date().toISOString(),
  };
}

async function runManualSync(network: unknown, options: WorkspaceOptions & DateRangeInput & { fetchOffers?: typeof fetchOffers }) {
  const requestedRange = validateDateRange(options.from, options.to);
  if (network === TEST_NETWORK.id) throw new ConnectorError("validation", "Test Network is available in the browser workspace");
  const { workspaceId } = options;
  const connector = await getConnector(network, { workspaceId });
  const connectorNetwork = connector.network;
  if (!connector.auth) throw new ConnectorError("validation", "Connect this network first");
  const merchantIds = connector.merchants.filter((merchant) => merchant.selected).map((merchant) => merchant.id);
  const fetchedAt = new Date().toISOString();
  let result;
  try {
    requireSelectedAdvertisers(merchantIds);
    result = await collectOffersInRange(connectorNetwork, connector.auth, merchantIds, requestedRange, options.fetchOffers);
  } catch (error) {
    const connectorError = error instanceof ConnectorError ? error : new ConnectorError("transport", errorDetails(error).message || "Fetch failed");
    const failedRun = {
      ...createSyncRun(connectorNetwork, {
        offers: [], failures: [offerFailure(connectorError, "collection")],
        excluded: [], fetchedCount: 0, range: requestedRange,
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
    lastSeenAt: fetchedAt, updatedAt: fetchedAt,
  }));
  const connectorUpdate: StoredConnector = {
    ...connector, status: "connected", syncStatus: syncRun.status, lastSyncAt: fetchedAt,
    lastSuccessfulSyncAt: syncRun.status === "success" ? fetchedAt : connector.lastSuccessfulSyncAt,
    lastError: syncRun.status === "success" ? null : result.failures[0],
  };
  // A failed transaction must propagate. Do not replace it with a zero-item run.
  try {
    await saveSyncResult({ connector: connectorUpdate, syncRun, snapshots });
  } catch (error) {
    throw new ConnectorError("storage", errorDetails(error).message || "Could not save sync result");
  }
  return syncRun;
}

async function getOffers({ network, status = "active", workspaceId }: WorkspaceOptions & { network?: string; status?: string }) {
  return (await listSnapshots({ workspaceId, network, status }))
    .sort((left, right) => Date.parse(right.updatedAt ?? "") - Date.parse(left.updatedAt ?? ""));
}

export {
  createSyncRun,
  fetchNormalizedOffers,
  getOffers,
  isOfferInRange,
  normalizeOffer,
  runManualSync,
};
