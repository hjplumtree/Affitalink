import type { ApiResult } from "../../../lib/apiTypes.ts";
import type { BrowserConnector } from "../../../lib/collectionTypes.ts";
import type { NextApiRequest, NextApiResponse } from "next";
import { errorDetails } from "../../../lib/errorDetails.ts";
import { listConnectors } from "../../../lib/server/connectors.ts";
import { resolveRequestContext } from "../../../lib/server/requestAuth.ts";

export default async function handler(req: NextApiRequest, res: NextApiResponse<ApiResult<{ connectors: BrowserConnector[] }>>) {
  if (req.method !== "GET") {
    return res.status(405).json({ ok: false, error: { message: "Method not allowed" } });
  }

  try {
    const context = await resolveRequestContext(req);
    return res.status(200).json({
      ok: true,
      connectors: await listConnectors({ workspaceId: context.workspaceId }),
    });
  } catch (error) {
    return res.status(errorDetails(error).statusCode || 500).json({
      ok: false,
      error: { message: errorDetails(error).message || "Unexpected error" },
    });
  }
}
