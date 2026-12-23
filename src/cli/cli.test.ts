import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import type { CourtEvent } from '../contracts/index.js';
import type { ViewHost } from '../tui/app.js';
import type { LiveWiring } from '../tui/source.js';
import type { ViewState } from '../tui/state.js';
import { WATCH_USAGE, watchMain, type WatchCliDeps } from './watch.js';

function capture(extra: WatchCliDeps = {}) {
  const out: string[] = [];
  const err: string[] = [];
  const deps: WatchCliDeps = {
    out: (t) => out.push(t),
    err: (t) => err.push(t),
    isTty: false,
    ...extra,
  };
  return { out, err, deps };
}

/** A view host that records states and quits once the run has finished. */
function recordingHost() {
  const shown: ViewState[] = [];
  let quit: (code: number) => void = () => undefined;
  const finished = new Promise<number>((resolve) => {
    quit = resolve;
  });
  const host: ViewHost = {
    show(state) {
      shown.push(state);
      if (state.finished) quit(0);
    },
    done: () => finished,
    stop: () => quit(0),
  };
  return { host, shown };
}

describe('watch', () => {
  it('prints the final fixture screen when there is no TTY', async () => {
    const { out, deps } = capture();
    await expect(watchMain(['--fixture'], deps)).resolves.toBe(0);
    const screen = out.join('\n');
    expect(screen).toContain('NIGHT COURT');
    expect(screen).toContain('Court adjourned: 5 of 5 judged');
    expect(screen).toContain('Progress: 5 of 5 cases done');
  });

  it('prints a wide screen with the repo and target hours', async () => {
    const { out, deps } = capture();
    const args = ['--fixture', '--size', '120x35', '--hours', '6.5', '--repo', 'o/r'];
    await expect(watchMain(args, deps)).resolves.toBe(0);
    const screen = out.join('\n');
    expect(screen).toContain('security issues in o/r');
    expect(screen).toContain('target 6h 30m');
    expect(screen).toContain('File');
  });

  it.each([
    [['--hours', '0'], '--hours must be a number > 0'],
    [['--size', 'big'], '--size must look like 120x35'],
  ])('rejects %o', async (args, message) => {
    const { err, deps } = capture();
    await expect(watchMain(args, deps)).resolves.toBe(2);
    expect(err.join('\n')).toContain(message);
  });

  it('prints with --print even on a TTY', async () => {
    const { out, deps } = capture({ isTty: true });
    await expect(watchMain(['--fixture', '--print'], deps)).resolves.toBe(0);
    expect(out.join('\n')).toContain('Docket');
  });

  it('replays the fixture in the interactive view until the viewer quits', async () => {
    const { host, shown } = recordingHost();
    const { deps } = capture({ isTty: true, startView: () => host });
    await expect(watchMain(['--fixture', '--delay', '0'], deps)).resolves.toBe(0);
    expect(shown[0]?.eventCount).toBe(0);
    expect(shown.at(-1)?.finished).toBe(true);
  });

  it('shows usage for --help', async () => {
    const { out, deps } = capture();
    await expect(watchMain(['--help'], deps)).resolves.toBe(0);
    expect(out).toEqual([WATCH_USAGE]);
  });

  it.each([[['--bogus']], [['--delay', '-1']], [['--delay', 'soon']]])(
    'rejects bad arguments %j with usage',
    async (args) => {
      const { err, deps } = capture();
      await expect(watchMain(args, deps)).resolves.toBe(2);
      expect(err.join('\n')).toContain('Usage: npm run watch');
    },
  );

  it('prints a snapshot of the latest run and exits', async () => {
    const root = await mkdtemp(join(tmpdir(), 'nc-watch-'));
    const runDir = join(root, '2026-12-22', 'snap');
    await mkdir(runDir, { recursive: true });
    const line = JSON.stringify({
      ts: '2026-12-22T01:00:00Z',
      runId: 'snap',
      agent: 'system',
      type: 'run.started',
      summary: 'in session',
      data: { totalCases: 4 },
    });
    await writeFile(join(runDir, 'events.jsonl'), `${line}\n`);
    vi.stubEnv('NIGHT_COURT_RUNS_DIR', root);
    const { out, deps } = capture();
    await expect(watchMain([], deps)).resolves.toBe(0);
    expect(out.join('\n')).toContain('0/4  cases');
    vi.unstubAllEnvs();
  });

  it('looks for runs under the runs root by default', async () => {
    vi.stubEnv('NIGHT_COURT_RUNS_DIR', await mkdtemp(join(tmpdir(), 'nc-watch-')));
    const { err, deps } = capture();
    await expect(watchMain([], deps)).resolves.toBe(1);
    expect(err.join('\n')).toContain('No run directory');
    vi.unstubAllEnvs();
  });

  it('follows the latest run once live wiring is given', async () => {
    const started: CourtEvent = {
      ts: '2026-12-21T22:00:00Z',
      runId: 'live-run',
      agent: 'system',
      type: 'run.started',
      summary: 'in session',
      data: { totalCases: 2 },
    };
    const tailed: string[] = [];
    const live: LiveWiring = {
      latestRunDir: () => Promise.resolve('runs/2026-12-21/live-run'),
      tail: async function* (runDir) {
        tailed.push(runDir);
        yield started;
      },
    };
    const { out, deps } = capture({ live });
    await expect(watchMain([], deps)).resolves.toBe(0);
    expect(tailed).toEqual(['runs/2026-12-21/live-run']);
    expect(out.join('\n')).toContain('0/2  cases');
  });

  it('reports when there is no run to follow', async () => {
    const live: LiveWiring = {
      latestRunDir: () => Promise.resolve(undefined),
      tail: async function* () {},
    };
    const { err, deps } = capture({ live });
    await expect(watchMain([], deps)).resolves.toBe(1);
    expect(err.join('\n')).toContain('No run directory');
  });
});
