import type { ApiResult, ConnectorAuthBody } from "../../../../lib/apiTypes.ts";
import type { BrowserConnector } from "../../../../lib/collectionTypes.ts";
import type { NextApiRequest, NextApiResponse } from "next";
import { sendConnectorError } from "../../../../lib/server/connectorError.ts";
import {
  connectAndFetchMerchants,
  connectorSummary,
} from "../../../../lib/server/connectors.ts";
import { resolveRequestContext } from "../../../../lib/server/requestAuth.ts";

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
    return sendConnectorError(res, error);
  }
}
