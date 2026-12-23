import type { NextApiResponse } from "next";
import type { ApiResult } from "../apiTypes.ts";
import { errorDetails } from "../errorDetails.ts";

class ConnectorError extends Error {
  type: string;
  extra: { status?: number; cause?: string; persistenceError?: string };

  constructor(type: string, message: string, extra: ConnectorError["extra"] = {}) {
    super(message);
    this.name = "ConnectorError";
    this.type = type;
    this.extra = extra;
  }
}

export { ConnectorError };

export function sendConnectorError<T>(res: NextApiResponse<ApiResult<T>>, cause: unknown) {
  const { message, statusCode } = errorDetails(cause);
  const type = cause instanceof ConnectorError ? cause.type || "unknown" : "unknown";
  const status = statusCode || (type === "validation" ? 400 : type === "auth" ? 401 : 500);
  return res.status(status).json({
    ok: false,
    error: { type, message: message || "Unexpected error" },
  });
}
