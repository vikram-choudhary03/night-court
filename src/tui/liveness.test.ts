import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { pidAlive, pidFileAlive, type KillFn } from './liveness.js';

function failingKill(code: string): KillFn {
  return () => {
    throw Object.assign(new Error(code), { code });
  };
}

const dir = mkdtempSync(join(tmpdir(), 'nc-tui-pid-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe('pidAlive', () => {
  it('sees this very process', () => {
    expect(pidAlive(process.pid)).toBe(true);
  });

  it('treats ESRCH as gone and EPERM as alive', () => {
    expect(pidAlive(123, failingKill('ESRCH'))).toBe(false);
    expect(pidAlive(123, failingKill('EPERM'))).toBe(true);
  });

  it('treats a non-error throw as gone', () => {
    const kill: KillFn = () => {
      throw 'odd';
    };
    expect(pidAlive(123, kill)).toBe(false);
  });

  it('only probes with signal 0', () => {
    const signals: number[] = [];
    pidAlive(42, (_pid, signal) => {
      signals.push(signal);
      return true;
    });
    expect(signals).toEqual([0]);
  });
});

describe('pidFileAlive', () => {
  it('is false when the pid file is missing', async () => {
    await expect(pidFileAlive(join(dir, 'missing.pid'))).resolves.toBe(false);
  });

  it('is false when the pid file is garbled', async () => {
    const path = join(dir, 'garbled.pid');
    writeFileSync(path, 'not a pid\n');
    await expect(pidFileAlive(path)).resolves.toBe(false);
  });

  it('follows the process named in the file', async () => {
    const path = join(dir, 'court.pid');
    writeFileSync(path, `${process.pid}\n`);
    await expect(pidFileAlive(path)).resolves.toBe(true);
    await expect(pidFileAlive(path, failingKill('ESRCH'))).resolves.toBe(false);
  });
});
