import type { Advertiser, Merchant } from "./collectionTypes.ts";

type NetworkField = { key: string; label: string; secret?: boolean; defaultValue?: string };
export type Network = {
  id: string;
  name: string;
  logo?: string;
  fields: NetworkField[];
  setupLinks?: { label: string; href: string }[];
};

const TEST_NETWORK = { id: "testnet", name: "Test Network", fields: [] } as const satisfies Network;

const NETWORKS = {
  cj: { id: "cj", name: "CJ Affiliate", logo: "/cj.jpg", fields: [
    { key: "token", label: "Personal access token", secret: true },
    { key: "requestor_id", label: "Company ID" },
    { key: "website_id", label: "Website ID" },
  ], setupLinks: [
    { label: "Create a personal access token", href: "https://developers.cj.com/account/personal-access-tokens" },
    { label: "Find your Company ID (CID) and Website ID (PID)", href: "https://junction.cj.com/article/identification-its-everywhere" },
  ] },
  rakuten: { id: "rakuten", name: "Rakuten Advertising", logo: "/rakuten.png", fields: [
    { key: "client_id", label: "Client ID" },
    { key: "client_secret", label: "Client secret", secret: true },
    { key: "sid", label: "Site ID" },
  ], setupLinks: [
    { label: "Create an application for your Client ID and secret", href: "https://developers.rakutenadvertising.com/guides/access_tokens" },
    { label: "Find your Site ID (SID) in the Publisher Dashboard", href: "https://pubhelp.rakutenadvertising.com/hc/en-us/articles/360048142052-Contact-Customer-Support" },
  ] },
  impact: { id: "impact", name: "impact.com", logo: "/impact_logo.png", fields: [
    { key: "account_sid", label: "Account SID" },
    { key: "auth_token", label: "Auth token", secret: true },
  ], setupLinks: [
    { label: "Find your Account SID and Auth token in partner API settings", href: "https://impact.com/partnerships/get-more-efficient-and-grow-your-business-with-impact-apis/" },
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
    setupLinks: [
      { label: "Get your production App ID (Client ID) and Cert ID (Client secret)", href: "https://developer.ebay.com/api-docs/static/oauth-credentials.html" },
      { label: "Check Deal API production access and supported marketplaces", href: "https://developer.ebay.com/api-docs/buy/static/buy-requirements.html" },
      { label: "Look up marketplace and delivery country options (for example EBAY_US and US)", href: "https://developer.ebay.com/api-docs/buy/static/api-deal.html" },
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
