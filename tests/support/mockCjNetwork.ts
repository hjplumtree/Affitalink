import assert from "node:assert/strict";
import type { TestContext } from "node:test";

export function mockCjNetwork(t: TestContext, options = { includeInvalidOffer: true }) {
  const auth = { token: "fixture-cj", requestor_id: "publisher-1", website_id: "website-1" };
  t.mock.method(globalThis, "fetch", async (input: string, init: RequestInit) => {
    const url = new URL(input);
    assert.equal(new Headers(init.headers).get("Authorization"), `Bearer ${auth.token}`);
    if (url.hostname === "advertiser-lookup.api.cj.com") {
      return new Response(`<cj-api><advertisers>
        <advertiser><advertiser-id>9</advertiser-id><advertiser-name>Sample Shop</advertiser-name></advertiser>
        <advertiser><advertiser-id>10</advertiser-id><advertiser-name>Second Shop</advertiser-name></advertiser>
      </advertisers></cj-api>`);
    }
    assert.equal(url.hostname, "link-search.api.cj.com");
    const offers = [
      `<link><link-id>1</link-id><advertiser-id>9</advertiser-id><advertiser-name>Sample Shop</advertiser-name>
        <link-name>Offer 1</link-name><coupon-code>SAVE</coupon-code><clickUrl>https://example.com/offer</clickUrl>
      </link>`,
      `<link><link-id>2</link-id><advertiser-id>9</advertiser-id><advertiser-name>Sample Shop</advertiser-name>
        <link-name>Bad date</link-name><coupon-code>BAD</coupon-code><promotion-end-date>bad</promotion-end-date>
      </link>`,
    ];
    const page = options.includeInvalidOffer ? offers : offers.slice(0, 1);
    return new Response(`<cj-api><links total-matched="${page.length}" records-returned="${page.length}" page-number="1">${page.join("")}</links></cj-api>`);
  });
  return auth;
}
