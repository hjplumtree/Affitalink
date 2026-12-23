import type { ApiResult } from "../../../lib/apiTypes.ts";
import type { SyncRun } from "../../../lib/collectionTypes.ts";
import type { CollectionWindowInput } from "../../../lib/collectionPeriod.ts";
import type { NextApiRequest, NextApiResponse } from "next";
import { errorDetails } from "../../../lib/errorDetails.ts";
import { ConnectorError } from "../../../lib/server/connectorError.ts";
import { runManualSync } from "../../../lib/server/syncEngine.ts";
import { resolveRequestContext } from "../../../lib/server/requestAuth.ts";

export default async function handler(req: NextApiRequest, res: NextApiResponse<ApiResult<{ syncRun: SyncRun; matchingIds: string[] }>>) {
  const { network } = req.query;

  if (req.method !== "POST") {
    return res.status(405).json({ ok: false, error: { message: "Method not allowed" } });
  }

  try {
    const context = await resolveRequestContext(req);
    const { since, day, through } = (req.body || {}) as CollectionWindowInput;
    const { matchingIds, ...syncRun } = await runManualSync(network, { workspaceId: context.workspaceId, since, day, through });
    return res.status(200).json({ ok: true, syncRun, matchingIds });
  } catch (error) {
    const typed =
      error instanceof ConnectorError
        ? error
        : new ConnectorError("unknown", errorDetails(error).message || "Sync failed");
    const statusCode = errorDetails(error).statusCode || (typed.type === "validation" ? 400 : typed.type === "auth" ? 401 : 500);
    return res.status(statusCode).json({
      ok: false,
      error: { type: typed.type, message: typed.message },
    });
  }
}
