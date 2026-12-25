// Renders a checkAccount() result as terminal text or JSON.
import { SEVERITIES } from './checks.js';

function palette(color) {
  const wrap = (code) => (s) => (color ? `\x1b[${code}m${s}\x1b[0m` : String(s));
  return {
    bold: wrap('1'),
    dim: wrap('2'),
    red: wrap('31'),
    boldRed: wrap('1;31'),
    yellow: wrap('33'),
    green: wrap('32'),
    cyan: wrap('36'),
    magenta: wrap('35'),
  };
}

const visible = (s) => s.replace(/\x1b\[[0-9;]*m/g, '').length;

function wrapText(text, width, indent) {
  const lines = [];
  let line = '';
  for (const word of text.split(/ +/)) {
    if (line && visible(line) + 1 + visible(word) > width) {
      lines.push(line);
      line = word;
    } else line = line ? `${line} ${word}` : word;
  }
  if (line) lines.push(line);
  return lines.map((l) => indent + l).join('\n');
}

const plural = (n, word, many = `${word}s`) => `${n} ${n === 1 ? word : many}`;

export function renderText(result, meta, { color = false, columns = 100 } = {}) {
  const c = palette(color);
  const width = Math.max(50, Math.min(columns, 110)) - 14;
  const badge = {
    critical: c.boldRed('✖ CRITICAL'),
    high: c.red('✖ HIGH    '),
    medium: c.yellow('▲ MEDIUM  '),
    low: c.dim('· LOW     '),
  };
  const out = [];
  const { summary } = result;

  out.push(`${c.bold('unsold')} ${c.dim(`${meta.version} · what App Store Connect is not selling`)}`);
  out.push(
    c.dim(
      `key ${meta.keyId} · ${plural(result.apps.length, 'app')} · ${plural(summary.products, 'product')} · ` +
        `${meta.requests} requests · ${meta.seconds.toFixed(1)}s`,
    ),
  );

  const pad = '              ';
  for (const app of result.apps) {
    const subs = app.products.filter((p) => p.kind === 'subscription').length;
    const iaps = app.products.length - subs;
    const parts = [];
    const where = app.territories === null ? 'territories unknown' : plural(app.territories, 'territory', 'territories');
    if (app.live === false) parts.push(`not on the App Store yet · set up for ${where}`);
    else parts.push(app.territories === null ? where : `sold in ${where}`);
    if (subs) parts.push(plural(subs, 'subscription'));
    if (iaps) parts.push(plural(iaps, 'one-time purchase'));
    if (!app.products.length) parts.push('no in-app products');
    out.push('');
    out.push(`${c.bold(app.name)}  ${c.dim(app.bundleId)}`);
    out.push(c.dim(parts.join(' · ')));

    // Identical problems on several products print once, with every product named.
    const groups = new Map();
    for (const f of app.findings.filter((x) => x.severity !== 'info')) {
      const key = [f.severity, f.id, f.title, f.detail, f.fix?.action].join('\u0000');
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(f);
    }
    for (const list of groups.values()) {
      const f = list[0];
      out.push('');
      if (!f.product) {
        out.push(`  ${badge[f.severity]}  ${c.bold(f.title)}`);
      } else if (list.length === 1) {
        out.push(`  ${badge[f.severity]}  ${c.bold(f.product.name)}  ${c.dim(f.product.productId)}`);
        out.push(`${pad}${f.title}`);
      } else {
        out.push(`  ${badge[f.severity]}  ${c.bold(`${f.title} (${list.length} products)`)}`);
        out.push(wrapText(list.map((x) => x.product.name).join(', '), width, pad));
      }
      out.push(c.dim(wrapText(f.detail, width, pad)));
      if (f.fix) {
        const text =
          list.length === 1 || !f.product
            ? `Fix: ${f.fix.where}: ${f.fix.action}.`
            : `Fix each: App Store Connect > Apps > ${app.name} > (product)${f.fix.section ? ` > ${f.fix.section}` : ''}: ${f.fix.action}.`;
        out.push(wrapText(text, width, pad));
      }
    }

    const infos = new Map();
    for (const f of app.findings.filter((x) => x.severity === 'info')) {
      if (!infos.has(f.title)) infos.set(f.title, []);
      infos.get(f.title).push(f.product.name);
    }
    if (infos.size) out.push('');
    for (const [title, names] of infos) out.push(c.cyan(wrapText(`○ ${title}: ${names.join(', ')}`, width + 12, '  ')));

    const clean = app.products.filter((p) => p.clean);
    if (clean.length) {
      if (!infos.size) out.push('');
      const everywhere = Boolean(app.territories) && clean.every((p) => p.availableIn === app.territories && p.pricedIn === app.territories);
      const label = everywhere
        ? `✓ ${clean.length} of ${app.products.length} available and priced in all ${plural(app.territories, 'territory', 'territories')}: `
        : `✓ ${clean.length} of ${app.products.length} clean: `;
      const names = clean
        .map((p) => {
          if (everywhere || p.availableIn === null) return p.name;
          return app.territories ? `${p.name} (${p.availableIn}/${app.territories})` : `${p.name} (in ${p.availableIn})`;
        })
        .join(', ');
      out.push(wrapText(c.green(label) + c.dim(names), width + 12, '  '));
    }
  }

  const unmeasured = result.apps.flatMap((a) => a.unmeasured);
  if (unmeasured.length) {
    out.push('');
    out.push(c.magenta(c.bold(`? Could not read ${plural(unmeasured.length, 'part')}. A missing finding there is not a pass:`)));
    for (const u of unmeasured) {
      out.push(c.magenta(`  ${u.app}${u.product ? ` > ${u.product}` : ''}: ${u.what} (${u.error})`));
    }
  }

  out.push('');
  const counts = SEVERITIES.filter((s) => s !== 'info').map((s) => `${summary[s]} ${s}`).join(' · ');
  const leakCount = summary.critical + summary.high + summary.medium + summary.low;
  const headline =
    leakCount === 0 && unmeasured.length
      ? c.magenta(c.bold('Incomplete scan: no issues in the parts that could be read.'))
      : leakCount === 0
      ? c.green(c.bold(`No revenue leaks in ${plural(summary.products, 'product')}.`))
      : c.bold(`${plural(leakCount, 'issue')} across ${plural(result.apps.filter((a) => a.findings.some((f) => f.severity !== 'info')).length, 'app')}.`);
  out.push(`${headline}  ${c.dim(counts)}`);
  return `${out.join('\n')}\n`;
}

export function renderJson(result, meta) {
  return `${JSON.stringify({ tool: 'unsold', ...meta, ...result }, null, 2)}\n`;
}
