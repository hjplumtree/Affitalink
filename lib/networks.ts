import type { Advertiser, Merchant } from "./collectionTypes.ts";

type NetworkField = { key: string; label: string; secret?: boolean; defaultValue?: string };
export type Network = { id: string; name: string; logo?: string; fields: NetworkField[] };

const TEST_NETWORK = { id: "testnet", name: "Test Network", fields: [] } as const satisfies Network;

const NETWORKS = {
  cj: { id: "cj", name: "CJ Affiliate", logo: "/cj.jpg", fields: [
    { key: "token", label: "Personal access token", secret: true },
    { key: "requestor_id", label: "Company ID" },
    { key: "website_id", label: "Website ID" },
  ] },
  rakuten: { id: "rakuten", name: "Rakuten Advertising", logo: "/rakuten.png", fields: [
    { key: "client_id", label: "Client ID" },
    { key: "client_secret", label: "Client secret", secret: true },
    { key: "sid", label: "Site ID" },
  ] },
  impact: { id: "impact", name: "impact.com", logo: "/impact_logo.png", fields: [
    { key: "account_sid", label: "Account SID" },
    { key: "auth_token", label: "Auth token", secret: true },
  ] },
  ebay: {
    id: "ebay",
    name: "eBay Deals",
    logo: "/ebay_logo.png",
    fields: [
      { key: "client_id", label: "Client ID" },
      { key: "client_secret", label: "Client secret", secret: true },
      { key: "marketplace_id", label: "Marketplace ID", defaultValue: "EBAY_US" },
      { key: "delivery_country", label: "Delivery country code", defaultValue: "US" },
    ],
  },
} satisfies Record<string, Network>;

function getNetwork(networkId: string): Network | null {
  return Object.hasOwn(NETWORKS, networkId) ? NETWORKS[networkId as keyof typeof NETWORKS] : null;
}

function networkName(networkId: string) {
  return networkId === TEST_NETWORK.id ? TEST_NETWORK.name : getNetwork(networkId)?.name || networkId;
}

function supportsAdvertiserCommissions(network: unknown): network is "cj" | "rakuten" {
  return network === "cj" || network === "rakuten";
}

function createEmptyCredentials(networkId: string) {
  const network = getNetwork(networkId);
  return network
    ? Object.fromEntries(network.fields.map((field) => [field.key, field.defaultValue || ""]))
    : {};
}

function mergeAdvertiserSelections(previous: Merchant[], available: (Advertiser & { selected?: boolean })[]): Merchant[] {
  const selection = new Map(previous.map(({ id, selected }) => [id, selected]));
  return available.map((advertiser) => ({
    ...advertiser,
    selected: selection.get(advertiser.id) ?? advertiser.selected ?? true,
  }));
}

export { NETWORKS, TEST_NETWORK, createEmptyCredentials, getNetwork, mergeAdvertiserSelections, networkName, supportsAdvertiserCommissions };
