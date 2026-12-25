// Pure checks: snapshot in, findings out. No I/O, so every rule is testable against fixtures.

export const SEVERITIES = ['critical', 'high', 'medium', 'low', 'info'];
export const rank = (severity) => SEVERITIES.indexOf(severity);

// Listed first when naming missing territories; no revenue share is claimed for them.
const MAJOR = ['USA', 'JPN', 'GBR', 'DEU', 'CAN', 'AUS', 'FRA', 'KOR', 'CHN', 'TWN', 'ITA', 'ESP', 'NLD', 'CHE', 'BRA', 'MEX', 'SWE', 'HKG', 'SGP', 'IND'];

// States where Apple's "Missing Metadata" / rejection gives no reason, so the parts are read to name one.
export const DIAGNOSE_STATES = new Set(['MISSING_METADATA', 'REJECTED', 'DEVELOPER_ACTION_NEEDED']);

const IN_REVIEW = new Set(['WAITING_FOR_REVIEW', 'IN_REVIEW', 'PENDING_BINARY_APPROVAL', 'WAITING_FOR_UPLOAD', 'PROCESSING_CONTENT']);

const DURATIONS = {
  THREE_DAYS: '3-day',
  ONE_WEEK: '1-week',
  TWO_WEEKS: '2-week',
  ONE_MONTH: '1-month',
  TWO_MONTHS: '2-month',
  THREE_MONTHS: '3-month',
  SIX_MONTHS: '6-month',
  ONE_YEAR: '1-year',
};

export function describeOffer(offer) {
  const length = DURATIONS[offer?.duration] ?? '';
  if (offer?.mode === 'FREE_TRIAL') return `${length ? `${length} ` : ''}free trial`;
  if (offer?.mode === 'PAY_AS_YOU_GO') return 'pay-as-you-go introductory price';
  if (offer?.mode === 'PAY_UP_FRONT') return 'pay-up-front introductory price';
  return 'introductory offer';
}

export function formatTerritories(codes, max = 10) {
  const sorted = [...codes].sort((a, b) => {
    const ia = MAJOR.indexOf(a);
    const ib = MAJOR.indexOf(b);
    if (ia !== -1 || ib !== -1) return (ia === -1 ? 99 : ia) - (ib === -1 ? 99 : ib);
    return a.localeCompare(b);
  });
  const shown = sorted.slice(0, max).join(', ');
  return sorted.length > max ? `${shown} +${sorted.length - max} more` : shown;
}

const minus = (a, b) => {
  const drop = new Set(b);
  return a.filter((x) => !drop.has(x));
};
const both = (a, b) => {
  const keep = new Set(b);
  return a.filter((x) => keep.has(x));
};

function diagnose(p, groupLocalizations) {
  const causes = [];
  if (p.localizations.ok && p.localizations.value === 0) causes.push('no localized display name and description');
  if (p.screenshot.ok && p.screenshot.value === false) causes.push('no App Review screenshot');
  if (p.priced.ok && p.priced.value.length === 0) causes.push('no price');
  if (p.availability.ok && !(p.availability.value?.territories.length > 0)) causes.push('not available in any territory');
  if (groupLocalizations?.ok && groupLocalizations.value === 0) causes.push(`its subscription group "${p.group}" has no localization`);
  return causes;
}

function checkProduct(p, ctx) {
  const { app, appTerritories, appNewTerritories, groupLocalizations, today } = ctx;
  const findings = [];
  const unmeasured = [];
  const where = p.kind === 'subscription' ? `Subscriptions > ${p.group} > ${p.name}` : `In-App Purchases > ${p.name}`;
  const asc = (section) => `App Store Connect > Apps > ${app.name} > ${where}${section ? ` > ${section}` : ''}`;
  const fix = (section, action) => ({ where: asc(section), section: section ?? null, action });
  const add = (id, severity, title, detail, fix, data = {}) =>
    findings.push({
      id,
      severity,
      app: { id: app.id, name: app.name, bundleId: app.bundleId },
      product: { kind: p.kind, id: p.id, name: p.name, productId: p.productId, group: p.group, state: p.state },
      title,
      detail,
      fix,
      data,
    });

  const reads = [
    ['availability', p.availability],
    ['prices', p.priced],
    ['introductory offers', p.offers],
    ['localizations', p.localizations],
    ['review screenshot', p.screenshot],
  ];
  // The group's localizations are read once and only used to diagnose a stuck product.
  if (p.kind === 'subscription' && DIAGNOSE_STATES.has(p.state)) reads.push(['group localizations', groupLocalizations]);
  for (const [what, m] of reads) {
    if (m && !m.ok) unmeasured.push({ app: app.name, product: p.name, productId: p.productId, what, error: m.error });
  }

  // 1. Review state.
  const causes = diagnose(p, p.kind === 'subscription' ? groupLocalizations : null);
  const unread = unmeasured.map((u) => u.what);
  const because = [
    causes.length ? `Cause: ${causes.join('; ')}.` : '',
    unread.length ? `Could not check: ${unread.join(', ')} (see "Could not read" below).` : '',
    !causes.length && !unread.length
      ? 'App Store Connect does not say which part; localization, review screenshot, price and availability all look present.'
      : '',
  ]
    .filter(Boolean)
    .join(' ');
  switch (p.state) {
    case 'DEVELOPER_REMOVED_FROM_SALE':
      add('removed-by-you', 'info', 'Removed from sale by you', 'Territory checks skipped.', fix('Availability', 'put it back on sale if you meant to sell it'));
      return { findings, unmeasured };
    case 'REMOVED_FROM_SALE':
      add('removed-by-apple', 'critical', 'Removed from sale by Apple', 'Nobody can buy it anywhere.', fix(null, "read Apple's message, fix the issue, and resubmit it"));
      return { findings, unmeasured };
    case 'REJECTED':
      add('rejected', 'critical', 'Rejected by App Review, so nobody can buy it', because, fix(null, 'read the rejection note, fix it, and resubmit'), { causes });
      break;
    case 'DEVELOPER_ACTION_NEEDED':
      add('action-needed', 'critical', 'App Review needs changes before this can be sold', because, fix(null, "read the reviewer's note, fix it, and resubmit"), { causes });
      break;
    case 'MISSING_METADATA':
      add('missing-metadata', 'high', 'Missing metadata, so it cannot be submitted or sold', because, fix(null, 'fill in the missing parts, then submit it'), { causes });
      break;
    case 'READY_TO_SUBMIT':
      add(
        'not-submitted',
        'medium',
        'Not submitted to App Review',
        'Nobody can buy it until it is approved. An app\'s first in-app purchases must ship with an app version: add them under "In-App Purchases and Subscriptions" on the version page before you submit it.',
        fix(null, 'submit it, or attach it to your next app version'),
      );
      break;
    default:
      if (IN_REVIEW.has(p.state)) add('in-review', 'info', 'In App Review', 'Not sellable until approved.', null);
  }
  const draft = p.state === 'MISSING_METADATA'; // its availability and price gaps are already named as causes

  // 2. Territory availability.
  const av = p.availability.ok ? p.availability.value : undefined;
  const productTerritories = av?.territories ?? [];
  const sellable = appTerritories ? both(productTerritories, appTerritories) : productTerritories;
  if (p.availability.ok) {
    if (sellable.length === 0) {
      if (!draft) {
        const pricedCount = p.priced.ok ? p.priced.value.length : 0;
        const looksFine =
          av?.newTerritories && pricedCount > 0
            ? ` It has prices in ${pricedCount} territories and "available in new territories" is on, so everything else in App Store Connect looks configured.`
            : '';
        add(
          'not-on-sale',
          'critical',
          `On sale in 0${appTerritories ? ` of ${appTerritories.length}` : ''} territories`,
          `${productTerritories.length ? 'It is only available where the app is not sold' : av ? 'Its availability lists no territories' : 'It has no availability set'}, so StoreKit returns no product and the buy button does nothing.${looksFine}`,
          fix('Availability', `select every country or region where ${app.name} is sold`),
          { availableIn: 0, appTerritories: appTerritories?.length ?? null },
        );
      }
    } else if (appTerritories?.length) {
      const missing = minus(appTerritories, productTerritories);
      if (missing.length) {
        const severity = missing.includes('USA') || missing.length * 2 >= appTerritories.length ? 'high' : 'medium';
        add(
          'missing-territories',
          severity,
          `Not on sale in ${missing.length} of ${appTerritories.length} territories where the app is sold`,
          `Missing: ${formatTerritories(missing)}. People there can download the app but cannot buy this.`,
          fix('Availability', 'add the missing countries or regions'),
          { missing },
        );
      }
    }
    if (av && av.newTerritories === false && appNewTerritories === true) {
      add(
        'new-territories-off',
        'low',
        'Will not go on sale in new App Store territories',
        'The app launches in new territories automatically; this product does not, so it will be missing wherever Apple opens a new storefront.',
        fix('Availability', 'turn on availability in new countries or regions'),
      );
    }
  }

  // 3. Prices where it is on sale.
  if (p.availability.ok && p.priced.ok && sellable.length) {
    const unpriced = minus(sellable, p.priced.value);
    const all = unpriced.length === sellable.length;
    if (unpriced.length && !(all && draft)) {
      add(
        'unpriced',
        all ? 'critical' : 'high',
        all ? 'No price anywhere it is on sale' : `No price in ${unpriced.length} of ${sellable.length} territories where it is on sale`,
        `Unpriced: ${formatTerritories(unpriced)}. A product without a price cannot be bought there.`,
        fix(p.kind === 'subscription' ? 'Subscription Prices' : 'Price Schedule', 'set a price for these territories'),
        { unpriced },
      );
    }
  }

  // 4. Introductory offers (subscriptions).
  if (p.kind === 'subscription' && p.offers.ok && p.offers.value?.length && p.priced.ok && p.availability.ok) {
    const offers = p.offers.value;
    const active = offers.filter((o) => (!o.startDate || o.startDate <= today) && (!o.endDate || o.endDate >= today));
    if (active.length === 0) {
      const ended = offers.filter((o) => o.endDate && o.endDate < today).sort((a, b) => a.endDate.localeCompare(b.endDate));
      if (ended.length) {
        const last = ended[ended.length - 1];
        add(
          'offer-ended',
          'medium',
          `Introductory offer ended on ${last.endDate}`,
          `New subscribers no longer get the ${describeOffer(last)}. Paywall copy that promises it is wrong unless it reads the offer from StoreKit.`,
          fix('Subscription Prices > Introductory Offers', 'set up a new offer, or change the paywall copy'),
          { endedOn: last.endDate },
        );
      }
    } else {
      const eligible = both(sellable, p.priced.value);
      const covered = new Set(active.map((o) => o.territory).filter(Boolean));
      const missing = eligible.filter((t) => !covered.has(t));
      if (covered.size && missing.length) {
        add(
          'offer-patchy',
          'medium',
          `Introductory offer missing in ${missing.length} of ${eligible.length} territories where it is sold`,
          `No ${describeOffer(active[0])} in: ${formatTerritories(missing)}. Paywall copy that promises one is wrong there unless it reads the offer from StoreKit.`,
          fix('Subscription Prices > Introductory Offers', 'add those territories, if the gap is not deliberate'),
          { missing },
        );
      }
    }
  }

  return { findings, unmeasured };
}

/** Findings for one collected app. */
export function checkApp(app, { today }) {
  const findings = [];
  const unmeasured = [];
  const products = [];
  const note = (what, m) => unmeasured.push({ app: app.name, product: null, productId: null, what, error: m.error });

  const measuredTerritories = app.territories.ok ? app.territories.value.territories : null;
  // Products are compared against where the app sells. When the app sells nowhere, that comparison
  // would excuse every product, so the app gets its own finding and products are judged on their own.
  const appTerritories = measuredTerritories?.length ? measuredTerritories : null;
  const appNewTerritories = app.territories.ok ? app.territories.value.newTerritories : null;
  const scope = (list) => (appTerritories ? both(list, appTerritories) : list);
  if (!app.territories.ok) note('where the app is sold', app.territories);
  if (measuredTerritories && measuredTerritories.length === 0) {
    const unreleased = app.live?.ok && app.live.value === false;
    findings.push({
      id: 'app-not-available',
      severity: 'critical',
      app: { id: app.id, name: app.name, bundleId: app.bundleId },
      product: null,
      title: 'The app is available in 0 territories',
      detail: unreleased
        ? 'No country or region is selected for the app, so it cannot launch anywhere and nothing in it can be bought.'
        : 'The app is not available in any country or region, so nothing in it can be bought.',
      fix: {
        where: `App Store Connect > Apps > ${app.name} > Pricing and Availability`,
        section: null,
        action: 'choose the countries or regions where it should be sold',
      },
      data: {},
    });
  }
  if (app.live && !app.live.ok) note('whether the app is live', app.live);

  const run = (p, groupLocalizations) => {
    const r = checkProduct(p, { app, appTerritories, appNewTerritories, groupLocalizations, today });
    findings.push(...r.findings);
    unmeasured.push(...r.unmeasured);
    const leaks = r.findings.filter((f) => f.severity !== 'info');
    products.push({
      kind: p.kind,
      id: p.id,
      name: p.name,
      productId: p.productId,
      state: p.state,
      detail: p.detail,
      group: p.group,
      // Counted only where the app itself is sold; a product listed elsewhere sells nothing there.
      availableIn: p.availability.ok ? scope(p.availability.value?.territories ?? []).length : null,
      pricedIn: p.priced.ok ? scope(p.priced.value).length : null,
      clean: leaks.length === 0 && !IN_REVIEW.has(p.state) && p.state !== 'DEVELOPER_REMOVED_FROM_SALE' && !r.unmeasured.length && app.territories.ok,
    });
  };

  if (app.groups.ok) {
    for (const g of app.groups.value) {
      if (!g.subscriptions.ok) note(`subscriptions in group "${g.name}"`, g.subscriptions);
      else for (const s of g.subscriptions.value) run(s, g.localizations);
    }
  } else note('subscription groups', app.groups);
  if (app.iaps.ok) for (const i of app.iaps.value) run(i, null);
  else note('in-app purchases', app.iaps);

  findings.sort((a, b) => rank(a.severity) - rank(b.severity));
  return {
    id: app.id,
    name: app.name,
    bundleId: app.bundleId,
    territories: measuredTerritories?.length ?? null,
    live: app.live?.ok ? app.live.value : null,
    products,
    findings,
    unmeasured,
  };
}

export function checkAccount(apps, { today }) {
  const results = apps.map((a) => checkApp(a, { today }));
  const summary = Object.fromEntries(SEVERITIES.map((s) => [s, 0]));
  for (const r of results) for (const f of r.findings) summary[f.severity]++;
  summary.products = results.reduce((n, r) => n + r.products.length, 0);
  summary.clean = results.reduce((n, r) => n + r.products.filter((p) => p.clean).length, 0);
  summary.unmeasured = results.reduce((n, r) => n + r.unmeasured.length, 0);
  return { apps: results, summary };
}

/** 0 = clean, 1 = findings at or above the threshold, 2 = some reads failed (the scan is incomplete). */
export function exitCode(result, failOn = 'high') {
  if (failOn !== 'never') {
    const limit = rank(failOn);
    if (result.apps.some((a) => a.findings.some((f) => f.severity !== 'info' && rank(f.severity) <= limit))) return 1;
  }
  return result.summary.unmeasured > 0 ? 2 : 0;
}
