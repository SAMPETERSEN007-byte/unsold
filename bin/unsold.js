#!/usr/bin/env node
import { main } from '../lib/cli.js';

try {
  process.exitCode = await main(process.argv.slice(2));
} catch (e) {
  process.stderr.write(`unsold crashed: ${e?.stack || e}\nPlease report this with the command you ran.\n`);
  process.exitCode = 2;
}
