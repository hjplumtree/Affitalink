import type { AdvertiserCommission, Credentials } from "../collectionTypes.ts";
import { supportsAdvertiserCommissions } from "../networks.ts";
import { ConnectorError } from "./connectorError.ts";
import { requireFields } from "./connectors.ts";
import { requestJson } from "./networkAdapters/json.ts";
import { fetchRakutenToken } from "./networkAdapters/rakuten.ts";

const pageSize = 100;

type NamedCondition = { name?: string | null };
type CjRule = {
  rank: number;
  rate: { type: string; value: number | string; currency?: string | null };
  itemList?: NamedCondition | null;
  situation?: NamedCondition | null;
  promotionalProperties?: NamedCondition[];
  isViewThrough?: boolean;
};
type CjAction = { actionTracker: { name: string; type: string }; commissions: CjRule[] };
type CjContract = { advertiserId: string; status: string; programTerms: { name: string; actionTerms: CjAction[] } };
type CjTermsResponse = {
  data?: { publisher?: { contracts?: { totalCount: number; resultList: CjContract[] } } };
  errors?: unknown[];
};

const cjTermsQuery = `query CurrentCommissionTerms($publisherId: ID!, $offset: Int!, $limit: Int!) {
  publisher {
    contracts(publisherId: $publisherId, offset: $offset, limit: $limit) {
      totalCount
      resultList {
        advertiserId status
        programTerms {
          name
          actionTerms {
            actionTracker { name type }
            commissions {
              rank rate { type value currency }
              itemList { name } situation { name } promotionalProperties { name } isViewThrough
            }
          }
        }
      }
    }
  }
}`;

const cjActionNames: Record<string, string> = {
  item_sale: "Sale", sim_sale: "Sale", item_lead: "Lead", sim_lead: "Lead", click: "Click", imp: "Impression",
};

function cjCommissionRule(action: CjAction, rule: CjRule) {
  const { rate } = rule;
  const amount = typeof rate.value === "number" || typeof rate.value === "string" ? String(rate.value).trim() : "";
  if (!amount || !Number.isFinite(Number(amount))) return;
  const fixedUnit = rate.type === "FIXED_PER_ORDER" ? "per order" : rate.type === "FIXED" ? "per item" : "";
  const rateText = rate.type === "PERCENT" ? `${amount}%` : fixedUnit && rate.currency && `${rate.currency} ${amount} ${fixedUnit}`;
  if (!rateText) return;
  const actionName = action.actionTracker.name.trim() || cjActionNames[action.actionTracker.type] || "Commission";
  const properties = (rule.promotionalProperties || []).map(({ name }) => name?.trim()).filter(Boolean).join(", ");
  const conditions = [rule.itemList?.name, rule.situation?.name, properties, rule.isViewThrough ? "View-through attribution" : ""].filter(Boolean);
  return [`${actionName}: ${rateText}`, ...conditions].join(" · ");
}

async function fetchCjCommissions(auth: Credentials, signal: AbortSignal) {
  const commissions: AdvertiserCommission[] = [];
  let offset = 0;
  while (true) {
    const payload = await requestJson<CjTermsResponse>("https://programs.api.cj.com/query", {
      Authorization: `Bearer ${auth.token}`, "Content-Type": "application/json",
    }, { method: "POST", body: JSON.stringify({ query: cjTermsQuery, variables: { publisherId: auth.requestor_id, offset, limit: pageSize } }), signal });
    const contracts = payload.data?.publisher?.contracts;
    if (payload.errors?.length || !Array.isArray(contracts?.resultList) || !Number.isSafeInteger(contracts.totalCount) || contracts.totalCount < 0) {
      throw new ConnectorError("parser", "Could not read CJ commission terms");
    }
    for (const contract of contracts.resultList) {
      if (contract.status !== "ACTIVE" || !contract.advertiserId || !contract.programTerms) continue;
      const rules = contract.programTerms.actionTerms.flatMap((action) => action.commissions.slice()
        .sort((a, b) => b.rank - a.rank).map((rule) => cjCommissionRule(action, rule)).filter((rule) => rule !== undefined));
      if (rules.length) commissions.push({ advertiserId: String(contract.advertiserId), program: contract.programTerms.name, rules });
    }
    offset += contracts.resultList.length;
    if (offset >= contracts.totalCount) return commissions;
    if (!contracts.resultList.length) throw new ConnectorError("pagination", "CJ commission terms returned an incomplete page");
  }
}

type RakutenRule = { sku_list_name?: string | null; is_first_click?: boolean; commissions?: { description?: string; commission_type?: string }[] };
type RakutenOffer = { advertiser: { id: number; status: string }; status: string; name: string; offer_rules?: RakutenRule[] };
type RakutenOffersResponse = { offers?: RakutenOffer[]; _metadata?: { page: number; limit: number; total: number } };

const rakutenBases: Record<string, string> = { sale: "Percentage of sale", flat: "Per action or item", cpc: "Per click", cpm: "Per 1,000 impressions" };

function rakutenCommissionRules(rule: RakutenRule) {
  return (rule.commissions || []).flatMap(({ description, commission_type }) => {
    const text = description?.trim();
    if (!text) return [];
    const basis = commission_type && rakutenBases[commission_type.toLowerCase()];
    return [[basis ? `${basis}: ${text}` : text, rule.sku_list_name, rule.is_first_click ? "First click" : ""].filter(Boolean).join(" · ")];
  });
}

async function fetchRakutenCommissions(auth: Credentials, signal: AbortSignal) {
  const token = await fetchRakutenToken(auth, signal);
  const commissions: AdvertiserCommission[] = [];
  for (let page = 1; ; page += 1) {
    const query = new URLSearchParams({ offer_status: "active", advertiser_status: "active", limit: String(pageSize), page: String(page) });
    const payload = await requestJson<RakutenOffersResponse>(`https://api.linksynergy.com/v1/offers?${query}`, { Authorization: `Bearer ${token}` }, { signal });
    const meta = payload._metadata;
    if (!Array.isArray(payload.offers) || meta?.page !== page || !Number.isSafeInteger(meta.limit) || meta.limit <= 0 || !Number.isSafeInteger(meta.total) || meta.total < 0) {
      throw new ConnectorError("parser", "Could not read Rakuten commission terms");
    }
    for (const offer of payload.offers) {
      if (offer.status?.toLowerCase() !== "active" || offer.advertiser?.status?.toLowerCase() !== "active" || !offer.advertiser.id) continue;
      const rules = (offer.offer_rules || []).flatMap(rakutenCommissionRules);
      if (rules.length) commissions.push({ advertiserId: String(offer.advertiser.id), program: offer.name, rules });
    }
    if (page * meta.limit >= meta.total) return commissions;
    if (!payload.offers.length) throw new ConnectorError("pagination", "Rakuten commission terms returned an incomplete page");
  }
}

export function fetchAdvertiserCommissions(network: unknown, auth: Credentials) {
  if (!supportsAdvertiserCommissions(network)) throw new ConnectorError("validation", "Commission terms are unavailable for this network");
  requireFields(network, auth);
  const signal = AbortSignal.timeout(15_000);
  return network === "cj" ? fetchCjCommissions(auth, signal) : fetchRakutenCommissions(auth, signal);
}
