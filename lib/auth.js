// App Store Connect API credentials: key discovery and ES256 token signing.
// The private key is read locally and used only to sign tokens; it is never sent anywhere or printed.
import { readFileSync, readdirSync } from 'node:fs';
import { createPrivateKey, sign } from 'node:crypto';
import { homedir } from 'node:os';
import { basename, join } from 'node:path';

const KEY_FILE = /^AuthKey_([A-Z0-9]+)\.p8$/;

// The same folders altool and Transporter search for AuthKey_<id>.p8.
export function defaultKeyDirs() {
  return [
    join(process.cwd(), 'private_keys'),
    join(homedir(), 'private_keys'),
    join(homedir(), '.private_keys'),
    join(homedir(), '.appstoreconnect', 'private_keys'),
  ];
}

export class ConfigError extends Error {}

export function discoverKeys(dirs = defaultKeyDirs()) {
  const found = [];
  for (const dir of dirs) {
    let names;
    try {
      names = readdirSync(dir);
    } catch {
      continue;
    }
    for (const name of names.sort()) {
      const m = KEY_FILE.exec(name);
      if (m) found.push({ keyId: m[1], path: join(dir, name) });
    }
  }
  return found;
}

function parsePrivateKey(text, source) {
  let pem = text.trim();
  // CI secrets often hold the .p8 base64-encoded or with literal "\n" sequences.
  if (!pem.includes('BEGIN')) pem = Buffer.from(pem, 'base64').toString('utf8');
  pem = pem.replace(/\\n/g, '\n');
  let key;
  try {
    key = createPrivateKey(pem);
  } catch {
    throw new ConfigError(`Could not parse the private key from ${source}. Expected the .p8 file App Store Connect gave you.`);
  }
  if (key.asymmetricKeyType !== 'ec') {
    throw new ConfigError(`The key from ${source} is not an App Store Connect key (expected an EC P-256 .p8).`);
  }
  return key;
}

/**
 * Resolve credentials from flags, then environment, then key-file discovery.
 * @param {{keyId?: string, issuerId?: string, keyPath?: string, privateKey?: string}} opts
 */
export function resolveCredentials(opts = {}, env = process.env, dirs = defaultKeyDirs()) {
  let keyId = opts.keyId || env.ASC_KEY_ID || undefined;
  const issuerId = opts.issuerId || env.ASC_ISSUER_ID || null;
  let keyPath = opts.keyPath || env.ASC_KEY_PATH || undefined;
  const inline = opts.privateKey || (opts.keyPath ? undefined : env.ASC_PRIVATE_KEY) || undefined; // --key wins

  if (!inline && !keyPath) {
    const found = discoverKeys(dirs);
    const matching = keyId ? found.filter((k) => k.keyId === keyId) : found;
    const unique = [...new Map(matching.map((k) => [k.keyId, k])).values()];
    if (unique.length === 0) {
      throw new ConfigError(
        keyId
          ? `No AuthKey_${keyId}.p8 found. Looked in:\n  ${dirs.join('\n  ')}\nPass --key <path> or set ASC_KEY_PATH.`
          : `No App Store Connect API key found. Looked for AuthKey_<KEYID>.p8 in:\n  ${dirs.join('\n  ')}\n` +
            'Create one in App Store Connect > Users and Access > Integrations, then pass --key <path> or set ASC_KEY_PATH.',
      );
    }
    if (unique.length > 1) {
      throw new ConfigError(`Found ${unique.length} API keys (${unique.map((k) => k.keyId).join(', ')}). Choose one with --key-id.`);
    }
    keyId = unique[0].keyId;
    keyPath = unique[0].path;
  }

  if (keyPath && !keyId) {
    const m = KEY_FILE.exec(basename(keyPath));
    if (m) keyId = m[1];
  }
  if (!keyId) throw new ConfigError('Missing the API key ID. Pass --key-id or set ASC_KEY_ID.');

  let text;
  if (inline) {
    text = inline;
  } else {
    try {
      text = readFileSync(keyPath, 'utf8');
    } catch (e) {
      throw new ConfigError(`Could not read ${keyPath}: ${e.code || e.message}`);
    }
  }
  const source = inline ? 'ASC_PRIVATE_KEY' : keyPath;
  return { keyId, issuerId, key: parsePrivateKey(text, source), source };
}

const b64url = (value) => Buffer.from(typeof value === 'string' ? value : JSON.stringify(value)).toString('base64url');

// Apple rejects tokens that live longer than 20 minutes; iat is backdated slightly for clock skew.
export const TOKEN_LIFETIME_S = 19 * 60;

export function makeToken({ keyId, issuerId, key }, nowSeconds = Math.floor(Date.now() / 1000)) {
  const iat = nowSeconds - 30;
  const payload = { iat, exp: iat + TOKEN_LIFETIME_S, aud: 'appstoreconnect-v1' };
  // Team keys carry the issuer ID; individual keys identify themselves with sub: "user" instead.
  if (issuerId) payload.iss = issuerId;
  else payload.sub = 'user';
  const input = `${b64url({ alg: 'ES256', kid: keyId, typ: 'JWT' })}.${b64url(payload)}`;
  const signature = sign('sha256', Buffer.from(input), { key, dsaEncoding: 'ieee-p1363' });
  return `${input}.${signature.toString('base64url')}`;
}
