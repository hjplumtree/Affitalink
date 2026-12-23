import type { Advertiser, Connector, Credentials, Merchant, StoredConnector, WorkspaceOptions } from "../collectionTypes.ts";
import { getNetwork, mergeAdvertiserSelections, NETWORKS, TEST_NETWORK } from "../networks.ts";

import { decryptObject, encryptObject } from "./crypto.ts";
import { ConnectorError } from "./connectorError.ts";
import { mapOfferBatch, type OfferBatch } from "./offerBatch.ts";
import { getTestOffers, TEST_ADVERTISERS } from "./testNetwork.ts";
import { fetchCjAdvertisers, fetchCjOffers } from "./networkAdapters/cj.ts";
import { fetchEbayAdvertisers, fetchEbayOffers } from "./networkAdapters/ebay.ts";
import { fetchImpactAdvertisers, fetchImpactOffers } from "./networkAdapters/impact.ts";
import { fetchRakutenAdvertisers, fetchRakutenOffers } from "./networkAdapters/rakuten.ts";
import {
  createId,
  findConnectorByNetwork,
  listConnectors as listStoredConnectors,
  replaceAdvertiserSelections,
  upsertConnector,
} from "./supabaseStore.ts";

type ConnectorNetwork = keyof typeof NETWORKS | typeof TEST_NETWORK.id;

type NetworkAdapter = {
  fetchAdvertisers: (auth: Credentials) => Promise<Advertiser[]>;
  fetchOffers: (auth: Credentials, merchantIds: string[], changedSince?: string) => Promise<OfferBatch>;
};

const adapters: Record<keyof typeof NETWORKS, NetworkAdapter> = {
  cj: { fetchAdvertisers: fetchCjAdvertisers, fetchOffers: fetchCjOffers },
  ebay: { fetchAdvertisers: fetchEbayAdvertisers, fetchOffers: fetchEbayOffers },
  impact: { fetchAdvertisers: fetchImpactAdvertisers, fetchOffers: fetchImpactOffers },
  rakuten: { fetchAdvertisers: fetchRakutenAdvertisers, fetchOffers: fetchRakutenOffers },
};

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

async function fetchAdvertisers(network: unknown, auth: Credentials): Promise<Advertiser[]> {
  requireFields(network, auth);
  if (network === TEST_NETWORK.id) return TEST_ADVERTISERS;
  return adapters[network].fetchAdvertisers(auth);
}

async function fetchOffers(network: unknown, auth: Credentials, merchantIds: string[], changedSince?: string) {
  requireFields(network, auth);
  if (network === TEST_NETWORK.id) return mapOfferBatch(getTestOffers(merchantIds), (offer) => offer);
  return adapters[network].fetchOffers(auth, merchantIds, changedSince);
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
  return connectors.map((connector) => ({
    ...connectorSummary(connector),
    lastSuccessfulSyncAt: connector.lastSuccessfulSyncAt ?? null,
  }));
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
  connectAndFetchMerchants,
  connectorSummary,
  fetchAdvertisers,
  fetchOffers,
  getConnector,
  listConnectors,
  resetConnector,
  saveMerchants,
};
