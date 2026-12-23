import { parseStringPromise } from "xml2js";
import type { Advertiser, CollectionFailure, Credentials } from "../../collectionTypes.ts";
import { errorDetails } from "../../errorDetails.ts";
import { ConnectorError } from "../connectorError.ts";
import { mapOfferBatch, offerFailure } from "../offerBatch.ts";
import { readXmlText, requestXml } from "./xml.ts";

type CjAdvertisersXml = { "cj-api": { advertisers: { advertiser?: { "advertiser-id": string[]; "advertiser-name": string[] }[] }[] } };
type CjOffersXml = { "cj-api"?: { links?: { $?: Record<string, string>; link?: unknown[] }[] } };

export async function fetchCjAdvertisers(auth: Credentials): Promise<Advertiser[]> {
  const xml = await requestXml(
    `https://advertiser-lookup.api.cj.com/v2/advertiser-lookup?requestor-cid=${auth.requestor_id}&advertiser-ids=joined&records-per-page=100`,
    { Authorization: `Bearer ${auth.token}` }
  );
  try {
    const parsed = await parseStringPromise(xml) as CjAdvertisersXml;
    return (parsed["cj-api"].advertisers[0].advertiser || []).map((advertiser) => ({
      id: advertiser["advertiser-id"][0],
      name: advertiser["advertiser-name"][0],
    }));
  } catch (error) {
    throw new ConnectorError("parser", "Could not parse CJ advertiser response", {
      cause: errorDetails(error).message,
    });
  }
}

function normalizeCjOffer(offer: Record<string, unknown>) {
  const couponCode = readXmlText(offer, "coupon-code");
  const promotionType = readXmlText(offer, "promotion-type").toLowerCase();
  if (!couponCode.trim() && !["coupon", "sale/discount"].includes(promotionType)) return null;
  const clickUrl = readXmlText(offer, "clickUrl");
  const destination = readXmlText(offer, "destination");
  return {
    sourceOfferId: readXmlText(offer, "link-id"),
    merchantId: readXmlText(offer, "advertiser-id"),
    merchantName: readXmlText(offer, "advertiser-name"),
    title: readXmlText(offer, "link-name"),
    description: readXmlText(offer, "description"),
    couponCode,
    destinationUrl: clickUrl || destination,
    sourceUrl: destination || clickUrl,
    startsAt: readXmlText(offer, "promotion-start-date"),
    endsAt: readXmlText(offer, "promotion-end-date"),
  };
}

export async function fetchCjOffers(auth: Credentials, merchantIds: string[], changedSince?: string) {
  const items: unknown[] = [];
  const failures: CollectionFailure[] = [];
  const query = new URLSearchParams({ "website-id": auth.website_id, "advertiser-ids": merchantIds.join(","), "records-per-page": "100" });
  if (changedSince) {
    // CJ's day-only lower bound is inclusive. Overlap a day across time zones, then apply the actual window.
    const [year, month, day] = new Date(Date.parse(changedSince) - 86_400_000).toISOString().slice(0, 10).split("-");
    query.set("last-updated", `${month}/${day}/${year}`);
  }
  const maximumPages = 100;
  for (let page = 1; page <= maximumPages; page += 1) {
    let xml;
    try {
      query.set("page-number", String(page));
      xml = await requestXml(
        `https://link-search.api.cj.com/v2/link-search?${query}`,
        { Authorization: `Bearer ${auth.token}` }
      );
      const parsed = (await parseStringPromise(xml) as CjOffersXml)["cj-api"]?.links?.[0];
      const links = parsed?.link || [];
      const meta = parsed?.$;
      if (!meta || !/^\d+$/.test(meta["total-matched"]) ||
          !Number.isSafeInteger(Number(meta["total-matched"])) ||
          Number(meta["page-number"]) !== page || Number(meta["records-returned"]) !== links.length) {
        throw new ConnectorError("parser", "CJ returned invalid pagination data");
      }
      items.push(...links);
      if (items.length >= Number(meta["total-matched"])) break;
      if (!links.length || page === maximumPages) {
        failures.push(offerFailure(new ConnectorError("pagination", "CJ collection stopped before all records were received"), "collection", null, page));
        break;
      }
    } catch (error) {
      if (xml === undefined && !items.length) throw error;
      const failure = xml === undefined ? error : new ConnectorError("parser", "Could not parse CJ offers response");
      failures.push(offerFailure(failure, "collection", xml ?? null, page));
      break;
    }
  }
  return mapOfferBatch(items, normalizeCjOffer, failures);
}
