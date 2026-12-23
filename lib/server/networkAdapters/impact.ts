import { createHash } from "node:crypto";
import type { Advertiser, Credentials } from "../../collectionTypes.ts";
import { firstText, mapOfferBatch } from "../offerBatch.ts";
import { requestJson } from "./json.ts";

type ImpactCampaign = { Id?: string | number; CampaignId?: string | number; Name?: string; CampaignName?: string };

function impactAuthorization(auth: Credentials) {
  return `Basic ${Buffer.from(`${auth.account_sid}:${auth.auth_token}`).toString("base64")}`;
}

export async function fetchImpactAdvertisers(auth: Credentials): Promise<Advertiser[]> {
  const response = await requestJson<{ Campaigns?: ImpactCampaign[]; Records?: ImpactCampaign[] }>(
    `https://api.impact.com/Mediapartners/${encodeURIComponent(auth.account_sid)}/Campaigns.json?RelationshipStage=JOINED&PageSize=1000`,
    { Authorization: impactAuthorization(auth) }
  );
  return (response.Campaigns || response.Records || []).map((campaign) => ({
    id: String(campaign.Id || campaign.CampaignId || ""),
    name: campaign.Name || campaign.CampaignName || "Unnamed advertiser",
  })).filter((advertiser) => advertiser.id);
}

export async function fetchImpactOffers(auth: Credentials, merchantIds: string[]) {
  const query = new URLSearchParams({ PageSize: "1000" });
  if (merchantIds.length) query.set("CampaignId", merchantIds.join(","));
  const response = await requestJson<{ Promotions?: unknown[]; Records?: unknown[] }>(
    `https://api.impact.com/Mediapartners/${encodeURIComponent(auth.account_sid)}/Promotions.json?${query}`,
    { Authorization: impactAuthorization(auth) }
  );
  const promotions = response.Promotions || response.Records || [];
  return mapOfferBatch(promotions, (promotion) => ({
    sourceOfferId: firstText(promotion, "Id", "PromotionId") || createHash("sha256").update(JSON.stringify(promotion)).digest("hex").slice(0, 24),
    merchantId: firstText(promotion, "CampaignId", "AdvertiserId"),
    merchantName: firstText(promotion, "CampaignName", "AdvertiserName"),
    title: firstText(promotion, "Name", "PromotionTitle", "Title"),
    description: firstText(promotion, "Description", "PromotionDescription"),
    couponCode: firstText(promotion, "PromoCode", "CouponCode"),
    destinationUrl: firstText(promotion, "TrackingLink", "LandingPageUrl", "Url"),
    sourceUrl: firstText(promotion, "LandingPageUrl", "Url", "TrackingLink"),
    startsAt: promotion.StartDate ?? "",
    endsAt: promotion.EndDate ?? "",
    terms: firstText(promotion, "Terms", "Restrictions"),
  }));
}
