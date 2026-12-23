const saks = { id: "13816", name: "Saks Fifth Avenue", commission: "6% on eligible purchases" };
const forever = { id: "4529306", name: "Forever 21", commission: "4% on eligible purchases" };
const luxury = { id: "42680", name: "24S", commission: "8% on first orders" };
const agoda = { id: "5338367", name: "Agoda", commission: "5% on completed hotel stays" };
const yoox = { id: "40584", name: "Yoox", commission: "7% on full-price items" };

const advertisers = [luxury, agoda, forever, saks, yoox];

export const TEST_ADVERTISERS = advertisers.map(({ id, name }) => ({ id, name }));
export const TEST_COMMISSIONS = advertisers.map(({ id, commission }) => ({ advertiserId: id, program: "", rules: [commission] }));

export function getTestOffers(merchantIds: string[]) {
  const now = new Date();
  const year = now.getUTCFullYear();
  const month = now.getUTCMonth();
  const startsAt = new Date(Date.UTC(year, month, 1)).toISOString();
  const endsAt = new Date(Date.UTC(year, month + 1, 7)).toISOString();

  return [
    {
      id: "1", advertiser: saks, path: "saks/spring-sale",
      title: "Spring Sale", description: "Spring Sale: Up to 30% OFF select kids styles.", couponCode: "", startsAt: "", endsAt: "",
    },
    {
      id: "2", advertiser: forever, path: "forever21/extra40",
      title: "Extra 40% Off Sale", description: "Use code EXTRA40 at checkout.", couponCode: "EXTRA40", startsAt, endsAt,
    },
    {
      id: "3", advertiser: luxury, path: "24s/first-order",
      title: "15% OFF ON YOUR FIRST PURCHASE", description: "24S first purchase offer.", couponCode: "15FIRST", startsAt, endsAt: "",
    },
    {
      id: "4", advertiser: agoda, path: "agoda/city-stays",
      title: "15% Off City Stays", description: "Save on selected city hotels with code CITY15.", couponCode: "CITY15", startsAt, endsAt,
    },
    {
      id: "5", advertiser: agoda, path: "agoda/weekend-escape",
      title: "Weekend Hotel Deals", description: "Save up to 20% on selected stays of two nights or more.", couponCode: "", startsAt: "", endsAt,
    },
    {
      id: "6", advertiser: yoox, path: "yoox/designer-shoes",
      title: "25% Off Designer Shoes", description: "Take 25% off selected shoes with code SHOES25.", couponCode: "SHOES25", startsAt, endsAt,
    },
    {
      id: "7", advertiser: yoox, path: "yoox/free-shipping",
      title: "Free Shipping on Orders Over $150", description: "Use code SHIP150 on eligible orders.", couponCode: "SHIP150", startsAt, endsAt: "",
    },
  ].filter(({ advertiser }) => merchantIds.includes(advertiser.id)).map(({ id, advertiser, path, ...offer }) => ({
    ...offer,
    sourceOfferId: id,
    merchantId: advertiser.id,
    merchantName: advertiser.name,
    destinationUrl: `https://example.com/?offer=${path.replace("/", "-")}`,
    sourceUrl: `https://testnet.example/${path}`,
    raw: { source: "testnet", offerId: id },
  }));
}
