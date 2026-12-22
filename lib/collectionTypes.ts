export type Credentials = Record<string, string>;

export type Advertiser = { id: string; name: string };
export type Merchant = Advertiser & { selected: boolean };

export type CollectionFailure = {
  stage: "collection" | "conversion";
  type?: string;
  message?: string;
  raw: unknown;
  page?: number;
  status?: number;
};

export type CollectionExclusion = {
  reason: "not_a_benefit" | "outside_date_range";
  raw: unknown;
};

export type DateRange = { from: string | null; to: string | null };
export type DateRangeInput = { from?: unknown; to?: unknown };

export type BenefitContent = {
  network: string;
  merchantId: string;
  merchantName: string;
  title: string;
  description: string;
  terms: string;
  couponCode: string;
  destinationUrl: string;
  startsAt: string | null;
  endsAt: string | null;
};

export type SourceOffer = Partial<Record<keyof BenefitContent | "sourceOfferId" | "sourceUrl" | "raw", unknown>>;

export type Offer = BenefitContent & {
  id: string;
  logicalKey: string;
  sourceOfferId: string;
  sourceUrl: string;
  raw: Record<string, unknown>;
  status?: string;
};

export type SavedOffer = Offer & {
  staged: boolean;
  checked: boolean;
  checkedAt: string | null;
  workspaceId?: string;
  connectorId?: string;
  fetchedAt?: string;
  lastSeenAt?: string | null;
  updatedAt?: string;
  createdAt?: string;
};

export type SyncRun = {
  id: string;
  network: string;
  status: "success" | "partial_failure" | "failed";
  fetchedCount: number;
  normalizedCount: number;
  partialFailures: CollectionFailure[];
  excluded: CollectionExclusion[];
  requestedFrom?: string | null;
  requestedTo?: string | null;
  createdAt: string;
  completedAt: string;
};

export type WorkspaceOptions = { workspaceId?: string };

export type BrowserConnector = {
  network: string;
  status: string;
  merchants: Merchant[];
  id?: string;
  hasCredentials?: boolean;
  syncStatus?: SyncRun["status"] | "idle";
  lastTestedAt?: string | null;
  lastSyncAt?: string | null;
  lastSuccessfulSyncAt?: string | null;
  lastError?: { type?: string; message?: string } | null;
};

export type StoredConnector = BrowserConnector & {
  id: string;
  workspaceId: string;
  authEncrypted?: string | null;
};

export type Connector = StoredConnector & { auth: Credentials | null };

export type CheckInput = { id: string; checked: boolean; expected: BenefitContent };
export type StageInput = { id: string; staged: boolean };
