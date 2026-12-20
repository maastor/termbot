import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { MAX_SUPPORTED_API_VERSION, SUPPORTED_API_VERSION } from '../../src/api/capabilities.js';
import { MIN_SERVER } from '../../src/api/client.js';

const ROOT = path.resolve(import.meta.dirname, '../..');
const read = (f: string) => fs.readFileSync(path.join(ROOT, f), 'utf8');

describe('server compatibility contract (server.compat.json)', () => {
  const compat = JSON.parse(read('server.compat.json')) as {
    apiVersion: number;
    maxApiVersion: number;
    minServer: string;
    sourceRef: string;
  };

  it('matches client capability constants and has a valid sourceRef', () => {
    expect(compat.apiVersion).toBe(SUPPORTED_API_VERSION);
    expect(compat.maxApiVersion).toBe(MAX_SUPPORTED_API_VERSION);
    expect(compat.minServer).toBe(MIN_SERVER);
    expect(compat.sourceRef).toMatch(/^[0-9A-Za-z._/-]+$/);
    expect(compat.sourceRef).not.toContain('..');
    expect(fs.existsSync(path.join(ROOT, 'server.pin'))).toBe(false);
  });

  it('matches install.sh and install.ps1 default server refs (TERMBOT_SERVER_REF still overrides)', () => {
    expect(read('install.sh')).toContain(`DEFAULT_SERVER_REF="${compat.sourceRef}"`);
    expect(read('install.sh')).toContain('SERVER_REF="${TERMBOT_SERVER_REF:-$DEFAULT_SERVER_REF}"');
    expect(read('install.ps1')).toContain(`$DefaultServerRef = '${compat.sourceRef}'`);
    expect(read('install.ps1')).toMatch(/\$ServerRef = if \(\$env:TERMBOT_SERVER_REF\) \{ \$env:TERMBOT_SERVER_REF \} else \{ \$DefaultServerRef \}/);
  });

  it('is read by CI and release workflows instead of server.pin', () => {
    for (const f of ['.github/workflows/ci.yml', '.github/workflows/release.yml']) {
      const y = read(f);
      expect(y, f).toContain('termbot/server.compat.json');
      expect(y, f).not.toContain('termbot/server.pin');
      expect(y, f).toContain('steps.compat.outputs.ref');
    }
  });
});
