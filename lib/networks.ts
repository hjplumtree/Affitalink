type NetworkField = { key: string; label: string; secret?: boolean; defaultValue?: string };
export type Network = { id: string; name: string; shortName: string; logo?: string; description?: string; fields: NetworkField[] };

const TEST_NETWORK = { id: "testnet", name: "Test Network", shortName: "Test", fields: [] } as const satisfies Network;

const NETWORKS: Record<string, Network> = {
  cj: { id: "cj", name: "CJ Affiliate", shortName: "CJ", logo: "/cj.jpg", fields: [
    { key: "token", label: "Personal access token", secret: true },
    { key: "requestor_id", label: "Company ID" },
    { key: "website_id", label: "Website ID" },
  ] },
  rakuten: { id: "rakuten", name: "Rakuten Advertising", shortName: "Rakuten", logo: "/rakuten.png", fields: [
    { key: "client_id", label: "Client ID" },
    { key: "client_secret", label: "Client secret", secret: true },
    { key: "sid", label: "Site ID" },
  ] },
  impact: { id: "impact", name: "impact.com", shortName: "Impact", logo: "/impact_logo.png", fields: [
    { key: "account_sid", label: "Account SID" },
    { key: "auth_token", label: "Auth token", secret: true },
  ] },
  ebay: {
    id: "ebay",
    name: "eBay Deals",
    shortName: "eBay",
    logo: "/ebay_logo.png",
    description: "Requires approved eBay Buy API production access.",
    fields: [
      { key: "client_id", label: "Client ID" },
      { key: "client_secret", label: "Client secret", secret: true },
      { key: "marketplace_id", label: "Marketplace ID", defaultValue: "EBAY_US" },
      { key: "delivery_country", label: "Delivery country code", defaultValue: "US" },
    ],
  },
};

function getNetwork(networkId: string) {
  return NETWORKS[networkId] || null;
}

function networkName(networkId: string) {
  return networkId === TEST_NETWORK.id ? TEST_NETWORK.name : getNetwork(networkId)?.name || networkId;
}

function createEmptyCredentials(networkId: string) {
  const network = getNetwork(networkId);
  return network
    ? Object.fromEntries(network.fields.map((field) => [field.key, field.defaultValue || ""]))
    : {};
}

export { NETWORKS, TEST_NETWORK, createEmptyCredentials, getNetwork, networkName };
