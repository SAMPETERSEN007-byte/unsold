import { test } from 'node:test';
import assert from 'node:assert/strict';
import { main } from '../lib/cli.js';
import { ALL, app, fakeAsc, sub, without } from './fake-asc.js';
import { keyDir } from './helpers.js';

function sink() {
  const s = { text: '', write: (x) => ((s.text += x), true), isTTY: false };
  return s;
}

const broken = { apps: [app({ name: 'Mindful', bundleId: 'com.m', groups: [{ id: 'g1', name: 'Plus', subs: [sub({ name: 'Plus Annual', availability: { territories: [], newTerritories: true } })] }] }), app({ id: '200', name: 'Other', bundleId: 'com.o' })] };

async function run(args, { account = broken, keys = keyDir(), fail } = {}) {
  const stdout = sink();
  const stderr = sink();
  const fake = fakeAsc(account, { fail });
  const code = await main(args, {
    env: {},
    stdout,
    stderr,
    fetchImpl: fake.fetch,
    keyDirs: [keys],
    now: () => new Date('2026-09-27T12:00:00Z'),
    clientOptions: { sleep: async () => {} },
  });
  return { code, out: stdout.text, err: stderr.text, calls: fake.calls };
}

test('text report names the leak, the reason, and the fix, and exits 1', async () => {
  const { code, out } = await run(['--issuer-id', 'iss']);
  assert.equal(code, 1);
  assert.match(out, /Mindful {2}com\.m/);
  assert.match(out, /✖ CRITICAL {2}Plus Annual/);
  assert.match(out, /On sale in 0 of 175 territories/);
  const flat = out.replace(/\s+/g, ' ');
  assert.match(flat, /Fix: App Store Connect > Apps > Mindful > Subscriptions > Plus > Plus Annual > Availability/);
  assert.match(out, /1 issue across 1 app\./);
  assert.doesNotMatch(out, /\x1b\[/, 'no color codes when stdout is not a terminal');
});

test('--json is parseable and carries findings and meta', async () => {
  const { code, out } = await run(['--json', '--issuer-id', 'iss']);
  assert.equal(code, 1);
  const json = JSON.parse(out);
  assert.equal(json.tool, 'unsold');
  assert.equal(json.keyId, 'TESTKEY123');
  assert.equal(json.summary.critical, 1);
  assert.equal(json.apps[0].findings[0].id, 'not-on-sale');
  assert.ok(json.requests > 0);
});

test('--fail-on never exits 0 even with findings; --app filters', async () => {
  assert.equal((await run(['--fail-on', 'never'])).code, 0);
  const only = await run(['--app', 'com.o']);
  assert.equal(only.code, 0);
  assert.match(only.out, /No revenue leaks in 0 products/);
  assert.doesNotMatch(only.out, /Mindful/);
  assert.ok(!only.calls.some((c) => c.startsWith('/v1/apps/100/')), 'filtered apps are not scanned');
});

test('an --app that matches nothing lists what the key can see', async () => {
  const { code, err } = await run(['--app', 'nope']);
  assert.equal(code, 2);
  assert.match(err, /No app matches "nope"/);
  assert.match(err, /Mindful {2}com\.m {2}100/);
});

test('a clean account exits 0 with a clear headline', async () => {
  const { code, out } = await run([], { account: { apps: [app({ territories: without(ALL, 'CHN'), groups: [{ id: 'g', name: 'P', subs: [sub()] }] })] } });
  assert.equal(code, 0);
  assert.match(out, /No revenue leaks in 1 product\./);
  assert.match(out, /✓ 1 of 1 available and priced in all 174 territories/);
});

test('bad input and missing keys exit 2 with guidance', async () => {
  assert.equal((await run(['--bogus'])).code, 2);
  const failOn = await run(['--fail-on', 'loud']);
  assert.equal(failOn.code, 2);
  assert.match(failOn.err, /--fail-on must be one of/);
  const nokey = await run([], { keys: '/nonexistent' });
  assert.equal(nokey.code, 2);
  assert.match(nokey.err, /No App Store Connect API key found/);
});

test('a 401 on the first call explains the likely causes', async () => {
  const { code, err } = await run([], { fail: [[/^\/v1\/apps$/, 401]] });
  assert.equal(code, 2);
  assert.match(err, /rejected the token \(401\)/);
});

test('an incomplete scan says so and exits 2', async () => {
  const { code, out } = await run(['--app', 'com.o'], {
    account: { apps: [app({ id: '200', bundleId: 'com.o', groups: [{ id: 'g', name: 'P', subs: [sub()] }] })] },
    fail: [[/\/prices$/, 403]],
  });
  assert.equal(code, 2);
  assert.match(out, /Could not read 1 part\. A missing finding there is not a pass/);
  assert.match(out, /Incomplete scan/);
  assert.doesNotMatch(out, /No revenue leaks/);
});

test('the same problem on several products prints once, naming each product', async () => {
  const zero = { territories: [], newTerritories: true };
  const subs = ['Plus Annual', 'Plus Monthly', 'Pro Annual'].map((name, i) => sub({ id: `s${i}`, name, productId: `com.m.${i}`, availability: zero }));
  const { out } = await run([], { account: { apps: [app({ name: 'Mindful', territories: without(ALL, 'CHN'), groups: [{ id: 'g', name: 'Plus', subs }] })] } });
  const flat = out.replace(/\s+/g, ' ');
  assert.equal(out.match(/CRITICAL/g).length, 1);
  assert.match(flat, /On sale in 0 of 174 territories \(3 products\) Plus Annual, Plus Monthly, Pro Annual /);
  assert.match(flat, /Fix each: App Store Connect > Apps > Mindful > \(product\) > Availability: select every country or region where Mindful is sold\./);
  assert.match(flat, /3 issues across 1 app\./);
});

test('an app that has never been released says so instead of claiming it is sold', async () => {
  const { out } = await run([], { account: { apps: [app({ live: false, groups: [{ id: 'g', name: 'P', subs: [sub()] }] })] } });
  assert.match(out, /not on the App Store yet · set up for 175 territories · 1 subscription/);
  const live = await run([], { account: { apps: [app({ territories: without(ALL, 'CHN'), groups: [{ id: 'g', name: 'P', subs: [sub()] }] })] } });
  assert.match(live.out, /sold in 174 territories/);
  assert.match(live.out, /✓ 1 of 1 available and priced in all 174 territories: Pro Monthly/, 'coverage counts only where the app sells');
});

test('an app with no territories prints an app-level finding', async () => {
  const { code, out } = await run([], { account: { apps: [app({ name: 'Ghost', territories: [], groups: [{ id: 'g', name: 'P', subs: [sub()] }] })] } });
  assert.equal(code, 1);
  const flat = out.replace(/\s+/g, ' ');
  assert.match(flat, /✖ CRITICAL The app is available in 0 territories The app is not available in any country or region/);
  assert.match(flat, /Fix: App Store Connect > Apps > Ghost > Pricing and Availability: choose the countries or regions/);
  assert.match(flat, /✓ 1 of 1 clean: Pro Monthly \(in 175\)/);
});

test('--help and --version', async () => {
  const help = await run(['--help']);
  assert.equal(help.code, 0);
  assert.match(help.out, /Read-only/);
  assert.match((await run(['-v'])).out, /^\d+\.\d+\.\d+\n$/);
});

test('one mistyped --app fails even when another matches', async () => {
  const { code, err } = await run(['--app', 'com.o', '--app', 'Mindfull']);
  assert.equal(code, 2);
  assert.match(err, /No app matches "Mindfull"/);
});

test('a key that sees no apps exits 2', async () => {
  const { code, err } = await run([], { account: { apps: [] } });
  assert.equal(code, 2);
  assert.match(err, /can see no apps/);
});

test('a product in review is not counted as on sale', async () => {
  const { code, out } = await run([], { account: { apps: [app({ groups: [{ id: 'g', name: 'P', subs: [sub({ state: 'WAITING_FOR_REVIEW' })] }] })] } });
  assert.equal(code, 0);
  assert.match(out, /In App Review: Pro Monthly/);
  assert.doesNotMatch(out, /available and priced/);
});

test('a product sold only where the app is not is on sale nowhere', async () => {
  const s = sub({ availability: { territories: ['CHN'], newTerritories: true } });
  const { code, out } = await run([], { account: { apps: [app({ territories: without(ALL, 'CHN'), groups: [{ id: 'g', name: 'P', subs: [s] }] })] } });
  assert.equal(code, 1);
  assert.match(out, /CRITICAL/);
  assert.match(out, /On sale in 0 of 174 territories/);
  assert.match(out.replace(/\s+/g, ' '), /only available where the app is not sold/);
});
