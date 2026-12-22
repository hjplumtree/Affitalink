import type { ApiResult, ConnectorAuthBody } from "../../../../../lib/apiTypes.ts";
import type { Merchant } from "../../../../../lib/collectionTypes.ts";
import type { NextApiRequest, NextApiResponse } from "next";
import { errorDetails } from "../../../../../lib/errorDetails.ts";
import { ConnectorError, fetchAdvertisers, getTestNetworkCredentials } from "../../../../../lib/server/connectors.ts";

export default async function handler(req: NextApiRequest, res: NextApiResponse<ApiResult<{ merchants: Merchant[] }>>) {
  if (req.method !== "POST") return res.status(405).json({ ok: false, error: { message: "Method not allowed" } });
  try {
    const network = req.query.network;
    const auth = req.query.test === "1"
      ? getTestNetworkCredentials(network)
      : (req.body as ConnectorAuthBody | undefined)?.auth || {};
    const merchants = await fetchAdvertisers(network, auth);
    return res.status(200).json({ ok: true, merchants: merchants.map((merchant) => ({ ...merchant, selected: true })) });
  } catch (error) {
    const typed = error instanceof ConnectorError ? error : new ConnectorError("unknown", errorDetails(error).message || "Connection failed");
    return res.status(typed.type === "validation" ? 400 : typed.type === "auth" ? 401 : 502).json({ ok: false, error: { type: typed.type, message: typed.message } });
  }
}
