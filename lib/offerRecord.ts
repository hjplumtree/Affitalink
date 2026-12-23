import type { StageInput } from "./collectionTypes.ts";

function readOfferRecord<T extends { network: string; merchantId: string; logicalKey?: string; id?: string; sourceOfferId?: string; staged?: boolean }>(offer: T) {
  const prefix = `${offer.network}:${offer.merchantId}:`;
  const key = offer.logicalKey || offer.id || "";
  return {
    ...offer,
    sourceOfferId: offer.sourceOfferId || (key.startsWith(prefix) ? key.slice(prefix.length) : ""),
    staged: offer.staged === true,
  };
}

function offerError(statusCode: number, message: string) {
  return Object.assign(new Error(message), { statusCode });
}

function validateStageInput(input: unknown): asserts input is StageInput {
  const { id, staged } = (input ?? {}) as Partial<StageInput>;
  if (typeof id !== "string" || !id.trim() || typeof staged !== "boolean") {
    throw offerError(400, "A link ID and stage value are required");
  }
}

export { offerError, readOfferRecord, validateStageInput };
