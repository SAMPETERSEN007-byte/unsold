import { generateKeyPairSync } from 'node:crypto';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createClient } from '../lib/client.js';
import { collectApp, listApps } from '../lib/collect.js';
import { checkAccount } from '../lib/checks.js';

export const TODAY = '2026-09-27';

export function testKey(type = 'ec') {
  const { privateKey, publicKey } =
    type === 'ec' ? generateKeyPairSync('ec', { namedCurve: 'P-256' }) : generateKeyPairSync('rsa', { modulusLength: 2048 });
  return { privateKey, publicKey, pem: privateKey.export({ type: 'pkcs8', format: 'pem' }) };
}

export function keyDir(keys = { TESTKEY123: testKey().pem }) {
  const dir = mkdtempSync(join(tmpdir(), 'unsold-keys-'));
  for (const [id, pem] of Object.entries(keys)) writeFileSync(join(dir, `AuthKey_${id}.p8`), pem);
  return dir;
}

export const credentials = () => ({ keyId: 'TESTKEY123', issuerId: 'issuer', key: testKey().privateKey });

/** Collect every app through the fake API and run the checks, exactly as the CLI does. */
export async function scan(fake, { today = TODAY } = {}) {
  const client = createClient({ credentials: credentials(), fetchImpl: fake.fetch, sleep: async () => {} });
  const apps = await listApps(client);
  const snapshots = await Promise.all(apps.map((a) => collectApp(client, a, today)));
  return checkAccount(snapshots, { today });
}

export const findingsOf = (result, id) => result.apps.flatMap((a) => a.findings).filter((f) => !id || f.id === id);
