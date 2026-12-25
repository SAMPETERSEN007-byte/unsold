// Reads everything the checks need into a plain snapshot. The only module that talks to the API.
// Every fact is a Measured value: {ok: true, value} or {ok: false, error}. A failed read is never a zero.
import { ApiError } from './client.js';
import { DIAGNOSE_STATES as DIAGNOSE } from './checks.js';
const SKIPPED = { ok: true, value: undefined, skipped: true };

export async function measure(fn) {
  try {
    return { ok: true, value: await fn() };
  } catch (e) {
    if (e instanceof ApiError) return { ok: false, error: e.message };
    throw e;
  }
}

const territoryOf = (row) => row.relationships?.territory?.data?.id ?? null;

/** Territories whose row is in effect on `today` (YYYY-MM-DD): started, and not yet ended. */
export function currentTerritories(rows, today) {
  const set = new Set();
  for (const row of rows) {
    const { startDate, endDate } = row.attributes ?? {};
    const territory = territoryOf(row);
    if (!territory) continue;
    if (startDate && startDate > today) continue;
    if (endDate && endDate < today) continue;
    set.add(territory);
  }
  return [...set].sort();
}

async function appTerritories(client, appId) {
  const availability = await client.one(`/v1/apps/${appId}/appAvailabilityV2`);
  if (!availability) return { territories: [], newTerritories: null };
  const rows = await client.all(`/v2/appAvailabilities/${availability.id}/territoryAvailabilities?include=territory&limit=200`);
  return {
    territories: rows.filter((r) => r.attributes?.available).map(territoryOf).filter(Boolean).sort(),
    newTerritories: availability.attributes?.availableInNewTerritories ?? null,
  };
}

async function availabilityOf(client, relatedPath, collectionPath) {
  const availability = await client.one(relatedPath);
  if (!availability) return null;
  const rows = await client.all(collectionPath(availability.id));
  return {
    territories: rows.map((t) => t.id).sort(),
    newTerritories: availability.attributes?.availableInNewTerritories ?? null,
  };
}

async function collectSubscription(client, row, group, today) {
  const { id } = row;
  const a = row.attributes ?? {};
  const diagnose = DIAGNOSE.has(a.state);
  const [availability, priced, offers, localizations, screenshot] = await Promise.all([
    // Two steps on purpose: /v1/subscriptions/{id}/subscriptionAvailability/availableTerritories
    // is not a real collection (404 on 2026-09-27, 0 rows on 2026-09-26) for healthy subscriptions too.
    measure(() =>
      availabilityOf(client, `/v1/subscriptions/${id}/subscriptionAvailability`, (aid) => `/v1/subscriptionAvailabilities/${aid}/availableTerritories?limit=200`),
    ),
    measure(async () => currentTerritories(await client.all(`/v1/subscriptions/${id}/prices?include=territory&limit=200`), today)),
    measure(async () =>
      (await client.all(`/v1/subscriptions/${id}/introductoryOffers?include=territory&limit=200`)).map((o) => ({
        territory: territoryOf(o),
        startDate: o.attributes?.startDate ?? null,
        endDate: o.attributes?.endDate ?? null,
        mode: o.attributes?.offerMode ?? null,
        duration: o.attributes?.duration ?? null,
      })),
    ),
    diagnose ? measure(async () => (await client.all(`/v1/subscriptions/${id}/subscriptionLocalizations?limit=200`)).length) : SKIPPED,
    diagnose ? measure(async () => Boolean(await client.one(`/v1/subscriptions/${id}/appStoreReviewScreenshot`))) : SKIPPED,
  ]);
  return {
    kind: 'subscription',
    id,
    name: a.name,
    productId: a.productId,
    state: a.state,
    detail: a.subscriptionPeriod ?? null,
    group: group.name,
    availability,
    priced,
    offers,
    localizations,
    screenshot,
  };
}

async function iapPricedTerritories(client, id, today) {
  const schedule = await client.one(`/v2/inAppPurchases/${id}/iapPriceSchedule`);
  if (!schedule) return [];
  const [manual, automatic] = await Promise.all([
    client.all(`/v1/inAppPurchasePriceSchedules/${schedule.id}/manualPrices?include=territory&limit=200`),
    client.all(`/v1/inAppPurchasePriceSchedules/${schedule.id}/automaticPrices?include=territory&limit=200`),
  ]);
  return currentTerritories([...manual, ...automatic], today);
}

async function collectIap(client, row, today) {
  const { id } = row;
  const a = row.attributes ?? {};
  const diagnose = DIAGNOSE.has(a.state);
  const [availability, priced, localizations, screenshot] = await Promise.all([
    measure(() =>
      availabilityOf(client, `/v2/inAppPurchases/${id}/inAppPurchaseAvailability`, (aid) => `/v1/inAppPurchaseAvailabilities/${aid}/availableTerritories?limit=200`),
    ),
    measure(() => iapPricedTerritories(client, id, today)),
    diagnose ? measure(async () => (await client.all(`/v2/inAppPurchases/${id}/inAppPurchaseLocalizations?limit=200`)).length) : SKIPPED,
    diagnose ? measure(async () => Boolean(await client.one(`/v2/inAppPurchases/${id}/appStoreReviewScreenshot`))) : SKIPPED,
  ]);
  return {
    kind: 'iap',
    id,
    name: a.name,
    productId: a.productId,
    state: a.state,
    detail: a.inAppPurchaseType ?? null,
    group: null,
    availability,
    priced,
    offers: SKIPPED,
    localizations,
    screenshot,
  };
}

async function collectGroup(client, row, today) {
  const group = { id: row.id, name: row.attributes?.referenceName ?? row.id };
  const [localizations, subscriptions] = await Promise.all([
    measure(async () => (await client.all(`/v1/subscriptionGroups/${row.id}/subscriptionGroupLocalizations?limit=200`)).length),
    measure(() => client.all(`/v1/subscriptionGroups/${row.id}/subscriptions?limit=200`)),
  ]);
  return {
    ...group,
    localizations,
    subscriptions: subscriptions.ok
      ? { ok: true, value: await Promise.all(subscriptions.value.map((s) => collectSubscription(client, s, group, today))) }
      : subscriptions,
  };
}

// A version in either of these states is on the App Store now.
const LIVE = (v) => v.attributes?.appVersionState === 'READY_FOR_DISTRIBUTION' || v.attributes?.appStoreState === 'READY_FOR_SALE';

export async function collectApp(client, app, today) {
  const [live, territories, groups, iaps] = await Promise.all([
    measure(async () => (await client.all(`/v1/apps/${app.id}/appStoreVersions?fields[appStoreVersions]=appStoreState,appVersionState&limit=200`)).some(LIVE)),
    measure(() => appTerritories(client, app.id)),
    measure(() => client.all(`/v1/apps/${app.id}/subscriptionGroups?limit=200`)),
    measure(() => client.all(`/v1/apps/${app.id}/inAppPurchasesV2?limit=200`)),
  ]);
  return {
    ...app,
    live,
    territories,
    groups: groups.ok ? { ok: true, value: await Promise.all(groups.value.map((g) => collectGroup(client, g, today))) } : groups,
    iaps: iaps.ok ? { ok: true, value: await Promise.all(iaps.value.map((i) => collectIap(client, i, today))) } : iaps,
  };
}

export async function listApps(client) {
  return (await client.all('/v1/apps?fields[apps]=name,bundleId&limit=200')).map((a) => ({
    id: a.id,
    name: a.attributes?.name ?? a.id,
    bundleId: a.attributes?.bundleId ?? '',
  }));
}

/** Filters match an app ID or bundle ID exactly, or a name case-insensitively as a substring. */
export function selectApps(apps, filters) {
  if (!filters?.length) return apps;
  return apps.filter((app) =>
    filters.some((f) => f === app.id || f === app.bundleId || app.name.toLowerCase().includes(f.toLowerCase())),
  );
}
