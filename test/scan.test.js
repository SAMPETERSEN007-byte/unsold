import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ALL, app, fakeAsc, iap, pricesIn, sub, without } from './fake-asc.js';
import { findingsOf, scan } from './helpers.js';
import { exitCode } from '../lib/checks.js';

const account = (...apps) => ({ apps });
const leaks = (result) => findingsOf(result).filter((f) => f.severity !== 'info');

test('the 2026-09-26 Synapse state: four approved, priced subscriptions on sale in 0 territories', async () => {
  const sold = without(ALL, 'CHN'); // Synapse cannot be sold in China
  const zero = { territories: [], newTerritories: true };
  const offers = pricesIn(ALL, { startDate: '2026-05-10', mode: 'FREE_TRIAL', duration: 'TWO_WEEKS' });
  const subs = [
    sub({ id: '6761284196', name: 'Synapse Plus Annual', productId: 'com.synapse.plus.annual', availability: zero, offers }),
    sub({ id: '6761284092', name: 'Synapse Plus Monthly', productId: 'com.synapse.plus.monthly', availability: zero, offers }),
    sub({ id: '6761284107', name: 'Synapse Pro Annual', productId: 'com.synapse.pro.annual', availability: zero, offers }),
    sub({ id: '6761284020', name: 'Synapse Pro Monthly', productId: 'com.synapse.pro.monthly', availability: zero, offers }),
    sub({ id: '6768104981', name: 'Synapse Pro Weekly', productId: 'com.synapse.pro.weekly', offers }),
  ];
  const fake = fakeAsc(
    account(app({ id: '6760946880', name: 'Synapse', bundleId: 'com.learnsynapse.app', territories: sold, groups: [{ id: '21990024', name: 'Synapse Premium', localizations: 1, subs }] })),
  );
  const result = await scan(fake);

  const critical = findingsOf(result, 'not-on-sale');
  assert.deepEqual(critical.map((f) => f.product.productId).sort(), [
    'com.synapse.plus.annual',
    'com.synapse.plus.monthly',
    'com.synapse.pro.annual',
    'com.synapse.pro.monthly',
  ]);
  for (const f of critical) {
    assert.equal(f.severity, 'critical');
    assert.equal(f.title, 'On sale in 0 of 174 territories');
    assert.match(f.detail, /prices in 175 territories and "available in new territories" is on/);
  }
  assert.equal(leaks(result).length, 4, 'nothing else is wrong with this account');
  const weekly = result.apps[0].products.find((p) => p.productId === 'com.synapse.pro.weekly');
  assert.equal(weekly.clean, true);
  assert.equal(exitCode(result), 1);
  assert.ok(!fake.calls.some((c) => c.includes('/subscriptionAvailability/availableTerritories')), 'never uses the path that always answers 0');
});

test('a healthy account has no findings and exits 0', async () => {
  const result = await scan(
    fakeAsc(
      account(
        app({
          groups: [{ id: 'g1', name: 'Premium', subs: [sub({ offers: pricesIn(ALL, { startDate: '2026-01-01' }) })] }],
          iaps: [iap()],
        }),
      ),
    ),
  );
  assert.deepEqual(findingsOf(result), []);
  assert.equal(result.summary.clean, 2);
  assert.equal(exitCode(result), 0);
});

test('missing territories: USA missing is high, a few small ones is medium', async () => {
  const result = await scan(
    fakeAsc(
      account(
        app({
          groups: [
            {
              id: 'g1',
              name: 'Premium',
              subs: [
                sub({ id: 's1', availability: { territories: without(ALL, 'USA'), newTerritories: true } }),
                sub({ id: 's2', productId: 'b', availability: { territories: without(ALL, 'Z01', 'Z02'), newTerritories: true } }),
              ],
            },
          ],
        }),
      ),
    ),
  );
  const [usa, small] = ['s1', 's2'].map((id) => findingsOf(result, 'missing-territories').find((f) => f.product.id === id));
  assert.equal(usa.severity, 'high');
  assert.equal(usa.title, 'Not on sale in 1 of 175 territories where the app is sold');
  assert.deepEqual(usa.data.missing, ['USA']);
  assert.equal(small.severity, 'medium');
  assert.deepEqual(small.data.missing, ['Z01', 'Z02']);
});

test('territories the app itself does not sell in are not counted against a product', async () => {
  const result = await scan(
    fakeAsc(account(app({ territories: without(ALL, 'CHN'), groups: [{ id: 'g1', name: 'P', subs: [sub({ availability: { territories: without(ALL, 'CHN'), newTerritories: true } })] }] }))),
  );
  assert.deepEqual(leaks(result), []);
});

test('unpriced: some territories is high, every territory is critical', async () => {
  const result = await scan(
    fakeAsc(
      account(
        app({
          groups: [
            {
              id: 'g1',
              name: 'P',
              subs: [sub({ id: 's1', prices: pricesIn(without(ALL, 'JPN', 'DEU')) }), sub({ id: 's2', productId: 'b', prices: [] })],
            },
          ],
        }),
      ),
    ),
  );
  const partial = findingsOf(result, 'unpriced').find((f) => f.product.id === 's1');
  const none = findingsOf(result, 'unpriced').find((f) => f.product.id === 's2');
  assert.equal(partial.severity, 'high');
  assert.deepEqual(partial.data.unpriced, ['DEU', 'JPN']);
  assert.equal(none.severity, 'critical');
  assert.equal(none.title, 'No price anywhere it is on sale');
});

test('future-dated prices do not count as priced today', async () => {
  const result = await scan(
    fakeAsc(account(app({ groups: [{ id: 'g1', name: 'P', subs: [sub({ prices: pricesIn(ALL, { startDate: '2026-12-01' }) })] }] }))),
  );
  assert.equal(findingsOf(result, 'unpriced')[0].severity, 'critical');
});

test('an intro offer that ended is reported with its end date', async () => {
  const result = await scan(
    fakeAsc(
      account(
        app({
          groups: [{ id: 'g1', name: 'P', subs: [sub({ offers: pricesIn(ALL, { startDate: '2026-01-01', endDate: '2026-08-31', mode: 'FREE_TRIAL', duration: 'THREE_DAYS' }) })] }],
        }),
      ),
    ),
  );
  const [f] = findingsOf(result, 'offer-ended');
  assert.equal(f.severity, 'medium');
  assert.equal(f.title, 'Introductory offer ended on 2026-08-31');
  assert.match(f.detail, /3-day free trial/);
});

test('an intro offer missing in some sold territories is patchy; a scheduled one is not a finding', async () => {
  const result = await scan(
    fakeAsc(
      account(
        app({
          groups: [
            {
              id: 'g1',
              name: 'P',
              subs: [
                sub({ id: 's1', offers: pricesIn(without(ALL, 'GBR'), { duration: 'TWO_WEEKS' }) }),
                sub({ id: 's2', productId: 'b', offers: pricesIn(ALL, { startDate: '2026-10-15' }) }),
              ],
            },
          ],
        }),
      ),
    ),
  );
  const patchy = findingsOf(result, 'offer-patchy');
  assert.equal(patchy.length, 1);
  assert.equal(patchy[0].product.id, 's1');
  assert.deepEqual(patchy[0].data.missing, ['GBR']);
  assert.equal(findingsOf(result, 'offer-ended').length, 0);
});

test('missing metadata names its causes and does not double-report them', async () => {
  const result = await scan(
    fakeAsc(
      account(
        app({
          groups: [
            {
              id: 'g1',
              name: 'Premium',
              localizations: 0,
              subs: [sub({ state: 'MISSING_METADATA', screenshot: false, localizations: 0, prices: [], availability: null })],
            },
          ],
        }),
      ),
    ),
  );
  const all = leaks(result);
  assert.equal(all.length, 1, JSON.stringify(all.map((f) => f.id)));
  assert.equal(all[0].id, 'missing-metadata');
  assert.equal(all[0].severity, 'high');
  assert.deepEqual(all[0].data.causes, [
    'no localized display name and description',
    'no App Review screenshot',
    'no price',
    'not available in any territory',
    'its subscription group "Premium" has no localization',
  ]);
});

test('ready to submit is medium; removed by the developer is info and skips territory checks', async () => {
  const result = await scan(
    fakeAsc(
      account(
        app({
          groups: [{ id: 'g1', name: 'P', subs: [sub({ id: 's1', state: 'DEVELOPER_REMOVED_FROM_SALE', availability: { territories: [], newTerritories: false } })] }],
          iaps: [iap({ state: 'READY_TO_SUBMIT' })],
        }),
      ),
    ),
  );
  assert.deepEqual(
    findingsOf(result).map((f) => [f.id, f.severity]),
    [
      ['not-submitted', 'medium'],
      ['removed-by-you', 'info'],
    ],
  );
  assert.equal(result.summary.clean, 0, 'a product you took off sale is not reported as clean');
});

test('in-app purchases: no availability (404) and no price schedule (404) are caught', async () => {
  const result = await scan(
    fakeAsc(account(app({ iaps: [iap({ id: 'i1', availability: null }), iap({ id: 'i2', productId: 'b', schedule: false })] }))),
  );
  const byProduct = Object.fromEntries(leaks(result).map((f) => [f.product.id, f]));
  assert.equal(byProduct.i1.id, 'not-on-sale');
  assert.match(byProduct.i1.detail, /no availability set/);
  assert.equal(byProduct.i2.id, 'unpriced');
  assert.equal(byProduct.i2.severity, 'critical');
});

test('a read that fails is reported as unmeasured, never as a zero', async () => {
  const fake = fakeAsc(account(app({ groups: [{ id: 'g1', name: 'P', subs: [sub()] }] })), {
    fail: [[/\/v1\/subscriptionAvailabilities\/\w+\/availableTerritories$/, 403]],
  });
  const result = await scan(fake);
  assert.deepEqual(leaks(result), [], 'a 403 must not become "on sale in 0 territories"');
  assert.equal(result.summary.unmeasured, 1);
  assert.equal(result.apps[0].unmeasured[0].what, 'availability');
  assert.match(result.apps[0].unmeasured[0].error, /403 FORBIDDEN_ERROR/);
  assert.equal(result.apps[0].products[0].clean, false);
  assert.equal(exitCode(result), 2);
});

test('when app territories cannot be read, coverage checks stand down instead of guessing', async () => {
  const fake = fakeAsc(
    account(app({ groups: [{ id: 'g1', name: 'P', subs: [sub({ availability: { territories: without(ALL, 'USA'), newTerritories: true } })] }] })),
    { fail: [[/territoryAvailabilities$/, 500]] },
  );
  const result = await scan(fake);
  assert.equal(findingsOf(result, 'missing-territories').length, 0);
  assert.equal(result.apps[0].territories, null);
  assert.equal(result.apps[0].unmeasured[0].what, 'where the app is sold');
});

test('collections are read across every page', async () => {
  const subs = Array.from({ length: 12 }, (_, i) => sub({ id: `s${i}`, productId: `p${i}`, availability: { territories: [], newTerritories: true } }));
  const result = await scan(fakeAsc(account(app({ groups: [{ id: 'g1', name: 'P', subs }] })), { pageSize: 5 }));
  assert.equal(result.apps[0].products.length, 12);
  assert.equal(findingsOf(result, 'not-on-sale').length, 12);
});

test('an app available in 0 territories is itself critical and does not excuse its products', async () => {
  const result = await scan(
    fakeAsc(account(app({ territories: [], live: false, groups: [{ id: 'g1', name: 'P', subs: [sub(), sub({ id: 's2', productId: 'b', prices: pricesIn(without(ALL, 'USA')) })] }] }))),
  );
  const [appLevel] = findingsOf(result, 'app-not-available');
  assert.equal(appLevel.severity, 'critical');
  assert.equal(appLevel.product, null);
  assert.match(appLevel.detail, /cannot launch anywhere/);
  assert.deepEqual(findingsOf(result, 'unpriced').map((f) => f.data.unpriced), [['USA']], 'products are still judged on their own territories');
  assert.equal(result.apps[0].territories, 0);
  assert.equal(exitCode(result), 1);
});

test('products are not reported clean when the app territories could not be read', async () => {
  const result = await scan(fakeAsc(account(app({ groups: [{ id: 'g1', name: 'P', subs: [sub()] }] })), { fail: [[/territoryAvailabilities$/, 500]] }));
  assert.equal(result.apps[0].products[0].clean, false);
  assert.equal(result.summary.clean, 0);
});

test('a failed group-localization read only matters for products it would diagnose', async () => {
  const fail = [[/subscriptionGroupLocalizations$/, 403]];
  const healthy = await scan(fakeAsc(account(app({ groups: [{ id: 'g1', name: 'P', subs: [sub(), sub({ id: 's2', productId: 'b' })] }] })), { fail }));
  assert.equal(healthy.summary.unmeasured, 0);
  assert.equal(healthy.summary.clean, 2);
  assert.equal(exitCode(healthy), 0);
  const stuck = await scan(fakeAsc(account(app({ groups: [{ id: 'g1', name: 'P', subs: [sub({ state: 'MISSING_METADATA' })] }] })), { fail }));
  assert.deepEqual(stuck.apps[0].unmeasured.map((u) => u.what), ['group localizations']);
});

test('a diagnosis never claims parts look present when they could not be read', async () => {
  const result = await scan(
    fakeAsc(account(app({ groups: [{ id: 'g1', name: 'P', subs: [sub({ state: 'REJECTED' })] }] })), {
      fail: [[/subscriptionLocalizations$/, 403], [/appStoreReviewScreenshot$/, 403]],
    }),
  );
  const [f] = findingsOf(result, 'rejected');
  assert.doesNotMatch(f.detail, /look present/);
  assert.match(f.detail, /Could not check: localizations, review screenshot/);
  const clean = await scan(fakeAsc(account(app({ groups: [{ id: 'g1', name: 'P', subs: [sub({ state: 'REJECTED' })] }] }))));
  assert.match(findingsOf(clean, 'rejected')[0].detail, /all look present/);
});

test('--fail-on is inclusive: a finding exactly at the threshold fails', async () => {
  const medium = await scan(fakeAsc(account(app({ iaps: [iap({ state: 'READY_TO_SUBMIT' })] }))));
  assert.deepEqual(findingsOf(medium).map((f) => f.severity), ['medium']);
  assert.equal(exitCode(medium, 'medium'), 1);
  assert.equal(exitCode(medium, 'high'), 0);
  assert.equal(exitCode(medium, 'low'), 1);
  assert.equal(exitCode(medium, 'never'), 0);
  const inReview = await scan(fakeAsc(account(app({ iaps: [iap({ state: 'WAITING_FOR_REVIEW' })] }))));
  assert.equal(exitCode(inReview, 'low'), 0, 'info never fails a run');
});

test('new-territories-off is flagged only when the app itself auto-expands', async () => {
  const off = { territories: ALL, newTerritories: false };
  const on = await scan(fakeAsc(account(app({ groups: [{ id: 'g1', name: 'P', subs: [sub({ availability: off })] }] }))));
  assert.equal(findingsOf(on, 'new-territories-off')[0].severity, 'low');
  const appOff = await scan(fakeAsc(account(app({ newTerritories: false, groups: [{ id: 'g1', name: 'P', subs: [sub({ availability: off })] }] }))));
  assert.equal(findingsOf(appOff, 'new-territories-off').length, 0);
});
