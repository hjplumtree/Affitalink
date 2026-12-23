import { randomUUID } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Merchant, SavedOffer, StoredConnector, SyncRun } from "../collectionTypes.ts";
import { offerError, readOfferRecord, validateStageInput } from "../offerRecord.ts";
import { getSupabaseServerClient } from "./supabase.ts";

export type StoreClient = Pick<SupabaseClient, "from" | "rpc">;
let testClient: StoreClient | undefined;
const PAGE_SIZE = 1000;

export function createId(prefix: string) {
  return `${prefix}_${randomUUID()}`;
}

type ConnectorRow = {
  id: string; workspace_id: string; network: string; auth_encrypted: string | null;
  status: string; sync_status: StoredConnector["syncStatus"];
  last_tested_at: string | null; last_sync_at: string | null; last_successful_sync_at: string | null;
  last_error_json: StoredConnector["lastError"] | string;
};

type SnapshotRow = {
  id: string; workspace_id: string; connector_id: string; network: string; logical_key: string;
  source_offer_id: string; merchant_id: string; merchant_name: string; title: string; description: string;
  coupon_code: string; destination_url: string; source_url: string; starts_at: string | null; ends_at: string | null;
  terms: string; raw_json: string | SavedOffer["raw"]; status: string;
  last_seen_at: string | null; updated_at: string; created_at: string;
  staged?: boolean;
};

type AdvertiserSelectionRow = {
  connector_id: string; advertiser_id: string; advertiser_name: string; selected: boolean;
};

type WorkspaceRun = SyncRun & { workspaceId: string; connectorId: string };
type SnapshotInput = Partial<SavedOffer>;


function parseJson<T>(value: T | string, fallback: T): T {
  if (!value) return fallback;
  if (typeof value !== "string") return value;
  try {
    return JSON.parse(value);
  } catch {
    return fallback;
  }
}

function getClient() {
  return testClient ?? getSupabaseServerClient();
}

function setSupabaseClientForTests(nextClient?: StoreClient) {
  testClient = nextClient;
}

function mapConnectorRow(row: ConnectorRow, merchants: Merchant[]): StoredConnector {
  return {
    id: row.id,
    workspaceId: row.workspace_id,
    network: row.network,
    authEncrypted: row.auth_encrypted,
    merchants,
    status: row.status,
    syncStatus: row.sync_status,
    lastTestedAt: row.last_tested_at,
    lastSyncAt: row.last_sync_at,
    lastSuccessfulSyncAt: row.last_successful_sync_at,
    lastError: parseJson(row.last_error_json, null),
  };
}

function mapSnapshotRow(row: SnapshotRow): SavedOffer {
  return readOfferRecord({
    id: row.id,
    workspaceId: row.workspace_id,
    connectorId: row.connector_id,
    network: row.network,
    logicalKey: row.logical_key,
    sourceOfferId: row.source_offer_id,
    merchantId: row.merchant_id,
    merchantName: row.merchant_name,
    title: row.title,
    description: row.description,
    couponCode: row.coupon_code,
    destinationUrl: row.destination_url,
    sourceUrl: row.source_url,
    startsAt: row.starts_at,
    endsAt: row.ends_at,
    terms: row.terms || "",
    raw: parseJson(row.raw_json, {}),
    status: row.status,
    lastSeenAt: row.last_seen_at,
    updatedAt: row.updated_at,
    createdAt: row.created_at,
    staged: row.staged,
  });
}

function assertNoError(result: { error?: { message: string } | null }, context: string) {
  if (result.error) {
    throw new Error(`${context}: ${result.error.message}`);
  }
}

function connectorToRow(connector: StoredConnector) {
  return {
    id: connector.id,
    workspace_id: connector.workspaceId,
    network: connector.network,
    auth_encrypted: connector.authEncrypted || null,
    status: connector.status || "not_connected",
    sync_status: connector.syncStatus || "idle",
    last_tested_at: connector.lastTestedAt || null,
    last_sync_at: connector.lastSyncAt || null,
    last_successful_sync_at: connector.lastSuccessfulSyncAt || null,
    last_error_json: connector.lastError || null,
  };
}

function syncRunToRow(syncRun: WorkspaceRun) {
  return {
    id: syncRun.id,
    workspace_id: syncRun.workspaceId,
    connector_id: syncRun.connectorId,
    network: syncRun.network,
    status: syncRun.status,
    fetched_count: syncRun.fetchedCount,
    normalized_count: syncRun.normalizedCount,
    partial_failures_json: syncRun.partialFailures || [],
    excluded_json: syncRun.excluded || [],
    requested_from: syncRun.requestedFrom || null,
    advertiser_ids: syncRun.advertiserIds ?? null,
    created_at: syncRun.createdAt,
    completed_at: syncRun.completedAt,
  };
}

function snapshotToRow(snapshot: SnapshotInput) {
  return {
    id: snapshot.id,
    workspace_id: snapshot.workspaceId,
    connector_id: snapshot.connectorId,
    network: snapshot.network,
    logical_key: snapshot.logicalKey,
    source_offer_id: snapshot.sourceOfferId,
    merchant_id: snapshot.merchantId,
    merchant_name: snapshot.merchantName,
    title: snapshot.title,
    description: snapshot.description,
    coupon_code: snapshot.couponCode,
    destination_url: snapshot.destinationUrl,
    source_url: snapshot.sourceUrl,
    starts_at: snapshot.startsAt,
    ends_at: snapshot.endsAt,
    terms: snapshot.terms || "",
    raw_json: snapshot.raw || {},
    status: snapshot.status,
    last_seen_at: snapshot.lastSeenAt || null,
    updated_at: snapshot.updatedAt,
    ...(snapshot.createdAt ? { created_at: snapshot.createdAt } : {}),
  };
}

async function findConnectorByNetwork(workspaceId: string, network: string) {
  const supabase = getClient();
  const result = await supabase
    .from("connectors")
    .select("*")
    .eq("workspace_id", workspaceId)
    .eq("network", network)
    .maybeSingle();
  assertNoError(result, "Could not fetch connector");
  if (!result.data) return null;
  const row: ConnectorRow = result.data;
  const selections = await listAdvertiserSelections(workspaceId, row.id);
  return mapConnectorRow(row, selections.get(row.id) ?? []);
}

async function listAdvertiserSelections(workspaceId: string, connectorId?: string) {
  const selections = new Map<string, Merchant[]>();
  for (let offset = 0; ; offset += PAGE_SIZE) {
    let query = getClient().from("advertiser_selections")
      .select("connector_id, advertiser_id, advertiser_name, selected")
      .eq("workspace_id", workspaceId);
    if (connectorId) query = query.eq("connector_id", connectorId);
    const result = await query.order("advertiser_name").order("id").range(offset, offset + PAGE_SIZE - 1);
    assertNoError(result, "Could not list advertiser selections");
    const rows: AdvertiserSelectionRow[] = result.data ?? [];
    for (const row of rows) {
      const merchants = selections.get(row.connector_id) ?? [];
      merchants.push({ id: row.advertiser_id, name: row.advertiser_name, selected: row.selected });
      selections.set(row.connector_id, merchants);
    }
    if (rows.length < PAGE_SIZE) return selections;
  }
}

export async function latestSuccessfulCollection(workspaceId: string, connectorId: string) {
  const result = await getClient()
    .from("sync_runs")
    .select("completed_at, advertiser_ids")
    .eq("workspace_id", workspaceId)
    .eq("connector_id", connectorId)
    .eq("status", "success")
    .order("created_at", { ascending: false })
    .range(0, 0)
    .maybeSingle();
  assertNoError(result, "Could not read successful collection history");
  return {
    lastSuccessfulSyncAt: result.data?.completed_at ?? null,
    lastSuccessfulAdvertiserIds: (result.data?.advertiser_ids ?? undefined) as string[] | undefined,
  };
}

async function listConnectors(workspaceId: string) {
  const supabase = getClient();
  const result = await supabase
    .from("connectors")
    .select("*")
    .eq("workspace_id", workspaceId)
    .order("network");
  assertNoError(result, "Could not list connectors");
  const rows: ConnectorRow[] = result.data ?? [];
  if (!rows.length) return [];
  // Overlapping runs can save stale connector summaries. Start times in the run history stay authoritative.
  const [selections, lastSuccessfulSyncs] = await Promise.all([
    listAdvertiserSelections(workspaceId),
    Promise.all(rows.map(({ id, status }) => status === "connected" ? latestSuccessfulCollection(workspaceId, id) : null)),
  ]);
  return rows.map((row, index) => ({
    ...mapConnectorRow(row, selections.get(row.id) ?? []),
    ...lastSuccessfulSyncs[index],
  }));
}

async function upsertConnector(connector: StoredConnector) {
  const result = await getClient().rpc("save_connector", {
    connector: connectorToRow(connector),
    advertisers: (connector.merchants || []).map((merchant) => ({
      id: String(merchant.id),
      name: merchant.name,
      selected: Boolean(merchant.selected),
    })),
  });
  assertNoError(result, "Could not save connector");
  const saved = Array.isArray(result.data) ? result.data[0] : result.data;
  return saved ? mapConnectorRow(saved, connector.merchants || []) : null;
}

async function replaceAdvertiserSelections(connector: StoredConnector) {
  const result = await getClient().rpc("replace_advertiser_selections", {
    target_workspace_id: connector.workspaceId,
    target_connector_id: connector.id,
    target_network: connector.network,
    advertisers: (connector.merchants || []).map((merchant) => ({
      id: String(merchant.id),
      name: merchant.name,
      selected: Boolean(merchant.selected),
    })),
  });
  assertNoError(result, "Could not save advertiser selections");
  return connector;
}

async function listSnapshots({ workspaceId, network, status }: { workspaceId: string; network?: string; status?: string }): Promise<SavedOffer[]> {
  const snapshots: SavedOffer[] = [];
  // Supabase caps each response; fetch every page before the UI paginates it.
  for (let offset = 0; ; offset += PAGE_SIZE) {
    let query = getClient().from("offer_snapshots").select("*").eq("workspace_id", workspaceId);
    if (network) query = query.eq("network", network);
    if (status) query = query.eq("status", status);
    const result = await query.order("id").range(offset, offset + PAGE_SIZE - 1);
    assertNoError(result, "Could not list snapshots");
    snapshots.push(...(result.data || []).map(mapSnapshotRow));
    if ((result.data || []).length < PAGE_SIZE) return snapshots;
  }
}

async function saveSyncResult({ connector, syncRun, snapshots }: { connector: StoredConnector; syncRun: WorkspaceRun; snapshots: SnapshotInput[] }) {
  const result = await getClient().rpc("save_sync_result", {
    connector_update: connectorToRow(connector),
    sync_run: syncRunToRow(syncRun),
    offers: snapshots.map(snapshotToRow),
  });
  assertNoError(result, "Could not save sync result");
  return (result.data ?? []) as { id: string; logical_key: string; observed_changed_at: string | null }[];
}

async function setOfferStaged(workspaceId: string, input: unknown) {
  validateStageInput(input);
  const result = await getClient().from("offer_snapshots")
    .update({ staged: input.staged })
    .eq("workspace_id", workspaceId)
    .eq("id", input.id)
    .select("*")
    .maybeSingle();
  assertNoError(result, "Could not update link stage");
  if (!result.data) throw offerError(404, "This link is no longer available");
  return mapSnapshotRow(result.data);
}

export {
  findConnectorByNetwork,
  listConnectors,
  listSnapshots,
  replaceAdvertiserSelections,
  saveSyncResult,
  setOfferStaged,
  setSupabaseClientForTests,
  upsertConnector,
};
