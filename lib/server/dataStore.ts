import { randomUUID } from "node:crypto";

export {
  findConnectorByNetwork,
  listConnectors,
  listSnapshots,
  listSyncRuns,
  replaceAdvertiserSelections,
  saveSyncResult,
  setOfferChecked,
  setOfferStaged,
  setSupabaseClientForTests,
  upsertConnector,
} from "./supabaseStore.ts";

export function getWorkspaceId() {
  return "workspace_default";
}

export function createId(prefix: string) {
  return `${prefix}_${randomUUID()}`;
}
