import { randomUUID } from "node:crypto";

export {
  findConnectorByNetwork,
  listConnectors,
  listSnapshots,
  replaceAdvertiserSelections,
  saveSyncResult,
  setOfferStaged,
  setSupabaseClientForTests,
  upsertConnector,
} from "./supabaseStore.ts";

export function createId(prefix: string) {
  return `${prefix}_${randomUUID()}`;
}
