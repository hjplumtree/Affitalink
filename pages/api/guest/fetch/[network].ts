import type { ApiResult, GuestCollectionBody } from "../../../../lib/apiTypes.ts";
import type { CollectionFailure, Offer, SyncRun } from "../../../../lib/collectionTypes.ts";
import type { NextApiRequest, NextApiResponse } from "next";
import { errorDetails } from "../../../../lib/errorDetails.ts";
import { ConnectorError, getTestNetworkCredentials } from "../../../../lib/server/connectors.ts";
import { createSyncRun, fetchNormalizedCoupons } from "../../../../lib/server/syncEngine.ts";
import { offerFailure } from "../../../../lib/server/offerBatch.ts";

export default async function handler(req: NextApiRequest, res: NextApiResponse<ApiResult<{ coupons: (Offer & { fetchedAt: string })[]; failures: CollectionFailure[]; syncRun: SyncRun }, { syncRun: SyncRun }>>) {
  if (req.method !== "POST") return res.status(405).json({ ok: false, error: { message: "Method not allowed" } });
  const network = req.query.network as string;
  const fetchedAt = new Date().toISOString();
  try {
    const { auth, merchantIds, from, to } = (req.body || {}) as GuestCollectionBody;
    const credentials = req.query.test === "1" ? getTestNetworkCredentials(network) : auth || {};
    const result = await fetchNormalizedCoupons(network, credentials, merchantIds || [], { from, to });
    return res.status(200).json({
      ok: true,
      coupons: result.coupons.map((coupon) => ({ ...coupon, id: coupon.logicalKey, fetchedAt })),
      failures: result.failures,
      syncRun: createSyncRun(network, result, fetchedAt),
    });
  } catch (error) {
    const typed = error instanceof ConnectorError ? error : new ConnectorError("unknown", errorDetails(error).message || "Fetch failed");
    return res.status(typed.type === "validation" ? 400 : typed.type === "auth" ? 401 : 502).json({
      ok: false, error: { type: typed.type, message: typed.message },
      syncRun: createSyncRun(network, {
        coupons: [], failures: [offerFailure(typed, "collection")],
        excluded: [], fetchedCount: 0, range: { from: null, to: null },
      }, fetchedAt),
    });
  }
}
