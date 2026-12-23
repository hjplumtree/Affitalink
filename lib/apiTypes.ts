import type { BrowserConnector, Credentials, Merchant, Offer, SavedOffer, SyncRun } from "./collectionTypes.ts";
import type { CollectionWindowInput } from "./collectionPeriod.ts";

type ApiError = { message: string; type?: string };

export type ApiResult<T, FailureFields = object> =
  | ({ ok: true } & T)
  | ({ ok: false; error: ApiError } & Partial<FailureFields>);

export type ConnectorAuthBody = { auth?: Credentials };
export type GuestCollectionBody = ConnectorAuthBody & CollectionWindowInput & { merchantIds?: string[] };
export type MerchantSelectionBody = { merchants?: Merchant[] };

type ApiPayload<T> = T & { error?: ApiError };
export type ConnectorListPayload = ApiPayload<{ connectors?: BrowserConnector[] }>;
export type ConnectorPayload = ApiPayload<{ connector: BrowserConnector; merchants?: Merchant[] }>;
export type OfferListPayload = ApiPayload<{ offers?: SavedOffer[] }>;
export type OfferPayload = ApiPayload<{ offer: SavedOffer }>;
export type CollectionPayload = ApiPayload<{ offers?: (Offer & { fetchedAt: string })[]; syncRun?: SyncRun; matchingIds?: string[] }>;
