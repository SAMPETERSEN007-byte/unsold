# unsold

Find the subscriptions and in-app purchases App Store Connect is not actually selling.

```
npx github:SAMPETERSEN007-byte/unsold
```

Four of my app's five subscriptions were on sale in **zero** countries. They were
approved, priced in 175 territories, had free trials, and had "available in new territories"
switched on. App Store Connect showed nothing wrong. StoreKit quietly returned one product
instead of five, so a buy button did nothing. The app was new: in three weeks my analytics
recorded four people opening the paywall, and all four hit it. It took me two weeks to find.

`unsold` reads your App Store Connect account and tells you, product by product, whether someone
can actually buy it: where they cannot, and why. Here is that account's state on 2026-09-26,
replayed through `unsold`:

```
unsold 0.1.0 · what App Store Connect is not selling
key ABCDE12345 · 1 app · 5 products · 28 requests · 0.0s

Synapse: Learn AI & Prompting  com.learnsynapse.app
sold in 174 territories · 5 subscriptions

  ✖ CRITICAL  On sale in 0 of 174 territories (4 products)
              Synapse Pro Annual, Synapse Pro Monthly, Synapse Plus Annual, Synapse Plus Monthly
              Its availability lists no territories, so StoreKit returns no product and the buy
              button does nothing. It has prices in 175 territories and "available in new
              territories" is on, so everything else in App Store Connect looks configured.
              Fix each: App Store Connect > Apps > Synapse: Learn AI & Prompting > (product) >
              Availability: select every country or region where Synapse: Learn AI & Prompting
              is sold.

  ✓ 1 of 5 available and priced in all 174 territories: Synapse Pro Weekly

4 issues across 1 app.  4 critical · 0 high · 0 medium · 0 low
```

## What it checks

Every subscription and one-time purchase (consumable, non-consumable, non-renewing), in every app
the key can see:

| Problem | Severity |
|---|---|
| On sale in 0 territories, or no availability set at all | critical |
| Rejected, "Developer Action Needed", or removed from sale by Apple | critical |
| On sale but no price in any territory | critical |
| On sale but unpriced in some territories | high |
| Not on sale in territories where the app is sold (high if the US is missing or half are) | high / medium |
| Missing Metadata, with the actual cause: no localization, no review screenshot, no price, no availability, or a subscription group with no localization | high |
| Ready to submit but never submitted | medium |
| Introductory offer has ended, or is missing in some territories where the product sells | medium |
| Will not go on sale in new territories, while the app will | low |

Coverage is counted only where the app itself is sold, so a game that cannot be sold in China is
not flagged for subscriptions missing there. Apps that have never been released are marked as such,
which makes `unsold` a pre-launch check as well.

**It never reports a failed read as a zero.** If a request fails (a 403 from a key's role, a
timeout), that part is listed under "Could not read", no product with an unread part counts as
clean, and the run exits 2.

## Safe to run against your real account

- **Read-only.** It only sends GET requests. [`lib/client.js`](lib/client.js) is under 130 lines.
- **Your key stays on your machine.** The `.p8` signs a 19-minute token locally; the token goes to
  `api.appstoreconnect.apple.com` and nowhere else.
- **Zero dependencies.** Node 18.17 or newer.

## Credentials

Create an API key in App Store Connect > Users and Access > Integrations. App Manager or Admin can
read everything `unsold` checks.

`unsold` looks for `AuthKey_<KEYID>.p8` in `./private_keys`, `~/private_keys`, `~/.private_keys`
and `~/.appstoreconnect/private_keys`, the same places `altool` does, and takes the key ID from the
file name. Or pass it explicitly:

| Flag | Environment | |
|---|---|---|
| `--key <path>` | `ASC_KEY_PATH` | the `.p8` file |
| `--key-id <id>` | `ASC_KEY_ID` | needed when several keys are found |
| `--issuer-id <uuid>` | `ASC_ISSUER_ID` | team keys only; individual keys have none |
| | `ASC_PRIVATE_KEY` | the `.p8` contents, raw or base64, for CI |

## Options

```
--app <id|bundle id|name>   only these apps (repeatable)
--json                      machine-readable output
--fail-on <level>           exit 1 at this severity or worse: critical, high (default), medium, low, never
--concurrency <n>           parallel requests, 1-16 (default 4)
--no-color
```

Exit codes: `0` clean · `1` issues at `--fail-on` or worse · `2` incomplete scan or error.

## Catch it the day it breaks

A product can drop off sale after launch: a territory change, a new subscription created without
availability, an offer that expires. Run `unsold` on a schedule and let the exit code alert you.

```yaml
# .github/workflows/unsold.yml
name: unsold
on:
  schedule: [{ cron: '0 14 * * *' }]
  workflow_dispatch:
jobs:
  scan:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/setup-node@v4
        with: { node-version: 22 }
      - run: npx --yes github:SAMPETERSEN007-byte/unsold#v0.1.0 --fail-on high
        env:
          ASC_KEY_ID: ${{ secrets.ASC_KEY_ID }}
          ASC_ISSUER_ID: ${{ secrets.ASC_ISSUER_ID }}
          ASC_PRIVATE_KEY: ${{ secrets.ASC_PRIVATE_KEY }}
```

## What it cannot see

- **Agreements, tax and banking.** A Paid Apps agreement that is not active blocks every sale, and
  the API does not expose it. Check App Store Connect > Business.
- **Your code.** It does not know which product IDs your app requests. If your paywall asks for an
  ID that does not exist, StoreKit returns nothing and `unsold` cannot tell.
- **Offer codes, promotional offers and win-back offers** are not checked yet.

## Development

```
npm test      # 46 tests against an in-memory App Store Connect API
npm run lint
```

MIT
