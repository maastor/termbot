import { expect, it } from 'vitest';
import { Pty } from '../harness/pty.js';

it('surfaces a missing PTY interpreter and can tear down without a child', async () => {
  const p = new Pty({ env: { PATH: '/nonexistent' } });
  try {
    await expect(p.waitFor('prompt', 1000)).rejects.toMatchObject({ code: 'ENOENT' });
    expect(await p.exited).not.toBe(0);
  } finally {
    await p.kill();
  }
});
