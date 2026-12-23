import type { Advertiser, CollectionFailure, Connector, Credentials, Merchant, StoredConnector, WorkspaceOptions } from "../collectionTypes.ts";
import { errorDetails } from "../errorDetails.ts";
import { getNetwork, mergeAdvertiserSelections, NETWORKS, TEST_NETWORK } from "../networks.ts";

type CjAdvertisersXml = { "cj-api": { advertisers: { advertiser?: { "advertiser-id": string[]; "advertiser-name": string[] }[] }[] } };
type CjOffersXml = { "cj-api"?: { links?: { $?: Record<string, string>; link?: unknown[] }[] } };
type RakutenAdvertisersXml = { "ns1:getMerchByAppStatusResponse": { "ns1:return"?: { "ns1:mid": string[]; "ns1:name": string[] }[] } };
type ImpactCampaign = { Id?: string | number; CampaignId?: string | number; Name?: string; CampaignName?: string };

import { parseStringPromise } from "xml2js";
import { createHash } from "crypto";
import { decryptObject, encryptObject } from "./crypto.ts";
import { ConnectorError } from "./connectorError.ts";
import { mapOfferBatch, offerFailure, readText, firstText } from "./offerBatch.ts";
import { getTestOffers, TEST_ADVERTISERS } from "./testNetwork.ts";
import {
  fetchEbayAdvertisers,
  fetchEbayOffers,
} from "./networkAdapters/ebay.ts";
import {
  createId,
  findConnectorByNetwork,
  listConnectors as listStoredConnectors,
  replaceAdvertiserSelections,
  upsertConnector,
} from "./dataStore.ts";

type ConnectorNetwork = keyof typeof NETWORKS | typeof TEST_NETWORK.id;

function requireSupportedNetwork(network: unknown): asserts network is ConnectorNetwork {
  if (typeof network !== "string" || (network !== TEST_NETWORK.id && !getNetwork(network))) {
    throw new ConnectorError("validation", `Unsupported connector: ${network}`);
  }
}

function buildEmptyConnector(network: ConnectorNetwork, workspaceId: string): Connector {
  return {
    id: createId(`connector_${network}`),
    workspaceId,
    network,
    auth: null,
    merchants: [],
    status: "not_connected",
    syncStatus: "idle",
    lastTestedAt: null,
    lastSyncAt: null,
    lastSuccessfulSyncAt: null,
    lastError: null,
  };
}

export function requireFields(network: unknown, auth: Credentials): asserts network is ConnectorNetwork {
  requireSupportedNetwork(network);
  for (const { key } of getNetwork(network)?.fields ?? []) {
    if (!auth?.[key]) {
      throw new ConnectorError("validation", `Missing ${key}`);
    }
  }

  if (network === "ebay") {
    if (!/^EBAY_[A-Z0-9_]+$/i.test(auth.marketplace_id)) {
      throw new ConnectorError("validation", "Marketplace ID must look like EBAY_US");
    }
    if (!/^[A-Z]{2}$/i.test(auth.delivery_country)) {
      throw new ConnectorError("validation", "Delivery country must use a two-letter country code");
    }
  }
}

async function getConnector(network: unknown, { workspaceId }: WorkspaceOptions): Promise<Connector> {
  requireSupportedNetwork(network);
  const connector = await findConnectorByNetwork(workspaceId, network);

  if (!connector) return buildEmptyConnector(network, workspaceId);

  return {
    ...connector,
    auth: connector.authEncrypted ? decryptObject(connector.authEncrypted) : null,
  };
}

async function persistConnector(network: unknown, updater: (current: Connector) => Connector, { workspaceId }: WorkspaceOptions) {
  const current = await getConnector(network, { workspaceId });
  const updated = updater(current);
  const authChanged = updated.auth !== current.auth;
  const persisted = await upsertConnector({
    ...updated,
    authEncrypted: authChanged
      ? (updated.auth ? encryptObject(updated.auth) : null)
      : current.authEncrypted,
  });
  if (!persisted) throw new Error("Could not save connector");
  return {
    ...persisted,
    auth: persisted?.authEncrypted ? decryptObject(persisted.authEncrypted) : null,
  };
}

async function requestXml(url: string, headers: HeadersInit = {}) {
  let response;
  try {
    response = await fetch(url, { headers });
  } catch (error) {
    throw new ConnectorError("transport", "Could not reach connector", {
      cause: errorDetails(error).message,
    });
  }

  if (!response.ok) {
    const type = response.status === 401 || response.status === 403 ? "auth" : "transport";
    throw new ConnectorError(type, `Connector rejected request (${response.status})`, {
      status: response.status,
    });
  }

  return response.text();
}

export async function requestJson<T>(url: string, headers: Record<string, string> = {}, request: Omit<RequestInit, "headers"> = {}): Promise<T> {
  let response;
  try {
    response = await fetch(url, { ...request, headers: { Accept: "application/json", ...headers } });
  } catch (error) {
    throw new ConnectorError("transport", "Could not reach connector", { cause: errorDetails(error).message });
  }
  if (!response.ok) {
    throw new ConnectorError("auth", `Connector rejected request (${response.status})`, { status: response.status });
  }
  try {
    return await response.json();
  } catch (error) {
    throw new ConnectorError("parser", "Could not parse connector response", { cause: errorDetails(error).message });
  }
}

function impactAuthorization(auth: Credentials) {
  return `Basic ${Buffer.from(`${auth.account_sid}:${auth.auth_token}`).toString("base64")}`;
}

export async function fetchRakutenToken(auth: Credentials, signal?: AbortSignal) {
  const tokenKey = Buffer.from(`${auth.client_id}:${auth.client_secret}`).toString("base64");
  let response;
  try {
    response = await fetch("https://api.linksynergy.com/token", {
      method: "POST",
      headers: {
        Authorization: `Basic ${tokenKey}`,
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: `scope=${auth.sid}`,
      signal,
    });
  } catch (error) {
    throw new ConnectorError("transport", "Could not reach Rakuten token service", {
      cause: errorDetails(error).message,
    });
  }

  if (!response.ok) {
    throw new ConnectorError("auth", `Rakuten token request failed (${response.status})`, {
      status: response.status,
    });
  }

  const data: { access_token?: string } = await response.json();
  if (!data.access_token) {
    throw new ConnectorError("parser", "Rakuten token response missing access token");
  }
  return data.access_token;
}

async function fetchAdvertisers(network: unknown, auth: Credentials): Promise<Advertiser[]> {
  requireFields(network, auth);

  if (network === TEST_NETWORK.id) return TEST_ADVERTISERS;

  if (network === "cj") {
    const xml = await requestXml(
      `https://advertiser-lookup.api.cj.com/v2/advertiser-lookup?requestor-cid=${auth.requestor_id}&advertiser-ids=joined&records-per-page=100`,
      { Authorization: `Bearer ${auth.token}` }
    );
    try {
      const parsed = await parseStringPromise(xml) as CjAdvertisersXml;
      return (parsed["cj-api"].advertisers[0].advertiser || []).map((advertiser) => ({
        id: advertiser["advertiser-id"][0],
        name: advertiser["advertiser-name"][0],
      }));
    } catch (error) {
      throw new ConnectorError("parser", "Could not parse CJ advertiser response", {
        cause: errorDetails(error).message,
      });
    }
  }

  if (network === "rakuten") {
    const token = await fetchRakutenToken(auth);
    const xml = await requestXml(
      "https://api.linksynergy.com/linklocator/1.0/getMerchByAppStatus/approved",
      { Authorization: `Bearer ${token}` }
    );
    try {
      const parsed = await parseStringPromise(xml) as RakutenAdvertisersXml;
      return (parsed["ns1:getMerchByAppStatusResponse"]["ns1:return"] || []).map(
        (advertiser) => ({
          id: advertiser["ns1:mid"][0],
          name: advertiser["ns1:name"][0],
        })
      );
    } catch (error) {
      throw new ConnectorError("parser", "Could not parse Rakuten advertiser response", {
        cause: errorDetails(error).message,
      });
    }
  }

  if (network === "impact") {
    const response = await requestJson<{ Campaigns?: ImpactCampaign[]; Records?: ImpactCampaign[] }>(
      `https://api.impact.com/Mediapartners/${encodeURIComponent(auth.account_sid)}/Campaigns.json?RelationshipStage=JOINED&PageSize=1000`,
      { Authorization: impactAuthorization(auth) }
    );
    return (response.Campaigns || response.Records || []).map((campaign) => ({
      id: String(campaign.Id || campaign.CampaignId || ""),
      name: campaign.Name || campaign.CampaignName || "Unnamed advertiser",
    })).filter((advertiser) => advertiser.id);
  }

  if (network === "ebay") {
    return fetchEbayAdvertisers(auth);
  }

  throw new ConnectorError("validation", "Unsupported connector");
}

function readXmlText(offer: Record<string, unknown>, field: string) {
  const values = offer[field];
  if (values === undefined) return "";
  if (!Array.isArray(values) || values.length !== 1) {
    throw new ConnectorError("validation", `${field} must have one XML value`);
  }
  const value = values[0];
  if (value && typeof value === "object" && Object.keys(value).some((key) => key !== "_" && key !== "$")) {
    throw new ConnectorError("validation", `${field} contains nested XML instead of text`);
  }
  return readText(value && typeof value === "object" ? (value as Record<string, unknown>)._ : value, field);
}

function normalizeCjOffer(offer: Record<string, unknown>) {
  const couponCode = readXmlText(offer, "coupon-code");
  const promotionType = readXmlText(offer, "promotion-type").toLowerCase();
  if (!couponCode.trim() && !["coupon", "sale/discount"].includes(promotionType)) return null;
  const clickUrl = readXmlText(offer, "clickUrl");
  const destination = readXmlText(offer, "destination");
  return {
    sourceOfferId: readXmlText(offer, "link-id"),
    merchantId: readXmlText(offer, "advertiser-id"),
    merchantName: readXmlText(offer, "advertiser-name"),
    title: readXmlText(offer, "link-name"),
    description: readXmlText(offer, "description"),
    couponCode,
    destinationUrl: clickUrl || destination,
    sourceUrl: destination || clickUrl,
    startsAt: readXmlText(offer, "promotion-start-date"),
    endsAt: readXmlText(offer, "promotion-end-date"),
  };
}

async function fetchCjOffers(auth: Credentials, merchantIds: string[]) {
  const items: unknown[] = [];
  const failures: CollectionFailure[] = [];
  const maximumPages = 100;
  for (let page = 1; page <= maximumPages; page += 1) {
    let xml;
    try {
      xml = await requestXml(
        `https://link-search.api.cj.com/v2/link-search?website-id=${auth.website_id}&advertiser-ids=${merchantIds.join(",")}&records-per-page=100&page-number=${page}`,
        { Authorization: `Bearer ${auth.token}` }
      );
      const parsed = (await parseStringPromise(xml) as CjOffersXml)["cj-api"]?.links?.[0];
      const links = parsed?.link || [];
      const meta = parsed?.$;
      if (!meta || !/^\d+$/.test(meta["total-matched"]) ||
          !Number.isSafeInteger(Number(meta["total-matched"])) ||
          Number(meta["page-number"]) !== page || Number(meta["records-returned"]) !== links.length) {
        throw new ConnectorError("parser", "CJ returned invalid pagination data");
      }
      items.push(...links);
      if (items.length >= Number(meta["total-matched"])) break;
      if (!links.length || page === maximumPages) {
        failures.push(offerFailure(new ConnectorError("pagination", "CJ collection stopped before all records were received"), "collection", null, page));
        break;
      }
    } catch (error) {
      if (xml === undefined && !items.length) throw error;
      const failure = xml === undefined ? error : new ConnectorError("parser", "Could not parse CJ offers response");
      failures.push(offerFailure(failure, "collection", xml ?? null, page));
      break;
    }
  }
  return mapOfferBatch(items, normalizeCjOffer, failures);
}

function normalizeRakutenOffer(offer: Record<string, unknown>) {
  const merchantId = readXmlText(offer, "advertiserid");
  const clickUrl = readXmlText(offer, "clickurl");
  const sourceUrl = readXmlText(offer, "offerurl") || clickUrl;
  const startsAt = readXmlText(offer, "offerstartdate");
  const couponCode = readXmlText(offer, "couponcode");
  return {
    sourceOfferId: createHash("sha256").update([
      merchantId, sourceUrl, startsAt, couponCode,
    ].join("|")).digest("hex").slice(0, 24),
    merchantId,
    merchantName: readXmlText(offer, "advertisername"),
    title: "",
    description: readXmlText(offer, "offerdescription"),
    couponCode,
    destinationUrl: clickUrl,
    sourceUrl,
    startsAt,
    endsAt: readXmlText(offer, "offerenddate"),
    terms: readXmlText(offer, "restrictions"),
  };
}

async function fetchRakutenOffers(auth: Credentials, merchantIds: string[]) {
  const token = await fetchRakutenToken(auth);
  const items: unknown[] = [];
  const failures: CollectionFailure[] = [];
  for (let page = 1; page <= 20; page += 1) {
    let xml;
    try {
      xml = await requestXml(
        `https://api.linksynergy.com/coupon/1.0?mid=${merchantIds.join("|")}&resultsperpage=500&pagenumber=${page}`,
        { Authorization: `Bearer ${token}` }
      );
      const parsed = await parseStringPromise(xml) as { couponfeed?: { link?: unknown[] } };
      if (!parsed.couponfeed) throw new ConnectorError("parser", "Missing Rakuten coupon feed");
      const links = parsed.couponfeed.link || [];
      items.push(...links);
      if (links.length < 500) break;
      if (page === 20) {
        failures.push(offerFailure(new ConnectorError("pagination", "Rakuten collection reached the page limit before completion was confirmed"), "collection", null, page));
      }
    } catch (error) {
      if (xml === undefined && !items.length) throw error;
      const failure = xml === undefined ? error : new ConnectorError("parser", "Could not parse Rakuten offers response");
      failures.push(offerFailure(failure, "collection", xml ?? null, page));
      break;
    }
  }
  return mapOfferBatch(items, normalizeRakutenOffer, failures);
}

async function fetchOffers(network: unknown, auth: Credentials, merchantIds: string[]) {
  requireFields(network, auth);

  if (network === TEST_NETWORK.id) return mapOfferBatch(getTestOffers(merchantIds), (offer) => offer);

  if (network === "cj") {
    return fetchCjOffers(auth, merchantIds);
  }

  if (network === "rakuten") {
    return fetchRakutenOffers(auth, merchantIds);
  }

  if (network === "impact") {
    const query = new URLSearchParams({ PageSize: "1000" });
    if (merchantIds.length) query.set("CampaignId", merchantIds.join(","));
    const response = await requestJson<{ Promotions?: unknown[]; Records?: unknown[] }>(
      `https://api.impact.com/Mediapartners/${encodeURIComponent(auth.account_sid)}/Promotions.json?${query}`,
      { Authorization: impactAuthorization(auth) }
    );
    const promotions = response.Promotions || response.Records || [];
    return mapOfferBatch(promotions, (promotion) => ({
      sourceOfferId: firstText(promotion, "Id", "PromotionId") || createHash("sha256").update(JSON.stringify(promotion)).digest("hex").slice(0, 24),
      merchantId: firstText(promotion, "CampaignId", "AdvertiserId"),
      merchantName: firstText(promotion, "CampaignName", "AdvertiserName"),
      title: firstText(promotion, "Name", "PromotionTitle", "Title"),
      description: firstText(promotion, "Description", "PromotionDescription"),
      couponCode: firstText(promotion, "PromoCode", "CouponCode"),
      destinationUrl: firstText(promotion, "TrackingLink", "LandingPageUrl", "Url"),
      sourceUrl: firstText(promotion, "LandingPageUrl", "Url", "TrackingLink"),
      startsAt: promotion.StartDate ?? "",
      endsAt: promotion.EndDate ?? "",
      terms: firstText(promotion, "Terms", "Restrictions"),
    }));
  }

  if (network === "ebay") {
    return fetchEbayOffers(auth);
  }

  throw new ConnectorError("validation", "Unsupported connector");
}

async function connectAndFetchMerchants(network: unknown, auth: Credentials, options: WorkspaceOptions) {
  if (network === TEST_NETWORK.id) throw new ConnectorError("validation", "Test Network is available in the browser workspace");
  const advertisers = await fetchAdvertisers(network, auth);
  const merchants = [...advertisers].sort((left, right) => left.name.localeCompare(right.name));
  return persistConnector(network, (current) => ({
    ...current,
    auth,
    merchants: mergeAdvertiserSelections(current.merchants || [], merchants),
    status: "connected",
    syncStatus: current.syncStatus || "idle",
    lastTestedAt: new Date().toISOString(),
    lastError: null,
  }), options);
}

async function saveMerchants(network: unknown, merchants: Merchant[], options: WorkspaceOptions) {
  const connector = await getConnector(network, options);
  return replaceAdvertiserSelections({
    ...connector,
    merchants: (merchants || []).map((merchant) => ({
      id: merchant.id,
      name: merchant.name,
      selected: Boolean(merchant.selected),
    })),
  });
}

async function resetConnector(network: unknown, options: WorkspaceOptions) {
  return persistConnector(network, (current) => ({
    ...current,
    auth: null,
    merchants: [],
    status: "not_connected",
    syncStatus: "idle",
    lastError: null,
  }), options);
}

async function listConnectors({ workspaceId }: WorkspaceOptions) {
  const connectors = await listStoredConnectors(workspaceId);
  return connectors.map(connectorSummary);
}

function connectorSummary(connector: StoredConnector) {
  return {
    id: connector.id,
    network: connector.network,
    merchants: connector.merchants || [],
    status: connector.status || "not_connected",
    lastTestedAt: connector.lastTestedAt || null,
  };
}

export {
  ConnectorError,
  connectAndFetchMerchants,
  connectorSummary,
  fetchAdvertisers,
  fetchOffers,
  getConnector,
  listConnectors,
  resetConnector,
  saveMerchants,
};
