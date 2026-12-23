import { localDateInput } from "./localDate.ts";

export function discoveryDateRange(period: "today" | "yesterday" | "week", now = new Date()) {
  const offset = { today: 0, yesterday: -1, week: -((now.getDay() + 6) % 7) }[period];
  return { from: localDateInput(offset, now), to: localDateInput(0, now) };
}

export function wasDiscovered(createdAt: string | undefined, range: { from: string; to: string } | { since: string }) {
  const time = new Date(createdAt ?? "");
  if (!Number.isFinite(time.getTime())) return false;
  if ("since" in range) return time.getTime() >= Date.parse(range.since);
  const day = localDateInput(0, time);
  return day >= range.from && day <= range.to;
}
