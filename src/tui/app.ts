import { createTestTui, runTui, type RunTuiOptions } from '@json-render/tui';
import { buildSpec, caseScrollLimits, moveSelection, type ViewContext } from './spec.js';
import { initialViewState, type ViewState } from './state.js';

/** Default headless screen size: what the snapshots use. */
export const SCREEN_COLUMNS = 80;
export const SCREEN_ROWS = 24;

/** Somewhere to show view states: the terminal, or a headless screen in tests. */
export interface ViewHost {
  show(state: ViewState): void;
  /** Settles with the exit code once the viewer quits. */
  done(): Promise<number>;
  stop(): void;
}

/** Render one view state headlessly and return the screen as text lines. */
export function renderScreen(
  state: ViewState,
  columns = SCREEN_COLUMNS,
  rows = SCREEN_ROWS,
  context: ViewContext = {},
): string[] {
  const tui = createTestTui({
    spec: buildSpec(state, { ...context, columns, rows }),
    columns,
    rows,
  });
  tui.settle();
  return tui.screen();
}

/** Keys that quit the read-only view (Ctrl+C is handled by the library). */
export function isQuitKey(key: { text: string; name: string }): boolean {
  return key.text === 'q' || key.text === 'Q' || key.name === 'escape';
}

/**
 * The case picked after a key press: ↑/↓ (or k/j) walk the docket, f/l or Home follow the case in
 * court again. Returns `undefined` for keys that do not browse.
 */
export function browseKey(
  key: { text: string; name: string },
  state: ViewState,
  selected: string | undefined,
): { selected: string | undefined } | undefined {
  if (key.name === 'up' || key.text === 'k')
    return { selected: moveSelection(state, selected, -1) };
  if (key.name === 'down' || key.text === 'j') {
    return { selected: moveSelection(state, selected, 1) };
  }
  if (key.text === 'f' || key.text === 'l' || key.name === 'home') return { selected: undefined };
  return undefined;
}

/** What the viewer chose: a picked case and how far its text is scrolled. */
export interface Viewing {
  readonly selected: string | undefined;
  readonly scroll: number;
}

/**
 * The view after a key press: browsing starts the new case's text at the top; PgDn/space and PgUp
 * scroll it by a page. The first press down opens the full text at its first line, so nothing the
 * fitted layout cut is skipped. Returns `undefined` for other keys.
 */
export function viewKey(
  key: { text: string; name: string },
  state: ViewState,
  viewing: Viewing,
  context: ViewContext = {},
): Viewing | undefined {
  const browsed = browseKey(key, state, viewing.selected);
  if (browsed) return { selected: browsed.selected, scroll: 0 };
  const down = key.name === 'pagedown' || key.text === ' ';
  if (!down && key.name !== 'pageup') return undefined;
  const { max, page } = caseScrollLimits(state, { ...context, selectedCaseId: viewing.selected });
  const from = Math.min(viewing.scroll, max);
  let scroll: number;
  if (down) scroll = Math.min(max, from === 0 ? 1 : from + page);
  else scroll = from <= 1 ? 0 : Math.max(1, from - page);
  return { selected: viewing.selected, scroll };
}

/** Run the view full-screen in the terminal (stdin/stdout unless other streams are given). */
export function startTerminalView(
  io: Pick<RunTuiOptions, 'input' | 'output'> = {},
  context: ViewContext = {},
): ViewHost {
  let latest: ViewState = initialViewState;
  let viewing: Viewing = { selected: undefined, scroll: 0 };
  let shownCase: string | undefined;
  const withWidth = (): ViewContext => ({
    ...context,
    columns: process.stdout.columns,
    rows: process.stdout.rows,
    ...(viewing.selected ? { selectedCaseId: viewing.selected } : {}),
    ...(viewing.scroll ? { caseScroll: viewing.scroll } : {}),
  });
  const draw = () => {
    app.session.dispatch({ type: 'spec.set', spec: buildSpec(latest, withWidth()) });
  };
  const app = runTui({
    ...io,
    spec: buildSpec(initialViewState, withWidth()),
    keys: (key) => {
      if (isQuitKey(key)) {
        app.stop();
        return true;
      }
      const next = viewKey(key, latest, viewing, withWidth());
      if (!next) return false;
      viewing = next;
      draw();
      return true;
    },
  });
  return {
    show: (state) => {
      latest = state;
      // When the court moves to another case, its text starts at the top.
      const current = viewing.selected ?? state.currentCaseId;
      if (current !== shownCase) viewing = { ...viewing, scroll: 0 };
      shownCase = current;
      draw();
    },
    done: async () => (await app.done()).exitCode,
    stop: () => app.stop(),
  };
}
