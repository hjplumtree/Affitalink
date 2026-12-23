import { createHash } from "node:crypto";
import { parseStringPromise } from "xml2js";
import type { Advertiser, CollectionFailure, Credentials } from "../../collectionTypes.ts";
import { errorDetails } from "../../errorDetails.ts";
import { ConnectorError } from "../connectorError.ts";
import { mapOfferBatch, offerFailure } from "../offerBatch.ts";
import { readXmlText, requestXml } from "./xml.ts";

type RakutenAdvertisersXml = { "ns1:getMerchByAppStatusResponse": { "ns1:return"?: { "ns1:mid": string[]; "ns1:name": string[] }[] } };

export async function fetchRakutenToken(auth: Credentials, signal?: AbortSignal) {
  const tokenKey = Buffer.from(`${auth.client_id}:${auth.client_secret}`).toString("base64");
  let response;
  try {
    response = await fetch("https://api.linksynergy.com/token", {
      method: "POST",
      headers: {
        Authorization: `Basic ${tokenKey}`,
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: `scope=${auth.sid}`,
      signal,
    });
  } catch (error) {
    throw new ConnectorError("transport", "Could not reach Rakuten token service", {
      cause: errorDetails(error).message,
    });
  }

  if (!response.ok) {
    throw new ConnectorError("auth", `Rakuten token request failed (${response.status})`, {
      status: response.status,
    });
  }

  const data: { access_token?: string } = await response.json();
  if (!data.access_token) {
    throw new ConnectorError("parser", "Rakuten token response missing access token");
  }
  return data.access_token;
}

export async function fetchRakutenAdvertisers(auth: Credentials): Promise<Advertiser[]> {
  const token = await fetchRakutenToken(auth);
  const xml = await requestXml(
    "https://api.linksynergy.com/linklocator/1.0/getMerchByAppStatus/approved",
    { Authorization: `Bearer ${token}` }
  );
  try {
    const parsed = await parseStringPromise(xml) as RakutenAdvertisersXml;
    return (parsed["ns1:getMerchByAppStatusResponse"]["ns1:return"] || []).map(
      (advertiser) => ({
        id: advertiser["ns1:mid"][0],
        name: advertiser["ns1:name"][0],
      })
    );
  } catch (error) {
    throw new ConnectorError("parser", "Could not parse Rakuten advertiser response", {
      cause: errorDetails(error).message,
    });
  }
}

function normalizeRakutenOffer(offer: Record<string, unknown>) {
  const merchantId = readXmlText(offer, "advertiserid");
  const clickUrl = readXmlText(offer, "clickurl");
  const sourceUrl = readXmlText(offer, "offerurl") || clickUrl;
  const startsAt = readXmlText(offer, "offerstartdate");
  const couponCode = readXmlText(offer, "couponcode");
  return {
    sourceOfferId: createHash("sha256").update([
      merchantId, sourceUrl, startsAt, couponCode,
    ].join("|")).digest("hex").slice(0, 24),
    merchantId,
    merchantName: readXmlText(offer, "advertisername"),
    title: "",
    description: readXmlText(offer, "offerdescription"),
    couponCode,
    destinationUrl: clickUrl,
    sourceUrl,
    startsAt,
    endsAt: readXmlText(offer, "offerenddate"),
    terms: readXmlText(offer, "restrictions"),
  };
}

export async function fetchRakutenOffers(auth: Credentials, merchantIds: string[]) {
  const token = await fetchRakutenToken(auth);
  const items: unknown[] = [];
  const failures: CollectionFailure[] = [];
  for (let page = 1; page <= 20; page += 1) {
    let xml;
    try {
      xml = await requestXml(
        `https://api.linksynergy.com/coupon/1.0?mid=${merchantIds.join("|")}&resultsperpage=500&pagenumber=${page}`,
        { Authorization: `Bearer ${token}` }
      );
      const parsed = await parseStringPromise(xml) as { couponfeed?: { link?: unknown[] } };
      if (!parsed.couponfeed) throw new ConnectorError("parser", "Missing Rakuten coupon feed");
      const links = parsed.couponfeed.link || [];
      items.push(...links);
      if (links.length < 500) break;
      if (page === 20) {
        failures.push(offerFailure(new ConnectorError("pagination", "Rakuten collection reached the page limit before completion was confirmed"), "collection", null, page));
      }
    } catch (error) {
      if (xml === undefined && !items.length) throw error;
      const failure = xml === undefined ? error : new ConnectorError("parser", "Could not parse Rakuten offers response");
      failures.push(offerFailure(failure, "collection", xml ?? null, page));
      break;
    }
  }
  return mapOfferBatch(items, normalizeRakutenOffer, failures);
}
