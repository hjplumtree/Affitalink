import type { SupabaseClient } from "@supabase/supabase-js";
import type { Merchant, SavedOffer, StoredConnector, SyncRun } from "../collectionTypes.ts";
import { createClient } from "@supabase/supabase-js";
import { checkError, readOfferRecord, validateCheckInput, validateStageInput } from "../offerRecord.ts";

export type StoreClient = Pick<SupabaseClient, "from" | "rpc">;
let client: SupabaseClient | undefined;
let testClient: StoreClient | undefined;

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
  last_seen_at: string | null; updated_at: string; created_at: string; checked: boolean; checked_at: string | null;
  staged?: boolean;
};

type SyncRunRow = {
  id: string; workspace_id: string; connector_id: string; network: string; status: SyncRun["status"];
  fetched_count: number; normalized_count: number;
  partial_failures_json: string | SyncRun["partialFailures"]; excluded_json: string | SyncRun["excluded"];
  requested_from: string | null; requested_to: string | null; created_at: string; completed_at: string;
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

function requireEnv(name: string) {
  const value = process.env[name];
  if (!value) {
    throw new Error(`Missing required Supabase env: ${name}`);
  }
  return value;
}

function getSupabaseServerKey() {
  return (
    process.env.SUPABASE_SECRET_KEY ||
    process.env.SUPABASE_SERVICE_ROLE_KEY ||
    requireEnv("SUPABASE_SECRET_KEY")
  );
}

function getClient() {
  if (testClient) return testClient;
  if (client) return client;
  client = createClient(
    requireEnv("SUPABASE_URL"),
    getSupabaseServerKey(),
    {
      auth: { persistSession: false, autoRefreshToken: false },
    }
  );
  return client;
}

function setSupabaseClientForTests(nextClient?: StoreClient) {
  testClient = nextClient;
}

function mapConnectorRow(row: ConnectorRow): StoredConnector {
  return {
    id: row.id,
    workspaceId: row.workspace_id,
    network: row.network,
    authEncrypted: row.auth_encrypted,
    merchants: [],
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
    checked: row.checked,
    checkedAt: row.checked_at,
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
    requested_to: syncRun.requestedTo || null,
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
  const connector = mapConnectorRow(result.data);
  const selections = await listAdvertiserSelections(connector.id);
  return { ...connector, merchants: selections.length ? selections : connector.merchants };
}

async function listAdvertiserSelections(connectorId: string): Promise<Merchant[]> {
  const result = await getClient().from("advertiser_selections").select("*").eq("connector_id", connectorId).order("advertiser_name");
  assertNoError(result, "Could not list advertiser selections");
  return (result.data || []).map((row: { advertiser_id: string; advertiser_name: string; selected: boolean }) => ({ id: row.advertiser_id, name: row.advertiser_name, selected: row.selected }));
}

async function listConnectors(workspaceId: string) {
  const supabase = getClient();
  const result = await supabase
    .from("connectors")
    .select("*")
    .eq("workspace_id", workspaceId)
    .order("network");
  assertNoError(result, "Could not list connectors");
  return Promise.all((result.data || []).map(async (row: ConnectorRow) => {
    const connector = mapConnectorRow(row);
    const selections = await listAdvertiserSelections(connector.id);
    return { ...connector, merchants: selections.length ? selections : connector.merchants };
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
  return saved
    ? { ...mapConnectorRow(saved), merchants: connector.merchants || [] }
    : null;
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

async function listSnapshots({ workspaceId, connectorId, network, status }: { workspaceId?: string; connectorId?: string; network?: string; status?: string } = {}): Promise<SavedOffer[]> {
  const snapshots: SavedOffer[] = [];
  // Supabase caps each response; fetch every page before the UI paginates it.
  const pageSize = 1000;
  for (let offset = 0; ; offset += pageSize) {
    let query = getClient().from("coupon_snapshots").select("*");
    if (workspaceId) query = query.eq("workspace_id", workspaceId);
    if (connectorId) query = query.eq("connector_id", connectorId);
    if (network) query = query.eq("network", network);
    if (status) query = query.eq("status", status);
    const result = await query.order("id").range(offset, offset + pageSize - 1);
    assertNoError(result, "Could not list snapshots");
    snapshots.push(...(result.data || []).map(mapSnapshotRow));
    if ((result.data || []).length < pageSize) return snapshots;
  }
}

async function listSyncRuns({ workspaceId, network, limit = 50 }: { workspaceId: string; network?: string; limit?: number }): Promise<WorkspaceRun[]> {
  let query = getClient().from("sync_runs").select("*").eq("workspace_id", workspaceId);
  if (network) query = query.eq("network", network);
  const result = await query.order("created_at", { ascending: false }).limit(limit);
  assertNoError(result, "Could not list sync runs");
  return (result.data || []).map((row: SyncRunRow) => ({
    id: row.id, workspaceId: row.workspace_id, connectorId: row.connector_id,
    network: row.network, status: row.status, fetchedCount: row.fetched_count,
    normalizedCount: row.normalized_count,
    partialFailures: parseJson(row.partial_failures_json, []),
    excluded: parseJson(row.excluded_json, []),
    requestedFrom: row.requested_from, requestedTo: row.requested_to,
    createdAt: row.created_at, completedAt: row.completed_at,
  }));
}

async function saveSyncResult({ connector, syncRun, snapshots }: { connector: StoredConnector; syncRun: WorkspaceRun; snapshots: SnapshotInput[] }) {
  const result = await getClient().rpc("save_sync_result", {
    connector_update: connectorToRow(connector),
    sync_run: syncRunToRow(syncRun),
    coupons: snapshots.map(snapshotToRow),
  });
  assertNoError(result, "Could not save sync result");
}

async function setOfferChecked(workspaceId: string, input: unknown) {
  validateCheckInput(input);
  const result = await getClient().rpc("set_offer_checked", {
    target_workspace_id: workspaceId,
    target_offer_id: input.id,
    is_checked: input.checked,
    expected_offer: snapshotToRow(input.expected),
  });
  if (result.error?.code === "40001") {
    throw checkError(409, "This link changed. Review it and try again.");
  }
  assertNoError(result, "Could not save check");
  const saved = Array.isArray(result.data) ? result.data[0] : result.data;
  if (!saved) throw checkError(404, "This link is no longer available");
  return mapSnapshotRow(saved);
}

async function setOfferStaged(workspaceId: string, input: unknown) {
  validateStageInput(input);
  const result = await getClient().from("coupon_snapshots")
    .update({ staged: input.staged })
    .eq("workspace_id", workspaceId)
    .eq("id", input.id)
    .select("*")
    .maybeSingle();
  assertNoError(result, "Could not update link stage");
  if (!result.data) throw checkError(404, "This link is no longer available");
  return mapSnapshotRow(result.data);
}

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
};
