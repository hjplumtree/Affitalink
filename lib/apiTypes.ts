import type { BrowserConnector, Credentials, DateRangeInput, Merchant, Offer, SavedOffer, SyncRun } from "./collectionTypes.ts";

type ApiError = { message: string; type?: string };

export type ApiResult<T, FailureFields = object> =
  | ({ ok: true } & T)
  | ({ ok: false; error: ApiError } & Partial<FailureFields>);

export type ConnectorAuthBody = { auth?: Credentials };
export type GuestCollectionBody = ConnectorAuthBody & DateRangeInput & { merchantIds?: string[] };
export type MerchantSelectionBody = { merchants?: Merchant[] };

export type ApiPayload<T> = T & { error?: ApiError };
export type ConnectorListPayload = ApiPayload<{ connectors?: BrowserConnector[] }>;
export type ConnectorPayload = ApiPayload<{ connector: BrowserConnector; merchants?: Merchant[] }>;
export type OfferListPayload = ApiPayload<{ offers?: SavedOffer[] }>;
export type CheckedOfferPayload = ApiPayload<{ offer: SavedOffer }>;
export type CollectionPayload = ApiPayload<{ coupons?: (Offer & { fetchedAt: string })[]; syncRun?: SyncRun }>;
