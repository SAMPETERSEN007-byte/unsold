# unsold

Find the subscriptions and in-app purchases App Store Connect is not actually selling.

```
npx github:SAMPETERSEN007-byte/unsold
```

Four of my app's five subscriptions were approved and priced but on sale in **zero** countries.
App Store Connect showed no warning, and the buy button did nothing.

`unsold` checks every product and says where it cannot be bought, and why. Output for that account
on 2026-09-26, replayed:

```
unsold 0.1.1 · what App Store Connect is not selling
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

Only territories where the app itself is sold are counted. Unreleased apps work too.

**A failed read is never reported as a zero.** It is listed under "Could not read", and the run
does not exit 0.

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

Exit codes: `0` clean · `1` issues at `--fail-on` or worse · `2` incomplete scan or error (`1` wins if both).

## Run on a schedule

Products can drop off sale after launch. This workflow fails when one does.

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
      - run: npx --yes github:SAMPETERSEN007-byte/unsold#v0.1.1 --fail-on high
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
npm test      # 51 tests against an in-memory App Store Connect API
npm run lint
```

MIT
