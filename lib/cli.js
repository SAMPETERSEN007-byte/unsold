import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { ConfigError, defaultKeyDirs, resolveCredentials } from './auth.js';
import { ApiError, createClient } from './client.js';
import { collectApp, listApps, selectApps } from './collect.js';
import { SEVERITIES, checkAccount, exitCode } from './checks.js';
import { renderJson, renderText } from './report.js';

export const VERSION = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version;

const HELP = `unsold ${VERSION}
Find the subscriptions and in-app purchases App Store Connect is not actually selling.
Read-only: it only sends GET requests, and your key never leaves this machine.

Usage
  npx github:SAMPETERSEN007-byte/unsold [options]

Credentials (flags, then environment, then AuthKey_<ID>.p8 in ./private_keys,
~/private_keys, ~/.private_keys or ~/.appstoreconnect/private_keys)
  --key <path>         .p8 file                            ASC_KEY_PATH
  --key-id <id>        key ID                              ASC_KEY_ID
  --issuer-id <uuid>   issuer ID (team keys only)          ASC_ISSUER_ID
                       .p8 contents, raw or base64 (CI)    ASC_PRIVATE_KEY

Options
  --app <id|bundle|name>   only these apps (repeatable)
  --json                   machine-readable output
  --fail-on <level>        exit 1 at this severity or worse: ${SEVERITIES.filter((s) => s !== 'info').join(', ')}, never (default high)
  --concurrency <n>        parallel requests (default 4)
  --no-color               plain text
  -h, --help
  -v, --version

Exit codes: 0 clean · 1 issues at --fail-on or worse · 2 incomplete scan or error (1 wins if both)
`;

function apiHelp(e) {
  if (e.status === 401) {
    return 'App Store Connect rejected the token (401). Check the key ID and issuer ID: team keys need --issuer-id, individual keys must not have one. A revoked key also returns 401, and so does a clock that is far off.';
  }
  if (e.status === 403) return `This key's role cannot read that (403: ${e.detail || e.code}). A key with the App Manager or Admin role can read everything unsold checks.`;
  if (e.code === 'NETWORK_ERROR') return `Could not reach api.appstoreconnect.apple.com (${e.detail}).`;
  return `App Store Connect error: ${e.message}`;
}

export async function main(argv, io = {}) {
  const {
    env = process.env,
    stdout = process.stdout,
    stderr = process.stderr,
    fetchImpl = globalThis.fetch,
    now = () => new Date(),
    keyDirs = defaultKeyDirs(),
    clientOptions = {},
  } = io;
  const say = (s) => stderr.write(`${s}\n`);

  let opts;
  try {
    opts = parseArgs({
      args: argv,
      options: {
        key: { type: 'string' },
        'key-id': { type: 'string' },
        'issuer-id': { type: 'string' },
        app: { type: 'string', multiple: true },
        json: { type: 'boolean', default: false },
        'fail-on': { type: 'string', default: 'high' },
        concurrency: { type: 'string', default: '4' },
        'no-color': { type: 'boolean', default: false },
        help: { type: 'boolean', short: 'h', default: false },
        version: { type: 'boolean', short: 'v', default: false },
      },
      strict: true,
      allowPositionals: false,
    }).values;
  } catch (e) {
    say(`${e.message}\nRun unsold --help for usage.`);
    return 2;
  }
  if (opts.help) {
    stdout.write(HELP);
    return 0;
  }
  if (opts.version) {
    stdout.write(`${VERSION}\n`);
    return 0;
  }
  const failOn = opts['fail-on'];
  if (![...SEVERITIES.filter((s) => s !== 'info'), 'never'].includes(failOn)) {
    say(`--fail-on must be one of: critical, high, medium, low, never (got "${failOn}")`);
    return 2;
  }
  const concurrency = Number(opts.concurrency);
  if (!Number.isInteger(concurrency) || concurrency < 1 || concurrency > 16) {
    say('--concurrency must be a whole number from 1 to 16');
    return 2;
  }

  let credentials;
  try {
    credentials = resolveCredentials({ keyId: opts['key-id'], issuerId: opts['issuer-id'], keyPath: opts.key }, env, keyDirs);
  } catch (e) {
    if (e instanceof ConfigError) {
      say(e.message);
      return 2;
    }
    throw e;
  }

  const interactive = Boolean(stderr.isTTY) && !opts.json;
  const progress = (s) => interactive && stderr.write(`\r\x1b[2K${s}`);
  const started = Date.now();
  const client = createClient({ credentials, fetchImpl, concurrency, ...clientOptions });
  const today = now().toISOString().slice(0, 10);

  let result;
  try {
    progress('Listing apps…');
    const all = await listApps(client);
    if (all.length === 0) {
      progress('');
      say('This key can see no apps, so nothing was checked.');
      return 2;
    }
    const apps = selectApps(all, opts.app);
    // One mistyped --app must not pass because another one matched.
    const unmatched = (opts.app ?? []).filter((f) => selectApps(all, [f]).length === 0);
    if (unmatched.length) {
      progress('');
      say(`No app matches ${unmatched.map((a) => `"${a}"`).join(', ')}. This key can see:\n${all.map((a) => `  ${a.name}  ${a.bundleId}  ${a.id}`).join('\n')}`);
      return 2;
    }
    let done = 0;
    progress(`Scanning ${apps.length} app${apps.length === 1 ? '' : 's'}…`);
    const snapshots = await Promise.all(
      apps.map(async (app) => {
        const snapshot = await collectApp(client, app, today);
        progress(`Scanned ${++done}/${apps.length} apps · ${client.stats.requests} requests`);
        return snapshot;
      }),
    );
    progress('');
    result = checkAccount(snapshots, { today });
  } catch (e) {
    progress('');
    if (e instanceof ApiError) {
      say(apiHelp(e));
      return 2;
    }
    throw e;
  }

  const meta = {
    version: VERSION,
    scannedAt: now().toISOString(),
    keyId: credentials.keyId,
    requests: client.stats.requests,
    retries: client.stats.retries,
    seconds: (Date.now() - started) / 1000,
    failOn,
  };
  const color = !opts['no-color'] && !env.NO_COLOR && Boolean(stdout.isTTY);
  stdout.write(opts.json ? renderJson(result, meta) : renderText(result, meta, { color, columns: stdout.columns || 100 }));
  return exitCode(result, failOn);
}
