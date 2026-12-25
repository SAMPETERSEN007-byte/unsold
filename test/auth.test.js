import { test } from 'node:test';
import assert from 'node:assert/strict';
import { verify } from 'node:crypto';
import { ConfigError, TOKEN_LIFETIME_S, discoverKeys, makeToken, resolveCredentials } from '../lib/auth.js';
import { keyDir, testKey } from './helpers.js';

const decode = (part) => JSON.parse(Buffer.from(part, 'base64url').toString('utf8'));

test('a team-key token is a valid ES256 JWT that Apple will accept', () => {
  const { privateKey, publicKey } = testKey();
  const token = makeToken({ keyId: 'ABC123', issuerId: 'iss-uuid', key: privateKey }, 1_800_000_000);
  const [h, p, s] = token.split('.');
  assert.deepEqual(decode(h), { alg: 'ES256', kid: 'ABC123', typ: 'JWT' });
  const payload = decode(p);
  assert.equal(payload.iss, 'iss-uuid');
  assert.equal(payload.aud, 'appstoreconnect-v1');
  assert.equal(payload.sub, undefined);
  assert.ok(payload.exp - payload.iat <= 20 * 60, 'Apple rejects tokens that live longer than 20 minutes');
  assert.equal(payload.exp - payload.iat, TOKEN_LIFETIME_S);
  assert.ok(payload.iat <= 1_800_000_000);
  const ok = verify('sha256', Buffer.from(`${h}.${p}`), { key: publicKey, dsaEncoding: 'ieee-p1363' }, Buffer.from(s, 'base64url'));
  assert.equal(ok, true);
  assert.equal(Buffer.from(s, 'base64url').length, 64, 'JWS ES256 signatures are raw r||s, not DER');
});

test('an individual key uses sub "user" and no issuer', () => {
  const payload = decode(makeToken({ keyId: 'ABC123', issuerId: null, key: testKey().privateKey }).split('.')[1]);
  assert.equal(payload.sub, 'user');
  assert.equal(payload.iss, undefined);
});

test('discovers the one AuthKey_*.p8 and takes the key ID from its name', () => {
  const dir = keyDir();
  const creds = resolveCredentials({ issuerId: 'iss' }, {}, ['/nonexistent', dir]);
  assert.equal(creds.keyId, 'TESTKEY123');
  assert.equal(creds.key.asymmetricKeyType, 'ec');
  assert.deepEqual(discoverKeys([dir]).map((k) => k.keyId), ['TESTKEY123']);
});

test('several keys need --key-id; a named key that is missing says where it looked', () => {
  const dir = keyDir({ AAA111: testKey().pem, BBB222: testKey().pem });
  assert.throws(() => resolveCredentials({}, {}, [dir]), (e) => e instanceof ConfigError && /Found 2 API keys \(AAA111, BBB222\)/.test(e.message));
  assert.equal(resolveCredentials({ keyId: 'BBB222' }, {}, [dir]).keyId, 'BBB222');
  assert.throws(() => resolveCredentials({ keyId: 'CCC333' }, {}, [dir]), (e) => e instanceof ConfigError && e.message.includes(dir));
  assert.throws(() => resolveCredentials({}, {}, ['/nonexistent']), (e) => e instanceof ConfigError && /No App Store Connect API key found/.test(e.message));
});

test('environment variables work, including a base64 key for CI', () => {
  const { pem } = testKey();
  const env = { ASC_KEY_ID: 'ENVKEY', ASC_ISSUER_ID: 'iss', ASC_PRIVATE_KEY: Buffer.from(pem).toString('base64') };
  const creds = resolveCredentials({}, env, []);
  assert.equal(creds.keyId, 'ENVKEY');
  assert.equal(creds.issuerId, 'iss');
  assert.equal(creds.source, 'ASC_PRIVATE_KEY');
  const escaped = { ...env, ASC_PRIVATE_KEY: pem.replace(/\n/g, '\\n') };
  assert.equal(resolveCredentials({}, escaped, []).key.asymmetricKeyType, 'ec');
});

test('flags win over environment', () => {
  const dir = keyDir({ FLAGKEY: testKey().pem });
  const creds = resolveCredentials({ keyPath: `${dir}/AuthKey_FLAGKEY.p8`, issuerId: 'flag-iss' }, { ASC_ISSUER_ID: 'env-iss' }, []);
  assert.equal(creds.keyId, 'FLAGKEY');
  assert.equal(creds.issuerId, 'flag-iss');
});

test('rejects keys that are not App Store Connect keys', () => {
  assert.throws(() => resolveCredentials({ keyId: 'X', privateKey: testKey('rsa').pem }, {}, []), /not an App Store Connect key/);
  assert.throws(() => resolveCredentials({ keyId: 'X', privateKey: 'not a key' }, {}, []), /Could not parse/);
});

test('--key beats ASC_PRIVATE_KEY', () => {
  assert.throws(() => resolveCredentials({ keyId: 'K', keyPath: '/nonexistent/flag-file' }, { ASC_PRIVATE_KEY: testKey().pem }, []), /Could not read \/nonexistent/);
});
