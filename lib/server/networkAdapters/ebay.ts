import type { CollectionFailure, Credentials } from "../../collectionTypes.ts";
import { errorDetails } from "../../errorDetails.ts";

type EbayResponse = {
  access_token?: string;
  error_description?: string;
  errors?: { message?: string }[];
  dealItems?: unknown[];
  next?: string;
};
type EbayPrice = { value?: unknown; currency?: unknown };

import { ConnectorError } from "../connectorError.ts";
import { mapOfferBatch, offerFailure, readText, firstText } from "../offerBatch.ts";

const EBAY_DEALS_MERCHANT = { id: "ebay-deals", name: "eBay Deals" };

async function parseJsonResponse(response: Response, source: string): Promise<EbayResponse> {
  try {
    return await response.json();
  } catch (error) {
    if (response.ok) {
      throw new ConnectorError("parser", `Could not parse ${source} response`, {
        cause: errorDetails(error).message,
      });
    }
    return {};
  }
}

async function fetchAccessToken(auth: Credentials) {
  const credentials = Buffer.from(`${auth.client_id}:${auth.client_secret}`).toString("base64");
  let response;
  try {
    response = await fetch("https://api.ebay.com/identity/v1/oauth2/token", {
      method: "POST",
      headers: {
        Authorization: `Basic ${credentials}`,
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: new URLSearchParams({
        grant_type: "client_credentials",
        scope: "https://api.ebay.com/oauth/api_scope",
      }).toString(),
    });
  } catch (error) {
    throw new ConnectorError("transport", "Could not reach eBay", { cause: errorDetails(error).message });
  }

  const payload = await parseJsonResponse(response, "eBay token");
  if (!response.ok) {
    throw new ConnectorError(
      "auth",
      payload.error_description || `eBay token request failed (${response.status})`,
      { status: response.status }
    );
  }
  if (!payload.access_token) {
    throw new ConnectorError("parser", "eBay token response missing access token");
  }
  return payload.access_token;
}

async function fetchDealPage(auth: Credentials, accessToken: string, offset: number, limit: number) {
  const query = new URLSearchParams({
    commissionable: "true",
    delivery_country: auth.delivery_country.toUpperCase(),
    limit: String(limit),
    offset: String(offset),
  });
  let response;
  try {
    response = await fetch(`https://api.ebay.com/buy/deal/v1/deal_item?${query}`, {
      headers: {
        Accept: "application/json",
        Authorization: `Bearer ${accessToken}`,
        "X-EBAY-C-MARKETPLACE-ID": auth.marketplace_id.toUpperCase(),
      },
    });
  } catch (error) {
    throw new ConnectorError("transport", "Could not reach eBay Deal API", {
      cause: errorDetails(error).message,
    });
  }

  const payload = await parseJsonResponse(response, "eBay Deal API");
  if (!response.ok) {
    const message = response.status === 403
      ? "eBay Deal API access is not enabled for these application keys"
      : payload.errors?.[0]?.message || `eBay Deal API rejected request (${response.status})`;
    const type = response.status === 401 || response.status === 403 ? "auth" : "transport";
    throw new ConnectorError(type, message, { status: response.status });
  }
  return payload;
}

function describeDeal(item: Record<string, unknown>) {
  const price = item.price as EbayPrice | undefined;
  const marketingPrice = item.marketingPrice as { originalPrice?: EbayPrice; discountPercentage?: unknown } | undefined;
  const originalPrice = marketingPrice?.originalPrice;
  const discount = marketingPrice?.discountPercentage;
  const parts = [];
  if (discount !== undefined && discount !== null && discount !== "") parts.push(`${readText(discount, "discountPercentage")}% off`);
  if (price?.value !== undefined && price.value !== null) {
    parts.push(`${readText(price.value, "price.value")} ${readText(price.currency, "price.currency")}`.trim());
  }
  if (originalPrice?.value !== undefined && originalPrice.value !== null) {
    parts.push(`was ${readText(originalPrice.value, "originalPrice.value")} ${readText(originalPrice.currency, "originalPrice.currency")}`.trim());
  }
  return parts.join(" · ");
}

function normalizeEbayDeal(item: Record<string, unknown>) {
  const itemId = readText(item.itemId, "itemId");
  const groupId = itemId ? "" : readText(item.itemGroupId, "itemGroupId");
  return {
    sourceOfferId: itemId || (groupId ? `group:${groupId}` : ""),
    merchantId: EBAY_DEALS_MERCHANT.id,
    merchantName: EBAY_DEALS_MERCHANT.name,
    title: item.title ?? "",
    description: firstText(item, "shortDescription", "description") || describeDeal(item),
    couponCode: "",
    destinationUrl: firstText(item, "itemAffiliateWebUrl", "dealAffiliateWebUrl", "itemWebUrl", "dealWebUrl"),
    sourceUrl: firstText(item, "itemWebUrl", "dealWebUrl", "itemAffiliateWebUrl", "dealAffiliateWebUrl"),
    startsAt: item.dealStartDate ?? "",
    endsAt: item.dealEndDate ?? "",
    terms: "",
    raw: item,
  };
}

async function fetchEbayAdvertisers(auth: Credentials) {
  const accessToken = await fetchAccessToken(auth);
  await fetchDealPage(auth, accessToken, 0, 1);
  return [EBAY_DEALS_MERCHANT];
}

async function fetchEbayOffers(auth: Credentials) {
  const accessToken = await fetchAccessToken(auth);
  const items: unknown[] = [];
  const failures: CollectionFailure[] = [];
  const limit = 100;
  const maximumPages = 100;
  for (let pageNumber = 0; pageNumber < maximumPages; pageNumber += 1) {
    const offset = pageNumber * limit;
    let page: EbayResponse | undefined;
    try {
      page = await fetchDealPage(auth, accessToken, offset, limit);
      const pageItems = page.dealItems || [];
      if (!Array.isArray(pageItems)) throw new ConnectorError("parser", "Invalid eBay deal items");
      items.push(...pageItems);
      if (!page.next) return mapOfferBatch(items, normalizeEbayDeal, failures);
      if (!pageItems.length) throw new ConnectorError("pagination", "eBay returned an empty page before completion");
    } catch (error) {
      if (!items.length && page === undefined) throw error;
      failures.push(offerFailure(error, "collection", page ?? null, pageNumber + 1));
      return mapOfferBatch(items, normalizeEbayDeal, failures);
    }
  }
  failures.push(offerFailure(new ConnectorError("pagination", "eBay collection reached the page limit before completion"), "collection", null, maximumPages));
  return mapOfferBatch(items, normalizeEbayDeal, failures);
}

export {
  fetchEbayAdvertisers,
  fetchEbayOffers,
  normalizeEbayDeal,
};
