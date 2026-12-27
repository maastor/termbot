import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { HELP, doctor, parse } from '../../src/cli.js';
import { DEFAULT_DISCOVERY_PORTS, discover, discoveryPorts, formatDiscoveryPorts } from '../../src/discover.js';
import { reserveDiscoveryPorts, reserveEphemeralPort } from '../harness/server.js';

function listenOn(port: number): Promise<net.Server> {
  return new Promise((resolve, reject) => {
    const server = net.createServer((socket) => socket.destroy());
    server.once('error', reject).listen(port, '127.0.0.1', () => resolve(server));
  });
}

function closeServer(server: net.Server): Promise<void> {
  return new Promise((resolve) => server.close(() => resolve()));
}

function canBind(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const server = net.createServer();
    server.once('error', () => resolve(false));
    server.listen(port, '127.0.0.1', () => server.close(() => resolve(true)));
  });
}

describe('discoveryPorts', () => {
  it('defaults to 7777–7787 when unset', () => {
    expect(DEFAULT_DISCOVERY_PORTS).toEqual([7777, 7778, 7779, 7780, 7781, 7782, 7783, 7784, 7785, 7786, 7787]);
    expect(discoveryPorts({})).toEqual([...DEFAULT_DISCOVERY_PORTS]);
  });

  it('disables scanning for none or empty values', () => {
    expect(discoveryPorts({ TERMBOT_DISCOVERY_PORTS: 'none' })).toEqual([]);
    expect(discoveryPorts({ TERMBOT_DISCOVERY_PORTS: 'NONE' })).toEqual([]);
    expect(discoveryPorts({ TERMBOT_DISCOVERY_PORTS: '  None  ' })).toEqual([]);
    expect(discoveryPorts({ TERMBOT_DISCOVERY_PORTS: '' })).toEqual([]);
    expect(discoveryPorts({ TERMBOT_DISCOVERY_PORTS: '   ' })).toEqual([]);
  });

  it('parses single and comma-separated port lists, trimming and deduplicating', () => {
    expect(discoveryPorts({ TERMBOT_DISCOVERY_PORTS: '41234' })).toEqual([41234]);
    expect(discoveryPorts({ TERMBOT_DISCOVERY_PORTS: ' 8080 , 8081 , 8080 , 9000 ' })).toEqual([8080, 8081, 9000]);
  });

  it('drops invalid tokens without falling back to default ports', () => {
    expect(discoveryPorts({ TERMBOT_DISCOVERY_PORTS: 'abc' })).toEqual([]);
    expect(discoveryPorts({ TERMBOT_DISCOVERY_PORTS: '0' })).toEqual([]);
    expect(discoveryPorts({ TERMBOT_DISCOVERY_PORTS: '-1' })).toEqual([]);
    expect(discoveryPorts({ TERMBOT_DISCOVERY_PORTS: '65536' })).toEqual([]);
    expect(discoveryPorts({ TERMBOT_DISCOVERY_PORTS: '7777.5' })).toEqual([]);
    expect(discoveryPorts({ TERMBOT_DISCOVERY_PORTS: ',,,' })).toEqual([]);
    expect(discoveryPorts({ TERMBOT_DISCOVERY_PORTS: 'abc,8080,99999,0,8085' })).toEqual([8080, 8085]);
  });

  it('respects envVar alias precedence and allows empty TERMBOT_ override', () => {
    expect(discoveryPorts({ MAESTRO_DISCOVERY_PORTS: '9001,9002' })).toEqual([9001, 9002]);
    expect(discoveryPorts({ TERMBOT_DISCOVERY_PORTS: '', MAESTRO_DISCOVERY_PORTS: '8080' })).toEqual([]);
  });
});

describe('formatDiscoveryPorts', () => {
  it('formats empty, single, pair, contiguous range, and non-contiguous lists', () => {
    expect(formatDiscoveryPorts([])).toBeNull();
    expect(formatDiscoveryPorts([41234])).toBe('41234');
    expect(formatDiscoveryPorts([8080, 8081])).toBe('8080,8081');
    expect(formatDiscoveryPorts([8080, 8081, 8082])).toBe('8080–8082');
    expect(formatDiscoveryPorts([8080, 8082, 8085])).toBe('8080,8082,8085');
    expect(formatDiscoveryPorts(DEFAULT_DISCOVERY_PORTS)).toBe('7777–7787');
  });
});

describe('discover()', () => {
  it('returns null with zero fetch calls when disabled', async () => {
    const spy = vi.spyOn(globalThis, 'fetch');
    try {
      expect(await discover(100, ['127.0.0.1'], { TERMBOT_DISCOVERY_PORTS: 'none' })).toBeNull();
      expect(await discover(100, ['127.0.0.1'], { TERMBOT_DISCOVERY_PORTS: '' })).toBeNull();
      expect(spy).not.toHaveBeenCalled();
    } finally {
      spy.mockRestore();
    }
  });

  it('probes only custom ports when overridden', async () => {
    const seen: string[] = [];
    const spy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      seen.push(url);
      if (url.startsWith('http://127.0.0.1:41235/')) {
        return Response.json({ ok: true, version: '0.6.1', schemaVersion: 10 });
      }
      throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNREFUSED' } });
    });
    try {
      const found = await discover(100, ['127.0.0.1'], { TERMBOT_DISCOVERY_PORTS: '41234,41235' });
      expect(found).toBe('http://127.0.0.1:41235');
      expect(seen.sort()).toEqual([
        'http://127.0.0.1:41234/api/health',
        'http://127.0.0.1:41235/api/health',
      ]);
    } finally {
      spy.mockRestore();
    }
  });

  it('probes all 11 default ports when unset and picks the first healthy server', async () => {
    const seen: string[] = [];
    const spy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      seen.push(url);
      if (url.startsWith('http://127.0.0.1:7780/')) {
        return Response.json({ ok: true, version: '0.6.1', schemaVersion: 10 });
      }
      throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNREFUSED' } });
    });
    try {
      const found = await discover(100, ['127.0.0.1'], {});
      expect(found).toBe('http://127.0.0.1:7780');
      expect(seen.sort()).toEqual(DEFAULT_DISCOVERY_PORTS.map((p) => `http://127.0.0.1:${p}/api/health`).sort());
    } finally {
      spy.mockRestore();
    }
  });
});

describe('doctor and HELP diagnostics for TERMBOT_DISCOVERY_PORTS', () => {
  it('documents TERMBOT_DISCOVERY_PORTS in HELP', () => {
    expect(HELP).toContain('TERMBOT_DISCOVERY_PORTS');
  });

  it('reports disabled discovery in doctor without probing', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'termbot-doctor-disc-none-'));
    const env = { TERMBOT_ROOT: root, TERMBOT_HOME: root, TERMBOT_DISCOVERY_PORTS: 'none' };
    const spy = vi.spyOn(globalThis, 'fetch');
    try {
      const lines: string[] = [];
      const code = await doctor(parse(['doctor'], env), (s) => lines.push(s), env);
      expect(code).toBe(1);
      expect(lines.join('\n')).toContain('no server found (discovery disabled via TERMBOT_DISCOVERY_PORTS)');
      expect(spy).not.toHaveBeenCalled();
    } finally {
      spy.mockRestore();
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it('reports overridden port list in doctor when unreachable', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'termbot-doctor-disc-custom-'));
    const env = { TERMBOT_ROOT: root, TERMBOT_HOME: root, TERMBOT_DISCOVERY_PORTS: '41234' };
    const spy = vi.spyOn(globalThis, 'fetch').mockRejectedValue(
      Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNREFUSED' } }),
    );
    try {
      const lines: string[] = [];
      const code = await doctor(parse(['doctor'], env), (s) => lines.push(s), env);
      expect(code).toBe(1);
      expect(lines.join('\n')).toContain('no server on 127.0.0.1:41234');
    } finally {
      spy.mockRestore();
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});

describe('test harness port reservation', () => {
  it('reserveDiscoveryPorts tolerates EADDRINUSE and releases only ports it bound', async () => {
    const busy = await listenOn(0);
    const busyPort = (busy.address() as net.AddressInfo).port;
    const temp = await listenOn(0);
    const free = (temp.address() as net.AddressInfo).port;
    await closeServer(temp);

    let close: (() => void) | undefined;
    try {
      close = await reserveDiscoveryPorts([busyPort, free]);
      expect(await canBind(busyPort)).toBe(false);
      expect(await canBind(free)).toBe(false);
      close();
      close = undefined;
      await new Promise((r) => setTimeout(r, 20));
      expect(await canBind(busyPort)).toBe(false);
      expect(await canBind(free)).toBe(true);
    } finally {
      close?.();
      await closeServer(busy);
    }
  });

  it('reserveEphemeralPort blocks a port until closed', async () => {
    const blocked = await reserveEphemeralPort();
    try {
      expect(blocked.port).toBeGreaterThan(0);
      expect(await canBind(blocked.port)).toBe(false);
    } finally {
      blocked.close();
    }
    await new Promise((r) => setTimeout(r, 20));
    expect(await canBind(blocked.port)).toBe(true);
  });
});
