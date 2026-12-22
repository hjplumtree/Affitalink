import type { ApiResult, ConnectorAuthBody } from "../../../../lib/apiTypes.ts";
import type { BrowserConnector } from "../../../../lib/collectionTypes.ts";
import type { NextApiRequest, NextApiResponse } from "next";
import { errorDetails } from "../../../../lib/errorDetails.ts";
import {
  ConnectorError,
  connectAndFetchMerchants,
  connectorSummary,
} from "../../../../lib/server/connectors.ts";
import { resolveRequestContext } from "../../../../lib/server/requestAuth.ts";

function sendError(res: NextApiResponse<ApiResult<{ connector: BrowserConnector }>>, cause: unknown) {
  const error = errorDetails(cause);
  const statusCode =
    error.statusCode ||
    (error.type === "validation" ? 400 : error.type === "auth" ? 401 : 500);
  return res.status(statusCode).json({
    ok: false,
    error: {
      type: error.type || "unknown",
      message: error.message || "Unexpected error",
    },
  });
}

export default async function handler(req: NextApiRequest, res: NextApiResponse<ApiResult<{ connector: BrowserConnector }>>) {
  const { network } = req.query;

  if (req.method !== "POST") {
    return res.status(405).json({ ok: false, error: { message: "Method not allowed" } });
  }

  try {
    const context = await resolveRequestContext(req);
    const connector = await connectAndFetchMerchants(network, (req.body as ConnectorAuthBody | undefined)?.auth || {}, {
      workspaceId: context.workspaceId,
    });
    return res.status(200).json({
      ok: true,
      connector: connectorSummary(connector),
    });
  } catch (error) {
    const typed =
      error instanceof ConnectorError
        ? error
        : Object.assign(new ConnectorError("unknown", errorDetails(error).message || "Unexpected error"), {
            statusCode: errorDetails(error).statusCode,
          });
    return sendError(res, typed);
  }
}
