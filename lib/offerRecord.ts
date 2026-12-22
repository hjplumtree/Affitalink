import type { BenefitContent, CheckInput, StageInput } from "./collectionTypes.ts";

// These are the displayed benefit details a check applies to. Keep the SQL
// comparison in save_sync_result aligned; collection metadata is not included.
const BENEFIT_FIELDS = [
  "network", "merchantId", "merchantName", "title", "description", "terms",
  "couponCode", "destinationUrl", "startsAt", "endsAt",
] as const;

function readOfferRecord<T extends { network: string; merchantId: string; logicalKey?: string; id?: string; sourceOfferId?: string; staged?: boolean; checked?: boolean; checkedAt?: string | null }>(offer: T) {
  const prefix = `${offer.network}:${offer.merchantId}:`;
  const key = offer.logicalKey || offer.id || "";
  const checked = offer.checked === true;
  return {
    ...offer,
    sourceOfferId: offer.sourceOfferId || (key.startsWith(prefix) ? key.slice(prefix.length) : ""),
    staged: offer.staged === true,
    checked,
    checkedAt: checked ? offer.checkedAt || null : null,
  };
}

function sameBenefitContent<T extends Partial<BenefitContent>>(previous: Partial<BenefitContent> | undefined, next: T) {
  if (!previous) return false;
  return BENEFIT_FIELDS.every((field) => {
    const left = previous[field] ?? "";
    const right = next[field] ?? "";
    if ((field === "startsAt" || field === "endsAt") && left && right) {
      return Date.parse(left) === Date.parse(right);
    }
    return left === right;
  });
}

function benefitContent(offer: Partial<BenefitContent>): BenefitContent {
  return Object.fromEntries(BENEFIT_FIELDS.map((field) => [
    field, offer[field] ?? (field === "startsAt" || field === "endsAt" ? null : ""),
  ])) as BenefitContent;
}

function checkError(statusCode: number, message: string) {
  return Object.assign(new Error(message), { statusCode });
}

function validateCheckInput(input: unknown = {}): asserts input is CheckInput {
  const { id, checked, expected } = input as { id?: unknown; checked?: unknown; expected?: unknown };
  if (typeof id !== "string" || !id.trim() || typeof checked !== "boolean" ||
      !expected || typeof expected !== "object" || Array.isArray(expected)) {
    throw checkError(400, "A link, check value and its displayed details are required");
  }
  for (const field of BENEFIT_FIELDS) {
    const value = (expected as Record<string, unknown>)[field];
    const isDate = field === "startsAt" || field === "endsAt";
    if (isDate ? value !== null && (typeof value !== "string" || !Number.isFinite(Date.parse(value))) : typeof value !== "string") {
      throw checkError(400, "The displayed link details are invalid");
    }
  }
}

function hasStageInput(input: unknown): input is { id?: unknown; staged: unknown } {
  return Boolean(input && typeof input === "object" && Object.hasOwn(input, "staged"));
}

function validateStageInput(input: unknown): asserts input is StageInput {
  if (!hasStageInput(input) || typeof input.id !== "string" || !input.id.trim() || typeof input.staged !== "boolean") {
    throw checkError(400, "A link ID and stage value are required");
  }
}

export { benefitContent, checkError, hasStageInput, readOfferRecord, sameBenefitContent, validateCheckInput, validateStageInput };
