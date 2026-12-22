import type { CollectionExclusion, CollectionFailure, SourceOffer } from "../collectionTypes.ts";
import { errorDetails } from "../errorDetails.ts";

export type OfferBatch = { offers: SourceOffer[]; failures: CollectionFailure[]; excluded: CollectionExclusion[]; fetchedCount: number };
import { ConnectorError } from "./connectorError.ts";

function readText(value: unknown, field: string) {
  if (value === undefined || value === null) return "";
  if (typeof value === "string") return value;
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  throw new ConnectorError("validation", `${field} must be a single text value`);
}

function firstText(source: Record<string, unknown>, ...fields: string[]) {
  for (const field of fields) {
    const value = readText(source[field], field);
    if (value !== "") return value;
  }
  return "";
}

function offerFailure(error: unknown, stage: CollectionFailure["stage"], raw: unknown = null, page: number | null = null): CollectionFailure {
  const details = errorDetails(error);
  return {
    stage,
    type: details.type || "validation",
    message: details.message,
    raw,
    ...(page === null ? {} : { page }),
    ...(details.extra?.status === undefined ? {} : { status: details.extra.status }),
  };
}

// Keep each source item even when its mapping fails or it is outside the benefit scope.
function mapOfferBatch(items: readonly unknown[], mapper: (item: Record<string, unknown>) => SourceOffer | null, failures: CollectionFailure[] = []): OfferBatch {
  const result: OfferBatch = { offers: [], failures: [...failures], excluded: [], fetchedCount: items.length };
  for (const raw of items) {
    try {
      if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
        throw new ConnectorError("validation", "Source offer must be an object");
      }
      const offer = mapper(raw as Record<string, unknown>);
      if (offer === null) result.excluded.push({ reason: "not_a_benefit", raw });
      else result.offers.push({ ...offer, raw });
    } catch (error) {
      result.failures.push(offerFailure(error, "conversion", raw));
    }
  }
  return result;
}

export { mapOfferBatch, offerFailure, readText, firstText };
