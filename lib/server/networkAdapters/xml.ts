import { errorDetails } from "../../errorDetails.ts";
import { ConnectorError } from "../connectorError.ts";
import { readText } from "../offerBatch.ts";

export async function requestXml(url: string, headers: HeadersInit = {}) {
  let response;
  try {
    response = await fetch(url, { headers });
  } catch (error) {
    throw new ConnectorError("transport", "Could not reach connector", {
      cause: errorDetails(error).message,
    });
  }

  if (!response.ok) {
    const type = response.status === 401 || response.status === 403 ? "auth" : "transport";
    throw new ConnectorError(type, `Connector rejected request (${response.status})`, {
      status: response.status,
    });
  }

  return response.text();
}

export function readXmlText(offer: Record<string, unknown>, field: string) {
  const values = offer[field];
  if (values === undefined) return "";
  if (!Array.isArray(values) || values.length !== 1) {
    throw new ConnectorError("validation", `${field} must have one XML value`);
  }
  const value = values[0];
  if (value && typeof value === "object" && Object.keys(value).some((key) => key !== "_" && key !== "$")) {
    throw new ConnectorError("validation", `${field} contains nested XML instead of text`);
  }
  return readText(value && typeof value === "object" ? (value as Record<string, unknown>)._ : value, field);
}
