import { errorDetails } from "../../errorDetails.ts";
import { ConnectorError } from "../connectorError.ts";

export async function requestJson<T>(url: string, headers: Record<string, string> = {}, request: Omit<RequestInit, "headers"> = {}): Promise<T> {
  let response;
  try {
    response = await fetch(url, { ...request, headers: { Accept: "application/json", ...headers } });
  } catch (error) {
    throw new ConnectorError("transport", "Could not reach connector", { cause: errorDetails(error).message });
  }
  if (!response.ok) {
    throw new ConnectorError("auth", `Connector rejected request (${response.status})`, { status: response.status });
  }
  try {
    return await response.json();
  } catch (error) {
    throw new ConnectorError("parser", "Could not parse connector response", { cause: errorDetails(error).message });
  }
}
