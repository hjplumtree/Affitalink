import type { ApiResult } from "../../../lib/apiTypes.ts";
import type { SavedOffer } from "../../../lib/collectionTypes.ts";
import type { NextApiRequest, NextApiResponse } from "next";
import { errorDetails } from "../../../lib/errorDetails.ts";
import { hasStageInput } from "../../../lib/offerRecord.ts";
import { getOffers } from "../../../lib/server/syncEngine.ts";
import { setOfferChecked, setOfferStaged } from "../../../lib/server/dataStore.ts";
import { resolveRequestContext } from "../../../lib/server/requestAuth.ts";

export default async function handler(req: NextApiRequest, res: NextApiResponse<ApiResult<{ offers: SavedOffer[] } | { offer: SavedOffer }>>) {
  if (req.method !== "GET" && req.method !== "PATCH") {
    return res.status(405).json({ ok: false, error: { message: "Method not allowed" } });
  }

  try {
    const { network, status } = req.query;
    const workspaceId = (await resolveRequestContext(req)).workspaceId;
    if (req.method === "PATCH") {
      const offer = hasStageInput(req.body)
        ? await setOfferStaged(workspaceId, req.body)
        : await setOfferChecked(workspaceId, req.body || {});
      return res.status(200).json({ ok: true, offer });
    }
    return res.status(200).json({
      ok: true,
      offers: await getOffers({
        network: network as string | undefined,
        status: (status || "active") as string,
        workspaceId,
      }),
    });
  } catch (error) {
    return res.status(errorDetails(error).statusCode || 500).json({
      ok: false,
      error: { message: errorDetails(error).message || "Unexpected error" },
    });
  }
}
