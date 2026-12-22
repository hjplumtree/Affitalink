import type { ApiResult, MerchantSelectionBody } from "../../../lib/apiTypes.ts";
import type { BrowserConnector } from "../../../lib/collectionTypes.ts";
import type { NextApiRequest, NextApiResponse } from "next";
import { errorDetails } from "../../../lib/errorDetails.ts";
import {
  CONNECTOR_FIELDS,
  ConnectorError,
  connectorSummary,
  getConnector,
  resetConnector,
  saveMerchants,
} from "../../../lib/server/connectors.ts";
import { resolveRequestContext } from "../../../lib/server/requestAuth.ts";

function sendError(res: NextApiResponse<ApiResult<{ connector: BrowserConnector & { fields?: readonly string[] } }>>, cause: unknown) {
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

export default async function handler(req: NextApiRequest, res: NextApiResponse<ApiResult<{ connector: BrowserConnector & { fields?: readonly string[] } }>>) {
  const { network } = req.query;

  try {
    const context = await resolveRequestContext(req);
    if (req.method === "GET") {
      return res.status(200).json({
        ok: true,
        connector: {
          ...connectorSummary(
            await getConnector(network, { workspaceId: context.workspaceId })
          ),
          fields: CONNECTOR_FIELDS[network as keyof typeof CONNECTOR_FIELDS] || [],
        },
      });
    }

    if (req.method === "PUT") {
      const connector = await saveMerchants(network, (req.body as MerchantSelectionBody | undefined)?.merchants || [], {
        workspaceId: context.workspaceId,
      });
      return res.status(200).json({
        ok: true,
        connector: connectorSummary(connector),
      });
    }

    if (req.method === "DELETE") {
      const connector = await resetConnector(network, {
        workspaceId: context.workspaceId,
      });
      return res.status(200).json({
        ok: true,
        connector: connectorSummary(connector),
      });
    }

    return res.status(405).json({ ok: false, error: { message: "Method not allowed" } });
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
