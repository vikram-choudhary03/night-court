import { readFile } from 'node:fs/promises';
import { z } from 'zod';

/** Sends a signal to a process; `process.kill` by default, injectable for tests. */
export type KillFn = (pid: number, signal: number) => boolean;

const PidSchema = z.coerce.number().int().positive();

const defaultKill: KillFn = (pid, signal) => process.kill(pid, signal);

/** Whether a process with this id exists (signal 0 only checks; it sends nothing). */
export function pidAlive(pid: number, kill: KillFn = defaultKill): boolean {
  try {
    kill(pid, 0);
    return true;
  } catch (error) {
    // EPERM: the process exists but belongs to someone else.
    return error instanceof Error && 'code' in error && error.code === 'EPERM';
  }
}

/** Whether the pid file exists and names a live process. A missing or garbled file means gone. */
export async function pidFileAlive(path: string, kill: KillFn = defaultKill): Promise<boolean> {
  let text: string;
  try {
    text = await readFile(path, 'utf8');
  } catch {
    return false;
  }
  const pid = PidSchema.safeParse(text.trim());
  return pid.success && pidAlive(pid.data, kill);
}
