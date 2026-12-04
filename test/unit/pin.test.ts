import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = path.resolve(import.meta.dirname, '../..');
const read = (f: string) => fs.readFileSync(path.join(ROOT, f), 'utf8');

describe('server pin', () => {
  const pin = read('server.pin').split('\n').filter((l) => l && !l.startsWith('#'));
  it('is one full commit SHA', () => {
    expect(pin).toHaveLength(1);
    expect(pin[0]).toMatch(/^[0-9a-f]{40}$/);
  });
  it('is what install.sh and install.ps1 install by default (TERMBOT_SERVER_REF still overrides)', () => {
    expect(read('install.sh')).toContain(`PINNED_SERVER_REF="${pin[0]}"`);
    expect(read('install.sh')).toContain('SERVER_REF="${TERMBOT_SERVER_REF:-$PINNED_SERVER_REF}"');
    expect(read('install.ps1')).toContain(`$PinnedServerRef = '${pin[0]}'`);
    expect(read('install.ps1')).toMatch(/\$ServerRef = if \(\$env:TERMBOT_SERVER_REF\) \{ \$env:TERMBOT_SERVER_REF \} else \{ \$PinnedServerRef \}/);
  });
  it('is what CI tests and the release bundles, never a moving branch', () => {
    for (const f of ['.github/workflows/ci.yml', '.github/workflows/release.yml']) {
      const y = read(f);
      expect(y, f).toContain('termbot/server.pin');
      expect(y, f).toContain('steps.pin.outputs.ref');
      expect(y, f).not.toMatch(/ref: *['"]?main/);
    }
  });
});
