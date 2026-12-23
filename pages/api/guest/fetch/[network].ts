import type { ApiResult, GuestCollectionBody } from "../../../../lib/apiTypes.ts";
import type { Offer, SyncRun } from "../../../../lib/collectionTypes.ts";
import type { NextApiRequest, NextApiResponse } from "next";
import { errorDetails } from "../../../../lib/errorDetails.ts";
import { ConnectorError } from "../../../../lib/server/connectorError.ts";
import { createSyncRun, fetchNormalizedOffers } from "../../../../lib/server/syncEngine.ts";
import { offerFailure } from "../../../../lib/server/offerBatch.ts";

export default async function handler(req: NextApiRequest, res: NextApiResponse<ApiResult<{ offers: (Offer & { fetchedAt: string })[]; syncRun: SyncRun }, { syncRun: SyncRun }>>) {
  if (req.method !== "POST") return res.status(405).json({ ok: false, error: { message: "Method not allowed" } });
  const network = req.query.network as string;
  const fetchedAt = new Date().toISOString();
  try {
    const { auth, merchantIds, from, to } = (req.body || {}) as GuestCollectionBody;
    const result = await fetchNormalizedOffers(network, auth || {}, merchantIds || [], { from, to });
    return res.status(200).json({
      ok: true,
      offers: result.offers.map((offer) => ({ ...offer, id: offer.logicalKey, fetchedAt })),
      syncRun: createSyncRun(network, result, fetchedAt),
    });
  } catch (error) {
    const typed = error instanceof ConnectorError ? error : new ConnectorError("unknown", errorDetails(error).message || "Fetch failed");
    return res.status(typed.type === "validation" ? 400 : typed.type === "auth" ? 401 : 502).json({
      ok: false, error: { type: typed.type, message: typed.message },
      syncRun: createSyncRun(network, {
        offers: [], failures: [offerFailure(typed, "collection")],
        excluded: [], fetchedCount: 0, range: { from: null, to: null },
      }, fetchedAt),
    });
  }
}
