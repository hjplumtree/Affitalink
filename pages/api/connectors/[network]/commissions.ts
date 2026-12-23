import type { NextApiRequest, NextApiResponse } from "next";
import type { ApiResult, ConnectorAuthBody } from "../../../../lib/apiTypes.ts";
import type { AdvertiserCommission } from "../../../../lib/collectionTypes.ts";
import { errorDetails } from "../../../../lib/errorDetails.ts";
import { supportsAdvertiserCommissions, TEST_NETWORK } from "../../../../lib/networks.ts";
import { fetchAdvertiserCommissions } from "../../../../lib/server/advertiserCommissions.ts";
import { getConnector } from "../../../../lib/server/connectors.ts";
import { resolveRequestContext } from "../../../../lib/server/requestAuth.ts";
import { TEST_COMMISSIONS } from "../../../../lib/server/testNetwork.ts";

export default async function handler(req: NextApiRequest, res: NextApiResponse<ApiResult<{ commissions: AdvertiserCommission[] }>>) {
  res.setHeader("Cache-Control", "private, no-store");
  if (req.method !== "GET" && req.method !== "POST") {
    res.setHeader("Allow", "GET, POST");
    return res.status(405).json({ ok: false, error: { message: "Method not allowed" } });
  }
  const { network } = req.query;
  if (req.method === "GET" && network === TEST_NETWORK.id) {
    return res.status(200).json({ ok: true, commissions: TEST_COMMISSIONS });
  }
  if (!supportsAdvertiserCommissions(network)) {
    return res.status(404).json({ ok: false, error: { message: "Commission terms are unavailable for this network" } });
  }

  try {
    // A guest supplies the same per-tab credentials used to connect the network.
    if (req.method === "POST") {
      const { auth } = (req.body ?? {}) as ConnectorAuthBody;
      const commissions = await fetchAdvertiserCommissions(network, auth || {});
      return res.status(200).json({ ok: true, commissions });
    }

    const { workspaceId } = await resolveRequestContext(req);
    const connector = await getConnector(network, { workspaceId });
    if (connector.status !== "connected" || !connector.auth) {
      return res.status(404).json({ ok: false, error: { message: "Connect this network to load commission terms" } });
    }
    const joinedAdvertisers = new Set(connector.merchants.map(({ id }) => id));
    const commissions = await fetchAdvertiserCommissions(network, connector.auth);
    return res.status(200).json({ ok: true, commissions: commissions.filter(({ advertiserId }) => joinedAdvertisers.has(advertiserId)) });
  } catch (failure) {
    const error = errorDetails(failure);
    const status = error.statusCode || (error.type === "validation" ? 400 : 502);
    return res.status(status).json({ ok: false, error: { message: status < 500 ? error.message || "Could not load commissions" : "Could not load commissions" } });
  }
}
