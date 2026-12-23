import type { Offer, SavedOffer } from "./collectionTypes.ts";
import { localDateInput } from "./localDate.ts";

export const collectionPeriods = {
  latest: "Since last fetch",
  today: "Today",
  yesterday: "Since yesterday",
  week: "This week",
} as const;

export type CollectionPeriod = keyof typeof collectionPeriods;
export type CollectionWindow = { since: string | null; day?: string; through?: string; fullScan?: true };
export type CollectionWindowInput = { since?: unknown; day?: unknown; through?: unknown; fullScan?: unknown };

export function collectionWindow(period: CollectionPeriod, lastSuccessfulFetch?: string | null, now = new Date()): CollectionWindow {
  if (period === "latest") return { since: lastSuccessfulFetch ? new Date(lastSuccessfulFetch).toISOString() : null };
  const offset = { today: 0, yesterday: -1, week: -((now.getDay() + 6) % 7) }[period];
  const start = new Date(now.getFullYear(), now.getMonth(), now.getDate() + offset);
  return { since: start.toISOString(), day: localDateInput(0, start), through: localDateInput(0, now) };
}

export function sameAdvertisers(current: string[], previous?: string[]) {
  return previous?.length === current.length && current.every((id) => previous.includes(id));
}

function cjUpdateDate(offer: Pick<Offer, "network" | "raw">) {
  if (offer.network !== "cj") return null;
  const field = offer.raw["last-updated"];
  const text = Array.isArray(field) && field.length === 1 ? field[0] : field;
  if (typeof text !== "string") return null;
  const day = text.trim().match(/^(\d{2})\/(\d{2})\/(\d{4})$/);
  if (day) {
    const date = `${day[3]}-${day[1]}-${day[2]}`;
    const time = new Date(`${date}T00:00:00.000Z`);
    return Number.isFinite(time.getTime()) && time.toISOString().startsWith(date) ? { day: date } : null;
  }
  // CJ's XML sample uses an explicit PST timestamp. Reject ambiguous local times.
  if (!/(?:Z|[+-]\d{2}:?\d{2}|\bP[DS]T\s+\d{4})$/i.test(text.trim())) return null;
  const time = Date.parse(text);
  return Number.isFinite(time) ? { time } : null;
}

export function matchesCollection(offer: Pick<SavedOffer, "network" | "raw" | "changedAt">, window: CollectionWindow, completedAt: string) {
  if (!window.since) return true;
  const from = Date.parse(window.since);
  const through = Date.parse(completedAt);
  const observed = Date.parse(offer.changedAt ?? "");
  const sourceDate = cjUpdateDate(offer);
  if (window.day) {
    if (sourceDate?.day) return sourceDate.day >= window.day && sourceDate.day <= (window.through ?? completedAt.slice(0, 10));
    const changed = sourceDate?.time ?? observed;
    return changed >= from && changed <= through;
  }
  const sourceTime = sourceDate?.time;
  return (observed > from && observed <= through) || (sourceTime !== undefined && sourceTime > from && sourceTime <= through);
}

export function offerChanged(previous: Offer, current: Offer) {
  return previous.merchantName !== current.merchantName || previous.title !== current.title ||
    previous.description !== current.description || previous.terms !== current.terms ||
    previous.couponCode !== current.couponCode || previous.destinationUrl !== current.destinationUrl ||
    previous.sourceUrl !== current.sourceUrl || previous.startsAt !== current.startsAt || previous.endsAt !== current.endsAt;
}
