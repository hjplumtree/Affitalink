import type { ApiResult, MerchantSelectionBody } from "../../../lib/apiTypes.ts";
import type { BrowserConnector } from "../../../lib/collectionTypes.ts";
import type { NextApiRequest, NextApiResponse } from "next";
import { sendConnectorError } from "../../../lib/server/connectorError.ts";
import {
  connectorSummary,
  getConnector,
  resetConnector,
  saveMerchants,
} from "../../../lib/server/connectors.ts";
import { resolveRequestContext } from "../../../lib/server/requestAuth.ts";

export default async function handler(req: NextApiRequest, res: NextApiResponse<ApiResult<{ connector: BrowserConnector }>>) {
  const { network } = req.query;

  try {
    const context = await resolveRequestContext(req);
    if (req.method === "GET") {
      const connector = await getConnector(network, { workspaceId: context.workspaceId });
      return res.status(200).json({
        ok: true,
        connector: connectorSummary(connector),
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
    return sendConnectorError(res, error);
  }
}
