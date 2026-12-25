// An in-memory App Store Connect API that answers the same shapes the real one returned on 2026-09-27,
// including its traps: the nested availability path that never lists territories, and paginated collections.

export const MAJOR = ['USA', 'JPN', 'GBR', 'DEU', 'CAN', 'AUS', 'FRA', 'KOR', 'CHN', 'TWN', 'ITA', 'ESP', 'NLD', 'CHE', 'BRA', 'MEX', 'SWE', 'HKG', 'SGP', 'IND'];
export const ALL = [...MAJOR, ...Array.from({ length: 155 }, (_, i) => `Z${String(i).padStart(2, '0')}`)];
export const without = (list, ...drop) => list.filter((t) => !drop.includes(t));

const territory = (id) => ({ type: 'territories', id });
const priceRows = (rows) =>
  rows.map((r, i) => ({
    type: 'prices',
    id: `p${i}`,
    attributes: { startDate: r.startDate ?? null, endDate: r.endDate ?? null },
    relationships: { territory: { data: territory(r.territory) } },
  }));
export const pricesIn = (territories, extra = {}) => territories.map((t) => ({ territory: t, ...extra }));

export function sub(overrides = {}) {
  return {
    id: 's1',
    name: 'Pro Monthly',
    productId: 'com.example.pro.monthly',
    state: 'APPROVED',
    period: 'ONE_MONTH',
    availability: { territories: ALL, newTerritories: true },
    prices: pricesIn(ALL),
    offers: [],
    localizations: 1,
    screenshot: true,
    ...overrides,
  };
}

export function iap(overrides = {}) {
  return {
    id: 'i1',
    name: 'Lifetime',
    productId: 'com.example.lifetime',
    state: 'APPROVED',
    type: 'NON_CONSUMABLE',
    availability: { territories: ALL, newTerritories: true },
    schedule: true,
    manual: [{ territory: 'USA' }],
    automatic: pricesIn(without(ALL, 'USA')),
    localizations: 1,
    screenshot: true,
    ...overrides,
  };
}

export function app(overrides = {}) {
  return {
    id: '100',
    name: 'Example',
    bundleId: 'com.example.app',
    territories: ALL,
    newTerritories: true,
    live: true,
    groups: [],
    iaps: [],
    ...overrides,
  };
}

/**
 * @param {{apps: object[]}} account
 * @param {{pageSize?: number, fail?: Array<[RegExp, number]>}} options
 */
export function fakeAsc(account, { pageSize = 200, fail = [] } = {}) {
  const calls = [];
  const index = { subs: new Map(), iaps: new Map(), groups: new Map(), apps: new Map() };
  for (const a of account.apps) {
    index.apps.set(a.id, a);
    for (const g of a.groups) {
      index.groups.set(g.id, g);
      for (const s of g.subs) index.subs.set(s.id, s);
    }
    for (const i of a.iaps) index.iaps.set(i.id, i);
  }

  const one = (data) => ({ status: 200, body: { data } });
  const notFound = { status: 404, body: { errors: [{ status: '404', code: 'NOT_FOUND', title: 'The specified resource does not exist' }] } };
  const many = (rows) => ({ status: 200, rows });

  function route(path) {
    let m;
    if (path === '/v1/apps') return many(account.apps.map((a) => ({ type: 'apps', id: a.id, attributes: { name: a.name, bundleId: a.bundleId } })));
    if ((m = path.match(/^\/v1\/apps\/(\w+)\/appStoreVersions$/))) {
      const live = index.apps.get(m[1]).live;
      return many([
        { type: 'appStoreVersions', id: 'v2', attributes: { appStoreState: 'WAITING_FOR_REVIEW', appVersionState: 'WAITING_FOR_REVIEW' } },
        ...(live ? [{ type: 'appStoreVersions', id: 'v1', attributes: { appStoreState: 'READY_FOR_SALE', appVersionState: 'READY_FOR_DISTRIBUTION' } }] : []),
      ]);
    }
    if ((m = path.match(/^\/v1\/apps\/(\w+)\/appAvailabilityV2$/))) {
      const a = index.apps.get(m[1]);
      return one({ type: 'appAvailabilities', id: a.id, attributes: { availableInNewTerritories: a.newTerritories } });
    }
    if ((m = path.match(/^\/v2\/appAvailabilities\/(\w+)\/territoryAvailabilities$/))) {
      const a = index.apps.get(m[1]);
      const unavailable = ALL.filter((t) => !a.territories.includes(t));
      return many([
        ...a.territories.map((t) => ({ type: 'territoryAvailabilities', id: `ta-${t}`, attributes: { available: true }, relationships: { territory: { data: territory(t) } } })),
        ...unavailable.map((t) => ({ type: 'territoryAvailabilities', id: `ta-${t}`, attributes: { available: false, contentStatuses: ['CANNOT_SELL'] }, relationships: { territory: { data: territory(t) } } })),
      ]);
    }
    if ((m = path.match(/^\/v1\/apps\/(\w+)\/subscriptionGroups$/))) {
      return many(index.apps.get(m[1]).groups.map((g) => ({ type: 'subscriptionGroups', id: g.id, attributes: { referenceName: g.name } })));
    }
    if ((m = path.match(/^\/v1\/subscriptionGroups\/(\w+)\/subscriptionGroupLocalizations$/))) {
      return many(Array.from({ length: index.groups.get(m[1]).localizations ?? 1 }, (_, i) => ({ type: 'subscriptionGroupLocalizations', id: `gl${i}` })));
    }
    if ((m = path.match(/^\/v1\/subscriptionGroups\/(\w+)\/subscriptions$/))) {
      return many(
        index.groups.get(m[1]).subs.map((s) => ({
          type: 'subscriptions',
          id: s.id,
          attributes: { name: s.name, productId: s.productId, state: s.state, subscriptionPeriod: s.period },
        })),
      );
    }
    // Apple's trap: this path answers nothing useful for every subscription (0 rows or 404 when measured).
    if ((m = path.match(/^\/v1\/subscriptions\/(\w+)\/subscriptionAvailability\/availableTerritories$/))) return many([]);
    if ((m = path.match(/^\/v1\/subscriptions\/(\w+)\/subscriptionAvailability$/))) {
      const s = index.subs.get(m[1]);
      return s.availability ? one({ type: 'subscriptionAvailabilities', id: s.id, attributes: { availableInNewTerritories: s.availability.newTerritories } }) : one(null);
    }
    if ((m = path.match(/^\/v1\/subscriptionAvailabilities\/(\w+)\/availableTerritories$/))) {
      return many(index.subs.get(m[1]).availability.territories.map(territory));
    }
    if ((m = path.match(/^\/v1\/subscriptions\/(\w+)\/prices$/))) return many(priceRows(index.subs.get(m[1]).prices));
    if ((m = path.match(/^\/v1\/subscriptions\/(\w+)\/introductoryOffers$/))) {
      return many(
        index.subs.get(m[1]).offers.map((o, i) => ({
          type: 'subscriptionIntroductoryOffers',
          id: `o${i}`,
          attributes: { startDate: o.startDate ?? null, endDate: o.endDate ?? null, offerMode: o.mode ?? 'FREE_TRIAL', duration: o.duration ?? 'ONE_WEEK' },
          relationships: { territory: { data: territory(o.territory) } },
        })),
      );
    }
    if ((m = path.match(/^\/v1\/subscriptions\/(\w+)\/subscriptionLocalizations$/))) {
      return many(Array.from({ length: index.subs.get(m[1]).localizations }, (_, i) => ({ type: 'subscriptionLocalizations', id: `l${i}` })));
    }
    if ((m = path.match(/^\/v1\/subscriptions\/(\w+)\/appStoreReviewScreenshot$/))) {
      return one(index.subs.get(m[1]).screenshot ? { type: 'subscriptionAppStoreReviewScreenshots', id: 'shot' } : null);
    }
    if ((m = path.match(/^\/v1\/apps\/(\w+)\/inAppPurchasesV2$/))) {
      return many(
        index.apps.get(m[1]).iaps.map((i) => ({
          type: 'inAppPurchases',
          id: i.id,
          attributes: { name: i.name, productId: i.productId, state: i.state, inAppPurchaseType: i.type },
        })),
      );
    }
    if ((m = path.match(/^\/v2\/inAppPurchases\/(\w+)\/inAppPurchaseAvailability$/))) {
      const i = index.iaps.get(m[1]);
      return i.availability ? one({ type: 'inAppPurchaseAvailabilities', id: i.id, attributes: { availableInNewTerritories: i.availability.newTerritories } }) : notFound;
    }
    if ((m = path.match(/^\/v1\/inAppPurchaseAvailabilities\/(\w+)\/availableTerritories$/))) {
      return many(index.iaps.get(m[1]).availability.territories.map(territory));
    }
    if ((m = path.match(/^\/v2\/inAppPurchases\/(\w+)\/iapPriceSchedule$/))) {
      return index.iaps.get(m[1]).schedule ? one({ type: 'inAppPurchasePriceSchedules', id: m[1] }) : notFound;
    }
    if ((m = path.match(/^\/v1\/inAppPurchasePriceSchedules\/(\w+)\/(manual|automatic)Prices$/))) {
      return many(priceRows(index.iaps.get(m[1])[m[2]]));
    }
    if ((m = path.match(/^\/v2\/inAppPurchases\/(\w+)\/inAppPurchaseLocalizations$/))) {
      return many(Array.from({ length: index.iaps.get(m[1]).localizations }, (_, i) => ({ type: 'inAppPurchaseLocalizations', id: `l${i}` })));
    }
    if ((m = path.match(/^\/v2\/inAppPurchases\/(\w+)\/appStoreReviewScreenshot$/))) {
      return one(index.iaps.get(m[1]).screenshot ? { type: 'inAppPurchaseAppStoreReviewScreenshots', id: 'shot' } : null);
    }
    return notFound;
  }

  async function fetch(url, init) {
    const u = new URL(url);
    calls.push(u.pathname + u.search);
    if (!init?.headers?.Authorization?.startsWith('Bearer ')) throw new Error('fake-asc: missing bearer token');
    for (const [pattern, status] of fail) {
      if (pattern.test(u.pathname)) return respond(status, { errors: [{ status: String(status), code: status === 403 ? 'FORBIDDEN_ERROR' : 'ERROR', detail: 'fake failure' }] });
    }
    const r = route(u.pathname);
    if (!r.rows) return respond(r.status, r.body);
    const cursor = Number(u.searchParams.get('cursor') ?? 0);
    const limit = Math.min(pageSize, Number(u.searchParams.get('limit') ?? 50));
    const data = r.rows.slice(cursor, cursor + limit);
    const nextCursor = cursor + limit;
    const links = {};
    if (nextCursor < r.rows.length) {
      u.searchParams.set('cursor', String(nextCursor));
      links.next = u.toString();
    }
    return respond(200, { data, links, meta: { paging: { total: r.rows.length, limit } } });
  }

  return { fetch, calls };
}

function respond(status, body) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: (name) => (name.toLowerCase() === 'x-rate-limit' ? 'user-hour-lim:3600;user-hour-rem:3500;' : null) },
    json: async () => body,
  };
}
