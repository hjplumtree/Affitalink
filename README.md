# Affitalink

Affitalink is a small dashboard for collecting sale and discount links from affiliate networks.

## Try Test Network

Open **Networks**, select **Test Network**, and connect without an account or
API key and choose advertisers. **All networks** includes every connected
network, including Test Network. The **Test Network** filter shows its offers
on their own. Test records stay in a separate browser database, and CSV export
uses the same active network and advertiser filters for every offer.

## Product flow

1. Connect CJ Affiliate, Rakuten Advertising, impact.com, or eBay Deals.
2. Choose advertisers below the connection form on that network's page.
3. Open Links, choose a network and date range, and select Get links.
4. In **Inbox**, find offers by advertiser or search and select **Stage** on each link you want.
5. In **Staged**, filter the selection and export the matching results across all pages. Select **Unstage** to move a link back to Inbox.

Get links reports incomplete or failed collection. Staged links use the latest
collected offer details and keep their place after recollection or reload.
Disconnecting a network or deselecting an advertiser hides its links in both
Inbox and Staged. The saved links and their stage remain available when the
network and advertiser are active again. Dashboard counts use the same scope.

An account is optional. Guest credentials live only in the current tab. Guest advertiser choices live in `localStorage`. Guest coupons live in IndexedDB. Signed-in users save encrypted credentials, selections, and coupons to their Supabase workspace.

## Run locally

Use the Node version in `.nvmrc` and the pnpm version in `package.json`.

First-time setup with nvm:

```bash
nvm install
nvm use
npm install --global pnpm@11.27.1
pnpm install --frozen-lockfile
```

In each new terminal, run these commands from this project directory:

```bash
nvm use
pnpm dev
```

Open `http://localhost:7777`.

If pnpm reports `packages field missing or empty`, check `node --version` and
`pnpm --version`. This project requires Node `24.21.0` and pnpm `11.27.1`;
an older pnpm can fail while reading `pnpm-workspace.yaml` before the dev server starts.

## Environment

Account sync needs:

```text
NEXT_PUBLIC_SUPABASE_URL=
NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY=
SUPABASE_URL=
SUPABASE_SECRET_KEY=
AFFITALINK_SECRET=
```

Generate `AFFITALINK_SECRET` once with `openssl rand -hex 32`. Keep it stable and
back it up. Changing it makes saved network credentials unreadable.

Guest mode does not need Supabase. Network requests still need valid network credentials.

## Database

Use the Supabase account that owns the new Affitalink project. Apply the tracked
migrations through the CLI so Supabase records them:

```bash
npx supabase login
npx supabase link --project-ref YOUR_PROJECT_REF
npx supabase db push
```

The project ref is in the Supabase dashboard URL. Do not paste a database password,
secret key, or `AFFITALINK_SECRET` into chat or commit it to Git.
Do not paste tracked migrations into the SQL Editor; `db push` must record them in
Supabase's migration history.

Apply all tracked migrations before running account sync. Staging requires
`20261222000000_stage_offers.sql`. Existing links start in Inbox, including links
with a legacy review flag. Guest mode stores stage selections alongside offers and
collection outcomes in IndexedDB.

### eBay Deals

eBay needs a Developer Program account, production application keys, an eBay Partner
Network account, and approved Buy API production access. In Affitalink, enter the
Client ID, Client Secret, marketplace ID, and delivery country. eBay is one marketplace,
so the Advertisers screen shows one selectable source named `eBay Deals`.

| Table | Purpose |
| --- | --- |
| `workspaces` | One personal synced workspace per user |
| `connectors` | Network status and encrypted credentials |
| `advertiser_selections` | One checkbox row per advertiser |
| `coupon_snapshots` | Saved normalized coupons |
| `sync_runs` | Fetch history and date range |

Operational tables are server-only. Browser clients authenticate with the publishable key;
the server validates the user and uses the secret key for workspace data.

## CSV output

Export CSV is available in **Staged**. It uses staged links matching the current
network, advertiser and search across all pages. The collection dates control
what the next collection requests. The default nine columns include one URL
per offer. Collection and pending stage changes temporarily disable export.
Rows that cannot be formatted are excluded, with a count and
reason shown beside the results; no file is created if all rows are excluded.

Edit `OFFER_CSV_COLUMNS` in `lib/offerCsv.ts` to change the output. Each entry's
`field` selects a saved common field, `header` names the CSV column, and its
position sets the order. An optional `format(value)` changes only its output:

```js
{ field: "destinationUrl", header: "Link" },
```

Export does not change saved data or read `raw`. Defaults preserve `0`, `false`,
quotes, commas and line breaks; null or missing values become empty cells. Lists
use JSON inside a CSV cell to preserve item boundaries and types. Dates use UTC
ISO 8601; ambiguous or invalid dates are excluded instead of guessed.
The date inputs and download filename use the browser's local calendar date;
benefit timestamps in the CSV remain UTC.

## Checks

```bash
pnpm install --frozen-lockfile
pnpm lint
pnpm typecheck
pnpm test
pnpm build
pnpm audit --prod
pnpm audit
```

GitHub Actions runs lint, type checking, the Node tests, and a production build
on pull requests and pushes to `main`. It also runs the database checks against
a disposable PostgreSQL 16 instance and runs the Links workflow in headless
Chromium. The browser test verifies dashboard counts, filtered CSV downloads,
and visibility after changing advertiser selections or network connections.

Storage integration checks:

- `tests/storage-postgres.sql` applies the migrations and tests actual SQL in a
  **new, disposable** database named `affitalink_storage_test`. Run it with
  `psql -d affitalink_storage_test -f tests/storage-postgres.sql` on a test PostgreSQL
  instance. It creates test roles and an `auth.users` stub; never use the app database.
  Using the same `PGHOST`, `PGPORT`, and `PGUSER`, run
  `node --test tests/integration/postgres-concurrency.test.ts` to check both
  orders of overlapping collection and stage writes, and verifies legacy check compatibility. The test observes the
  second session waiting on the first before allowing it to finish.
- For real IndexedDB checks, temporarily create `pages/__storage-check.tsx` containing
  `export { default } from "../tests/support/StorageCheckPage";`. With the dev server
  running, open `http://affitalink-storage.localhost:7777/__storage-check`, run the
  checks, reload, then select **Check after reload** and **Clean test data**. The test
  refuses to overwrite an existing database. Remove the temporary page afterwards.
- For collection and staging UI scenarios, use a temporary `pages/__links-check.tsx`
  exporting `../tests/support/LinksWorkflowCheckPage`. At the same isolated host,
  open `/__links-check`, select **Prepare test**, and exercise the actual Links page
  with the response modes. **Inspect saved data** reads the real IndexedDB. Clean
  the test data and remove the temporary entry when finished; no external network
  credentials or requests are used. The `csv` mode provides 102 rows; `csv-errors`
  adds two invalid dates per network. **Last CSV** shows the bytes passed to the
  native download without replacing that download, and **CSV downloads** counts
  generated files. Check network/search filters, stage persistence, exclusions and empty
  results as well as the downloaded file. **Open CJ settings** also tests reconnecting
  with reordered advertisers; **Inspect saved data** shows saved selections and the
  advertiser IDs/date range sent by the next collection, without credentials.
  With this temporary entry and the dev server running, execute
  `node tests/integration/browser-workflow.ts` for the automated check. Set
  `CHROME_BIN` to the Chrome executable if it differs from `google-chrome`, and
  `BROWSER_TEST_PORT` if the dev server uses a port other than `7777`.

## Vercel deployment

Use the Next.js framework preset, Node.js `24.x`, and the default install/build
commands in Vercel. `package.json` pins pnpm `11.27.1`; `pmOnFail: download` in
`pnpm-workspace.yaml` lets an older Vercel-provided pnpm download and run that
exact version. Keep the version pin and commit `pnpm-lock.yaml` with dependency
changes. Setting `pmOnFail` to `error` prevents this handoff and fails installation
when Vercel's bundled pnpm differs.

The hosting runtime must satisfy the engines in `package.json`. Local checks use
Node `24.21.0` from `.nvmrc`. A Vercel project still configured for Node `16.x`
should be updated to `24.x`; `package.json` takes precedence over that setting.

Next and its ESLint config are pinned to `16.3.8`. The lockfile also includes
patched `sharp` and `source-map-js`. Tailwind 3's `postcss-selector-parser` is
overridden to `7.1.6`; the generated project CSS was verified byte-for-byte
unchanged. Run the checks above before deployment and keep a separately verified
patched release for rollback.

As of 2026-10-16, `pnpm audit --prod` reports no known vulnerabilities. The full
audit still reports [GHSA-vfj7-8cjw-p6xm](https://github.com/advisories/GHSA-vfj7-8cjw-p6xm)
in the `braces` dependency of the development tools (Tailwind/ESLint). No patched
version is available in the advisory. This dependency processes build-time file
patterns; it is not used by the coupon APIs. Recheck the advisory when updating
the build tools.

ESLint 9 is a temporary compatibility bridge. Move to ESLint 10 when the Next
lint stack supports it and the checks above remain clean.
