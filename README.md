<div align="center">
  <img src="public/logo.svg" alt="" width="72" height="72">
  <h1>Affitalink</h1>
  <p>Affiliate offers in one place.</p>
  <p><a href="https://affitalink.vercel.app/networks/testnet"><strong>Try Test Network</strong></a> · <a href="https://affitalink.vercel.app/">Open Affitalink</a> · <a href="#code-guide">Code guide</a> · <a href="https://github.com/hjplumtree/Affitalink/actions/workflows/ci.yml">CI results</a></p>
</div>

Affitalink helps coupon-site publishers collect offers from the affiliate networks they already use. Select the brands you cover, stage the offers you want to publish, and download a CSV for your publishing workflow.

![The Staged view with two Test Network offers and the Export CSV action](docs/images/staged.png)

## Try it

Try the workflow with sample offers and commission rates. No account or API key is required. [Open Test Network settings](https://affitalink.vercel.app/networks/testnet)

1. Select **Connect**. The sample advertisers are selected by default. Select **View test links** to open the Inbox.
2. Select **Get links**, then **Stage** on the offers you want to export.
3. In **Staged**, filter your selection and select **Export CSV**. The file includes every staged offer matching the filters, across all pages.

**Dashboard** opens the network and advertiser settings, Inbox, and Staged. **Networks** also supports CJ Affiliate, Rakuten Advertising, impact.com, and eBay Deals. CJ and Rakuten show active commission terms where available. eBay requires approved Buy API access.

Test Network uses its own browser store. It appears alongside connected providers under **All networks** and can be filtered on its own.

Choose **Since last fetch**, **Today**, **Since yesterday**, or **This week** beside **Get links**. After collection, the Inbox highlights new or updated offers at the top, including older offers that changed during the period. Saved links stay in the Inbox.

CJ supports a server-side update cutoff and provides update dates for calendar periods when available. Other networks use changes Affitalink observes when it fetches. Their first import establishes a baseline and can include older offers. **Since last fetch** uses each network’s latest successful collection. Calendar presets use your local time, with the week starting on Monday. Click **Advertiser**, **Start date**, or **End date** to sort the results.

## Run locally

Use the Node and pnpm versions pinned in the repository. [Node version](.nvmrc) · [pnpm version](package.json)

```sh
nvm install
nvm use
npm install --global pnpm@11.27.1
pnpm install --frozen-lockfile
pnpm dev
```

Open [localhost:7777](http://localhost:7777).

## Code guide

**Stack** · Next.js Pages Router, React, TypeScript, Tailwind CSS, IndexedDB, and Supabase/PostgreSQL.

| Start here | What to follow |
| --- | --- |
| [pages/links.tsx](pages/links.tsx) and [lib/client/linksWorkspace.ts](lib/client/linksWorkspace.ts) | Inbox and Staged share the same connected-network and advertiser filters as the dashboard. |
| [lib/server/connectors.ts](lib/server/connectors.ts) and [lib/server/syncEngine.ts](lib/server/syncEngine.ts) | Provider responses are normalized. Successful offers and errors are saved together when collection is incomplete. |
| [PostgreSQL upsert](supabase/migrations/20261224000000_track_observed_offer_changes.sql) and [concurrency test](tests/integration/postgres-concurrency.test.ts) | Recollection tracks offer changes and preserves the user's selection in either write order. |
| [lib/offerCsv.ts](lib/offerCsv.ts) and [browser workflow test](tests/integration/browser-workflow.ts) | The CSV uses the filtered selection and the link chosen by the connector. Connectors use the affiliate URL when available. The browser test checks the file that Chromium downloads. |

Guest credentials stay in the current tab, advertiser selections stay in browser settings, and offers stay in IndexedDB. An optional Supabase workspace stores encrypted network credentials, advertiser selections, and offers across sessions.

## Checks

```sh
pnpm lint
pnpm typecheck
pnpm test
pnpm build
```

[GitHub Actions](.github/workflows/ci.yml) also checks IndexedDB upgrades and rollback, runs the Test Network and regular workspace flows in Chromium, and tests migrations and concurrent writes on a disposable PostgreSQL 16 instance.

## Account setup

Guest mode and Test Network run with no environment variables. For optional account sync, copy [`.env.example`](.env.example) to `.env.local`, fill in the Supabase project URL and keys, and generate a stable `AFFITALINK_SECRET` with `openssl rand -hex 32`. Keep the server key and encryption secret out of version control. Changing the encryption secret makes previously saved network credentials unreadable.

Apply the tracked [migrations](supabase/migrations/) through the Supabase CLI in your development project. If the project is already linked, run `supabase db push --dry-run` to list pending migrations, then `supabase db push`. Coordinate the [offer snapshot rename](supabase/migrations/20261222020000_rename_offer_snapshots.sql) with the app update. Apply the [collection migration](supabase/migrations/20261224000000_track_observed_offer_changes.sql) before deploying the collection update to an account-enabled environment.

The CSV defaults to nine offer columns and UTC timestamps. Edit the default column order and formatting in [lib/offerCsv.ts](lib/offerCsv.ts).
