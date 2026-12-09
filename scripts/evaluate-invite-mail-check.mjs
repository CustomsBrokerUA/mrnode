// Read one normalized observation and previously saved state. No secret or mailbox access.
import { decideInviteMailHealth } from './lib/invite-mail-health.mjs';
import { readFileSync } from 'node:fs';

try {
  const { probe, state } = JSON.parse(readFileSync(0, 'utf8'));
  const result = decideInviteMailHealth(probe, state);
  process.stdout.write(JSON.stringify(result) + '\n');
} catch {
  process.stderr.write('Invalid mail-probe input; no delivery conclusion.\n');
  process.exitCode = 2;
}
