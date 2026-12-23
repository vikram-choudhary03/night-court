import { createTestTui, runTui, type RunTuiOptions } from '@json-render/tui';
import { buildSpec, moveSelection, type ViewContext } from './spec.js';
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

/** Run the view full-screen in the terminal (stdin/stdout unless other streams are given). */
export function startTerminalView(
  io: Pick<RunTuiOptions, 'input' | 'output'> = {},
  context: ViewContext = {},
): ViewHost {
  let latest: ViewState = initialViewState;
  let selected: string | undefined;
  const withWidth = (): ViewContext => ({
    ...context,
    columns: process.stdout.columns,
    rows: process.stdout.rows,
    ...(selected ? { selectedCaseId: selected } : {}),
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
      const browsed = browseKey(key, latest, selected);
      if (!browsed) return false;
      selected = browsed.selected;
      draw();
      return true;
    },
  });
  return {
    show: (state) => {
      latest = state;
      draw();
    },
    done: async () => (await app.done()).exitCode,
    stop: () => app.stop(),
  };
}
