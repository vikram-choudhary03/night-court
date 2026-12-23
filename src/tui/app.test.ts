import { EventEmitter } from 'node:events';
import { readFileSync } from 'node:fs';
import { createTestTui } from '@json-render/tui';
import { describe, expect, it } from 'vitest';
import { parseCourtEventLine, type CourtEvent } from '../contracts/index.js';
import {
  SCREEN_COLUMNS,
  SCREEN_ROWS,
  browseKey,
  isQuitKey,
  renderScreen,
  startTerminalView,
  viewKey,
  type Viewing,
} from './app.js';
import { FIXTURE_EVENTS_PATH } from './source.js';
import { buildSpec, caseScrollLimits } from './spec.js';
import { initialViewState, markAdjourned, reduceCourtEvent, type ViewState } from './state.js';

const events: CourtEvent[] = readFileSync(FIXTURE_EVENTS_PATH, 'utf8')
  .split('\n')
  .map(parseCourtEventLine)
  .filter((event): event is CourtEvent => event !== undefined);

function upTo(predicate: (event: CourtEvent) => boolean): ViewState {
  const end = events.findIndex(predicate);
  if (end < 0) throw new Error('fixture lacks the event this test needs');
  return events.slice(0, end + 1).reduce(reduceCourtEvent, initialViewState);
}

function screenText(state: ViewState): string {
  return renderScreen(state).join('\n');
}

describe('live view at 80x24', () => {
  it('renders the empty screen while waiting for events', () => {
    expect(screenText(initialViewState)).toMatchSnapshot();
  });

  it('renders a case under argument with the resume notice', () => {
    const resumed = upTo((event) => event.type === 'step.resumed');
    const text = screenText(resumed);
    expect(text).toContain('where it left off');
    expect(text).not.toContain('step argue');
    expect(text).toMatchSnapshot();
  });

  it('renders the crash notice', () => {
    const crashed = upTo((event) => event.type === 'run.crashed_detected');
    expect(screenText(crashed)).toContain('The court stopped unexpectedly');
  });

  it('renders the adjournment when the court went quiet mid-run', () => {
    const quiet = markAdjourned(upTo((event) => event.type === 'hung_jury'));
    const text = screenText(quiet);
    expect(text).toContain('Court adjourned (process stopped)');
    expect(text).toMatchSnapshot();
  });

  it('renders the finished fixture run', () => {
    const done = events.reduce(reduceCourtEvent, initialViewState);
    const lines = renderScreen(done);
    expect(lines.length).toBeLessThanOrEqual(SCREEN_ROWS);
    expect(Math.max(...lines.map((line) => line.length))).toBeLessThanOrEqual(SCREEN_COLUMNS);
    expect(lines[2]).toContain('Court adjourned: 5 of 5 judged');
    expect(lines.join('\n')).toMatchSnapshot();
  });

  it.each([
    ['a case under argument', () => upTo((event) => event.type === 'step.resumed')],
    ['the finished run', () => events.reduce(reduceCourtEvent, initialViewState)],
  ])('renders %s at 120x35', (_name, build) => {
    const context = { repo: 'owner/repo', targetHours: 6.5 };
    const lines = renderScreen(build(), 120, 35, context);
    expect(lines.length).toBeLessThanOrEqual(35);
    expect(Math.max(...lines.map((line) => line.length))).toBeLessThanOrEqual(120);
    expect(lines.join('\n')).toContain('owner/repo');
    expect(lines.join('\n')).toMatchSnapshot();
  });

  it('updates a running session when a new spec is set', () => {
    const tui = createTestTui({ spec: buildSpec(initialViewState) });
    tui.settle();
    expect(tui.find('Waiting for the court to open')).not.toBeNull();
    const opened = upTo((event) => event.type === 'case.opened');
    tui.session.dispatch({ type: 'spec.set', spec: buildSpec(opened) });
    expect(tui.find('Weak hash (MD5/SHA-1)')).not.toBeNull();
  });
});

describe('isQuitKey', () => {
  it('quits on q, Q and Esc only', () => {
    expect(isQuitKey({ text: 'q', name: 'char' })).toBe(true);
    expect(isQuitKey({ text: 'Q', name: 'char' })).toBe(true);
    expect(isQuitKey({ text: '', name: 'escape' })).toBe(true);
    expect(isQuitKey({ text: 'x', name: 'char' })).toBe(false);
  });
});

/** A stdin stand-in: not a TTY, so no raw mode; keys arrive as `data`. */
class FakeInput extends EventEmitter {
  readonly isTTY = false;
  resume(): this {
    return this;
  }
  pause(): this {
    return this;
  }
}

describe('startTerminalView', () => {
  function start(): {
    host: ReturnType<typeof startTerminalView>;
    input: FakeInput;
    written: string[];
  } {
    const input = new FakeInput();
    const written: string[] = [];
    const output = {
      isTTY: true,
      columns: SCREEN_COLUMNS,
      rows: SCREEN_ROWS,
      write: (bytes: Uint8Array | string) =>
        written.push(typeof bytes === 'string' ? bytes : Buffer.from(bytes).toString('utf8')),
    };
    return { host: startTerminalView({ input, output }), input, written };
  }

  it('draws states and quits on q', async () => {
    const { host, input, written } = start();
    host.show(upTo((event) => event.type === 'case.opened'));
    await new Promise((resolve) => setImmediate(resolve));
    expect(written.join('')).toContain('Weak hash (MD5/SHA-1)');
    input.emit('data', Buffer.from('x'));
    input.emit('data', Buffer.from('q'));
    await expect(host.done()).resolves.toBe(0);
  });

  it('browses earlier cases with the arrow keys and follows live again on f', async () => {
    const { host, input, written } = start();
    host.show(upTo((event) => event.type === 'run.finished'));
    await new Promise((resolve) => setImmediate(resolve));
    written.length = 0;
    input.emit('data', Buffer.from('\u001b[A'));
    await new Promise((resolve) => setImmediate(resolve));
    expect(written.join('')).toContain('Case ');
    written.length = 0;
    input.emit('data', Buffer.from('j'));
    input.emit('data', Buffer.from('f'));
    await new Promise((resolve) => setImmediate(resolve));
    expect(written.join('')).toContain('Now in court');
    input.emit('data', Buffer.from('q'));
    await expect(host.done()).resolves.toBe(0);
  });

  it('stops on request', async () => {
    const { host } = start();
    host.stop();
    await expect(host.done()).resolves.toBe(0);
  });
});

describe('browseKey', () => {
  const view = {
    ...initialViewState,
    docket: [
      {
        caseId: 'a',
        rule: 'r',
        status: 'needs_human' as const,
        appeals: 0,
        transcript: [],
        severity: 'HIGH',
      },
      {
        caseId: 'b',
        rule: 'r',
        status: 'needs_human' as const,
        appeals: 0,
        transcript: [],
        severity: 'LOW',
      },
    ],
    currentCaseId: 'b',
  };
  it('walks the docket with arrows or j/k and follows live on f, l or Home', () => {
    expect(browseKey({ text: '', name: 'up' }, view, undefined)).toEqual({ selected: 'a' });
    expect(browseKey({ text: 'k', name: 'k' }, view, 'a')).toEqual({ selected: 'a' });
    expect(browseKey({ text: '', name: 'down' }, view, 'a')).toEqual({ selected: 'b' });
    expect(browseKey({ text: 'j', name: 'j' }, view, 'b')).toEqual({ selected: 'b' });
    expect(browseKey({ text: 'f', name: 'f' }, view, 'a')).toEqual({ selected: undefined });
    expect(browseKey({ text: 'l', name: 'l' }, view, 'a')).toEqual({ selected: undefined });
    expect(browseKey({ text: '', name: 'home' }, view, 'a')).toEqual({ selected: undefined });
    expect(browseKey({ text: 'x', name: 'x' }, view, 'a')).toBeUndefined();
  });
});

/** A finished case whose arguments are far longer than the panel. */
const longCase = (caseId: string) => ({
  caseId,
  rule: 'python:S4790',
  status: 'needs_human' as const,
  verdict: 'SAFE' as const,
  appeals: 0,
  severity: 'HIGH',
  transcript: [],
  reasoning: `${'reason '.repeat(60)}REASONEND`,
  prosecution: `PROSSTART ${'attack '.repeat(60)}`,
  defense: `${'defence '.repeat(60)}DEFENSEEND`,
});
const longView: ViewState = {
  ...initialViewState,
  docket: [longCase('a'), longCase('b')],
  currentCaseId: 'a',
};

describe('scrolling the case panel', () => {
  it('scrolls on PgDn and returns on PgUp in the running view', async () => {
    const input = new FakeInput();
    const written: string[] = [];
    const output = {
      isTTY: true,
      columns: 80,
      rows: 24,
      write: (bytes: Uint8Array | string) =>
        written.push(typeof bytes === 'string' ? bytes : Buffer.from(bytes).toString('utf8')),
    };
    const host = startTerminalView({ input, output });
    const settle = () => new Promise((resolve) => setImmediate(resolve));
    host.show(longView);
    await settle();
    for (const key of ['\u001b[6~', '\u001b[5~']) {
      written.length = 0;
      input.emit('data', Buffer.from(key));
      await settle();
      expect(written.join('')).not.toBe('');
    }
    host.stop();
    await expect(host.done()).resolves.toBe(0);
  });

  const size = { columns: 120, rows: 35 };
  const down = { text: '', name: 'pagedown' };
  const up = { text: '', name: 'pageup' };
  const top: Viewing = { selected: undefined, scroll: 0 };
  const press = (key: { text: string; name: string }, from: Viewing): Viewing => {
    const next = viewKey(key, longView, from, size);
    if (!next) throw new Error('key was ignored');
    return next;
  };
  const screen = (caseScroll: number) =>
    renderScreen(longView, size.columns, size.rows, { caseScroll }).join('\n');

  it('shows later lines and offers the keys in the title', () => {
    expect(screen(0)).toContain('PgUp/PgDn scroll');
    expect(screen(0)).not.toContain('DEFENSEEND');
    expect(screen(1)).toContain('JUDGE');
    let viewing = top;
    const seen: string[] = [];
    for (let i = 0; i < 20; i += 1) {
      viewing = press(down, viewing);
      seen.push(screen(viewing.scroll));
    }
    const all = seen.join('\n');
    for (const word of ['REASONEND', 'PROSSTART', 'DEFENSEEND']) expect(all).toContain(word);
  });

  it('clamps the offset at the end', () => {
    const { max } = caseScrollLimits(longView, size);
    expect(screen(10_000)).toBe(screen(max));
    expect(screen(max)).toContain('DEFENSEEND');
    let viewing = top;
    for (let i = 0; i < 20; i += 1) viewing = press(down, viewing);
    expect(viewing.scroll).toBe(max);
  });

  it('pages down with space and back up to the fitted layout, never below 0', () => {
    const { page } = caseScrollLimits(longView, size);
    const first = press({ text: ' ', name: 'char' }, top);
    expect(first.scroll).toBe(1);
    const second = press(down, first);
    expect(second.scroll).toBe(1 + page);
    expect(press(up, second).scroll).toBe(1);
    expect(press(up, first).scroll).toBe(0);
    expect(press(up, top).scroll).toBe(0);
  });

  it('starts at the top again after browsing', () => {
    const scrolled = press(down, top);
    for (const name of ['up', 'down']) {
      expect(press({ text: '', name }, scrolled).scroll).toBe(0);
    }
    expect(press({ text: 'f', name: 'char' }, scrolled)).toEqual(top);
    expect(viewKey({ text: 'x', name: 'char' }, longView, scrolled, size)).toBeUndefined();
  });

  it('gives the text the panel on a short screen', () => {
    const lines = renderScreen(longView, 80, 24, { caseScroll: 1 });
    expect(lines.length).toBeLessThanOrEqual(24);
    expect(lines.join('\n')).toContain('PgUp/PgDn scroll');
    expect(lines.join('\n')).toContain('reason reason');
  });

  it('does not scroll or hint when there is no case', () => {
    expect(caseScrollLimits(initialViewState, size)).toEqual({ max: 0, page: 1 });
    expect(viewKey(down, initialViewState, top, size)).toEqual(top);
  });

  it('names the keys in the help line', () => {
    for (const [columns, rows] of [
      [80, 24],
      [120, 35],
    ] as const) {
      expect(renderScreen(initialViewState, columns, rows).join('\n')).toContain(
        'PgUp/PgDn scroll case',
      );
    }
  });
});
