import { html, Html, type Child } from './html.js';
import { hm, type MarkKind, type NightMark, type NightView } from './night.js';

/**
 * Inline SVG charts. No scripts and no inline styles (the page's CSP forbids both): geometry is set
 * with SVG attributes, colours with classes from the stylesheet.
 */

const round = (n: number): number => Math.round(n * 10) / 10;

export interface SealPart {
  kind: 'fixed' | 'safe' | 'open';
  count: number;
}

/** The verdict seal: a ring split by outcome, the number of cases in the middle. */
export function verdictSeal(parts: readonly SealPart[], label: string): Child {
  const total = parts.reduce((sum, p) => sum + p.count, 0);
  const r = 52;
  const circumference = 2 * Math.PI * r;
  let offset = 0;
  const arcs = parts
    .filter((p) => p.count > 0)
    .map((p) => {
      const length = (p.count / total) * circumference;
      const arc = html`<circle
        class="arc ${p.kind}"
        cx="70"
        cy="70"
        r="${r}"
        stroke-dasharray="${round(length)} ${round(circumference - length)}"
        stroke-dashoffset="${round(-offset)}"
      />`;
      offset += length;
      return arc;
    });
  return html`<svg class="seal" viewBox="0 0 140 140" role="img" aria-label="${label}">
    <circle class="seal-rim" cx="70" cy="70" r="66" />
    <circle class="seal-track" cx="70" cy="70" r="${r}" />
    <g transform="rotate(-90 70 70)">${arcs}</g>
    <text class="seal-count" x="70" y="72" text-anchor="middle">${total}</text>
    <text class="seal-label" x="70" y="92" text-anchor="middle">cases heard</text>
  </svg>`;
}

const IST_OFFSET_MS = 330 * 60_000;
const HOUR_MS = 3_600_000;

const IST_HOUR = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Asia/Kolkata',
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
});

/** Full IST hours between two instants, at most `max` of them (evenly thinned). */
export function hourTicks(startMs: number, endMs: number, max = 12): number[] {
  const first = Math.ceil((startMs + IST_OFFSET_MS) / HOUR_MS) * HOUR_MS - IST_OFFSET_MS;
  const ticks: number[] = [];
  for (let t = first; t <= endMs; t += HOUR_MS) ticks.push(t);
  const step = Math.max(1, Math.ceil(ticks.length / max));
  return ticks.filter((_, i) => i % step === 0);
}

interface Lane {
  kinds: readonly MarkKind[];
  y: number;
  label: string;
}

const LANES: readonly Lane[] = [
  { kinds: ['safe', 'unsure', 'exploitable', 'fixed'], y: 46, label: 'Rulings' },
  { kinds: ['outage'], y: 96, label: 'Model outages' },
  { kinds: ['watch'], y: 140, label: 'Keep-watch' },
];

const PLOT_LEFT = 130;
const PLOT_RIGHT = 985;
const HEIGHT = 186;

function markShape(kind: MarkKind, x: number, y: number, label: string): Child {
  const title = html`<title>${label}</title>`;
  if (kind === 'outage') {
    return html`<path class="mark outage" d="M${x} ${y - 6}L${x + 5.5} ${y + 4}H${x - 5.5}Z">
      ${title}
    </path>`;
  }
  if (kind === 'watch') {
    return html`<rect class="mark watch" x="${x - 1.5}" y="${y - 8}" width="3" height="16" rx="1.5">
      ${title}
    </rect>`;
  }
  const r = kind === 'fixed' || kind === 'exploitable' ? 8 : 5.5;
  return html`<circle class="mark ${kind}" cx="${x}" cy="${y}" r="${r}">${title}</circle>`;
}

/** The night, hour by hour: one lane for rulings, one for model outages, one for the watch. */
export function nightStrip(marks: readonly NightMark[], startIso: string, endIso: string): Child {
  const start = Date.parse(startIso);
  const end = Date.parse(endIso);
  if (!(end > start)) return null;
  const x = (ms: number) =>
    round(PLOT_LEFT + ((ms - start) / (end - start)) * (PLOT_RIGHT - PLOT_LEFT));
  const ticks = hourTicks(start, end).map(
    (t) =>
      html`<g class="tick">
        <line x1="${x(t)}" x2="${x(t)}" y1="20" y2="${HEIGHT - 24}" />
        <text x="${x(t)}" y="${HEIGHT - 6}" text-anchor="middle">${IST_HOUR.format(t)}</text>
      </g>`,
  );
  const lanes = LANES.map(
    (lane) =>
      html`<g class="lane">
        <line
          class="lane-line"
          x1="${PLOT_LEFT}"
          x2="${PLOT_RIGHT}"
          y1="${lane.y}"
          y2="${lane.y}"
        />
        <text class="lane-label" x="0" y="${lane.y + 4}">${lane.label}</text>
        ${marks
          .filter((m) => lane.kinds.includes(m.kind))
          .map((m) => markShape(m.kind, x(Date.parse(m.at)), lane.y, m.label))}
      </g>`,
  );
  const restarts = marks
    .filter((m) => m.kind === 'restart')
    .map(
      (m) =>
        html`<g class="restart">
          <line
            x1="${x(Date.parse(m.at))}"
            x2="${x(Date.parse(m.at))}"
            y1="14"
            y2="${HEIGHT - 24}"
          />
          <text x="${x(Date.parse(m.at)) + 4}" y="14">restart</text>
        </g>`,
    );
  return html`<svg
    class="strip"
    viewBox="0 0 1000 ${HEIGHT}"
    role="img"
    aria-label="Timeline of the night: rulings, model outages and keep-watch checks by hour (IST)"
  >
    ${ticks} ${lanes} ${restarts}
  </svg>`;
}

/*
 * The meteogram: the night drawn like a weather chart. Colours are SVG presentation attributes, not
 * stylesheet classes, so it reads the same under any stylesheet. Every verdict has its own shape as
 * well as its own colour, so colour is never the only signal.
 */

const INK = '#1b1d22';
const MUTED = '#6b7280';
const PAPER = '#fbfbf9';
const HAIRLINE = '#e4e6ea';
const STORM = '#8a94a6';
const VERDICT_COLOUR = {
  safe: '#2f6fd6',
  unsure: '#c77700',
  exploitable: '#d03a2f',
  fixed: '#1f8a4c',
} as const;
type VerdictKind = keyof typeof VERDICT_COLOUR;
const VERDICT_KINDS: readonly MarkKind[] = ['safe', 'unsure', 'exploitable', 'fixed'];

const M = {
  width: 1000,
  height: 266,
  left: 118,
  right: 984,
  gridTop: 44,
  gridBottom: 206,
  verdictY: 82,
  verdictSpread: 34,
  outageY: 150,
  watchY: 188,
  axisY: 226,
  legendY: 254,
} as const;

/** Dot radius by the case's severity: the worse the finding, the bigger the dot. */
export function severityRadius(severity: string | undefined): number {
  const s = (severity ?? '').toUpperCase();
  if (s === 'BLOCKER' || s === 'CRITICAL' || s === 'HIGH') return 7.5;
  if (s === 'MINOR' || s === 'LOW' || s === 'INFO') return 3.5;
  return 5.2;
}

function verdictGlyph(kind: VerdictKind, x: number, y: number, r: number): Child {
  const fill = VERDICT_COLOUR[kind];
  const halo = `stroke="${PAPER}" stroke-width="1"`;
  if (kind === 'unsure') {
    const d = round(r * 1.25);
    return html`<path
      d="M${x} ${round(y - d)}L${round(x + d)} ${y}L${x} ${round(y + d)}L${round(x - d)} ${y}Z"
      fill="${fill}"
      ${new Html(halo)}
    />`;
  }
  if (kind === 'exploitable') {
    const h = round(r * 1.3);
    return html`<path
      d="M${x} ${round(y - h)}L${round(x + h)} ${round(y + r * 0.85)}H${round(x - h)}Z"
      fill="${fill}"
      ${new Html(halo)}
    />`;
  }
  if (kind === 'fixed') {
    const c = Math.max(r, 5);
    return html`<circle
        cx="${x}"
        cy="${y}"
        r="${c}"
        fill="${PAPER}"
        stroke="${fill}"
        stroke-width="1.8"
      />
      <path
        d="M${round(x - c * 0.5)} ${y}L${round(x - c * 0.1)} ${round(y + c * 0.4)}L${round(x + c * 0.5)} ${round(y - c * 0.4)}"
        fill="none"
        stroke="${fill}"
        stroke-width="1.6"
        stroke-linecap="round"
        stroke-linejoin="round"
      />`;
  }
  return html`<circle cx="${x}" cy="${y}" r="${r}" fill="${fill}" ${new Html(halo)} />`;
}

/** Places dots on a row without overlap: each one moves up or down the least it needs to. */
function swarm(items: readonly { x: number; r: number }[], spread: number): number[] {
  const placed: { x: number; y: number; r: number }[] = [];
  const offsets = [0];
  for (let d = 2; d <= spread; d += 2) offsets.push(-d, d);
  const order = items.map((_, i) => i).sort((a, b) => (items[b]?.r ?? 0) - (items[a]?.r ?? 0));
  const ys = items.map(() => 0);
  for (const i of order) {
    const item = items[i];
    if (item === undefined) continue;
    // Clearance at an offset: how far the nearest placed dot is from touching this one.
    const clearance = (y: number) =>
      Math.min(Infinity, ...placed.map((p) => Math.hypot(p.x - item.x, p.y - y) - p.r - item.r));
    const y =
      offsets.find((o) => clearance(o) >= 1.2) ??
      offsets.reduce((best, o) => (clearance(o) > clearance(best) ? o : best), 0);
    placed.push({ x: item.x, y, r: item.r });
    ys[i] = y;
  }
  return ys;
}

/** Outage times grouped into storms: a pause shorter than `joinMs` keeps the same storm going. */
export function storms(times: readonly number[], joinMs = 10 * 60_000): number[][] {
  const out: number[][] = [];
  for (const t of [...times].sort((a, b) => a - b)) {
    const last = out.at(-1);
    const prev = last?.at(-1);
    if (last !== undefined && prev !== undefined && t - prev < joinMs) last.push(t);
    else out.push([t]);
  }
  return out;
}

/** Rough width of a label in viewBox units (system sans, ~0.58em per character). */
const textWidth = (text: string, size: number): number => text.length * size * 0.58;

/**
 * The night as a meteogram: IST hours across; rows for verdicts (shape and colour by verdict, size
 * by severity), model outages (storm bands) and keep-watch checks; each crash a hatched gap.
 */
export function meteogram(night: NightView, startIso: string, endIso: string): Child {
  const start = Date.parse(startIso);
  const end = Date.parse(endIso);
  if (!(end > start)) return null;
  const x = (ms: number) =>
    round(
      M.left + ((Math.min(Math.max(ms, start), end) - start) / (end - start)) * (M.right - M.left),
    );
  const marks = night.marks.filter((m) => Number.isFinite(Date.parse(m.at)));

  const ticks = hourTicks(start, end).map(
    (t) =>
      html`<line
          x1="${x(t)}"
          x2="${x(t)}"
          y1="${M.gridTop}"
          y2="${M.gridBottom}"
          stroke="${HAIRLINE}"
          stroke-width="1"
        />
        <text x="${x(t)}" y="${M.axisY}" text-anchor="middle" font-size="11" fill="${MUTED}"
          >${IST_HOUR.format(t)}</text
        >`,
  );

  const rowLabel = (text: string, y: number) =>
    html`<text x="0" y="${y + 4}" font-size="12" fill="${MUTED}">${text}</text>`;
  const separators = [116, 170].map(
    (y) =>
      html`<line
        x1="0"
        x2="${M.right}"
        y1="${y}"
        y2="${y}"
        stroke="${HAIRLINE}"
        stroke-width="1"
      />`,
  );

  // Verdicts: a swarm of shapes, biggest (most severe) placed first so they sit on the line.
  const verdicts = marks.filter((m) => VERDICT_KINDS.includes(m.kind));
  const items = verdicts.map((m) => ({ x: x(Date.parse(m.at)), r: severityRadius(m.severity) }));
  const ys = swarm(items, M.verdictSpread);
  const verdictDots = verdicts.map((m, i) => {
    const item = items[i];
    if (item === undefined) return null;
    const label = m.severity === undefined ? m.label : `${m.severity}: ${m.label}`;
    return html`<g>
      <title>${label}</title>
      ${verdictGlyph(m.kind as VerdictKind, item.x, round(M.verdictY + (ys[i] ?? 0)), item.r)}
    </g>`;
  });

  // Model outages: storms as soft bands, each refused call a short stroke inside it.
  const outageTimes = marks.filter((m) => m.kind === 'outage').map((m) => Date.parse(m.at));
  const stormBands = storms(outageTimes).map((storm) => {
    const x1 = x(storm[0] ?? start);
    const x2 = x(storm.at(-1) ?? start);
    const width = Math.max(x2 - x1, 6);
    const label = storm.length === 1 ? '1 refused call' : `${storm.length} refused calls`;
    const fits = storm.length > 1 && width >= textWidth(label, 10.5) + 12;
    return html`<g>
      <title>${label}</title>
      <rect
        x="${round(x1 - 3)}"
        y="${M.outageY - 13}"
        width="${round(width + 6)}"
        height="26"
        rx="6"
        fill="${STORM}"
        opacity="0.2"
      />
      ${storm.map(
        (t) =>
          html`<line
            x1="${x(t)}"
            x2="${x(t)}"
            y1="${M.outageY - 8}"
            y2="${M.outageY + 8}"
            stroke="${STORM}"
            stroke-width="1.2"
            opacity="${fits ? 0.35 : 0.9}"
          />`,
      )}
      ${
        fits
          ? html`<text
              x="${round(x1 + width / 2)}"
              y="${M.outageY + 4}"
              text-anchor="middle"
              font-size="10.5"
              font-weight="600"
              fill="${INK}"
              stroke="#e3e6eb"
              stroke-width="4"
              stroke-linejoin="round"
              paint-order="stroke"
              >${label}</text
            >`
          : null
      }
    </g>`;
  });

  // Keep-watch: one tick per SonarQube re-check; a check that could not reach SonarQube is hollow.
  const watchTicks = marks
    .filter((m) => m.kind === 'watch')
    .map((m) => {
      const wx = x(Date.parse(m.at));
      const blind = m.label.includes('could not be read');
      return html`<g>
        <title>${m.label}</title>
        <rect
          x="${round(wx - 1.5)}"
          y="${M.watchY - 7}"
          width="3"
          height="14"
          rx="1.5"
          fill="${blind ? PAPER : MUTED}"
          stroke="${MUTED}"
          stroke-width="${blind ? 1 : 0}"
        />
      </g>`;
    });

  // The gaps: hatched across every row, the length written above.
  const gapShapes = night.gaps.map((g) => {
    const x1 = x(Date.parse(g.from));
    const x2 = x(Date.parse(g.to));
    const width = Math.max(x2 - x1, 2);
    const head = `Offline ${hm(g.seconds)}`;
    const tail = ' · resumed from checkpoint';
    const labelWidth = textWidth(head, 12) + textWidth(tail, 11);
    const mid = x1 + width / 2;
    const lx = round(Math.min(Math.max(mid - labelWidth / 2, 0), M.width - labelWidth));
    return html`<g>
      <title>${head}: the court was down from its last step until it resumed</title>
      <rect
        x="${x1}"
        y="${M.gridTop - 8}"
        width="${round(width)}"
        height="${M.gridBottom - M.gridTop + 8}"
        fill="${PAPER}"
      />
      <rect
        x="${x1}"
        y="${M.gridTop - 8}"
        width="${round(width)}"
        height="${M.gridBottom - M.gridTop + 8}"
        fill="url(#mg-hatch)"
      />
      <line
        x1="${x1}"
        x2="${x1}"
        y1="${M.gridTop - 8}"
        y2="${M.gridBottom}"
        stroke="${MUTED}"
        stroke-width="1"
        stroke-dasharray="3 3"
      />
      <line
        x1="${round(x1 + width)}"
        x2="${round(x1 + width)}"
        y1="${M.gridTop - 8}"
        y2="${M.gridBottom}"
        stroke="${MUTED}"
        stroke-width="1"
        stroke-dasharray="3 3"
      />
      <text x="${lx}" y="${M.gridTop - 16}" font-size="12" fill="${INK}"
        ><tspan font-weight="600">${head}</tspan
        ><tspan font-size="11" fill="${MUTED}">${tail}</tspan></text
      >
    </g>`;
  });

  // Restarts not already shown as a gap: a dashed line.
  const gapEnds = night.gaps.map((g) => Date.parse(g.to));
  const restarts = marks
    .filter((m) => m.kind === 'restart')
    .filter((m) => gapEnds.every((t) => Math.abs(Date.parse(m.at) - t) > 5 * 60_000))
    .map((m) => {
      const rx = x(Date.parse(m.at));
      return html`<g>
        <title>${m.label}</title>
        <line
          x1="${rx}"
          x2="${rx}"
          y1="${M.gridTop - 8}"
          y2="${M.gridBottom}"
          stroke="${MUTED}"
          stroke-width="1"
          stroke-dasharray="2 3"
        />
      </g>`;
    });

  const verdictCount = verdicts.filter((m) => m.kind !== 'fixed').length;
  const fixedCount = verdicts.length - verdictCount;
  const summary = [
    `The night from ${IST_HOUR.format(start)} to ${IST_HOUR.format(end)} IST: ${verdictCount} verdicts`,
    fixedCount > 0 ? `${fixedCount} fixed` : '',
    `${outageTimes.length} model outages`,
    night.downSeconds > 0 ? `offline ${hm(night.downSeconds)}` : '',
  ]
    .filter((s) => s !== '')
    .join(', ');

  return html`<svg
    viewBox="0 0 ${M.width} ${M.height}"
    width="100%"
    role="img"
    aria-label="${summary}"
    font-family="inherit"
  >
    <defs>
      <pattern
        id="mg-hatch"
        patternUnits="userSpaceOnUse"
        width="7"
        height="7"
        patternTransform="rotate(45)"
      >
        <line x1="0" y1="0" x2="0" y2="7" stroke="#c3c7cf" stroke-width="2" />
      </pattern>
    </defs>
    ${separators} ${ticks}
    <text x="0" y="${M.axisY}" font-size="11" fill="${MUTED}">IST</text>
    ${rowLabel('Verdicts', M.verdictY)} ${rowLabel('Model outages', M.outageY)}
    ${rowLabel('Keep-watch', M.watchY)} ${gapShapes} ${restarts} ${stormBands} ${watchTicks}
    ${verdictDots} ${meteogramLegend()}
  </svg>`;
}

/** The key under the chart: each shape once, then size, storm and gap. */
function meteogramLegend(): Child {
  const y = M.legendY;
  const parts: Child[] = [];
  let cx: number = M.left;
  const entry = (glyph: (gx: number) => Child, text: string, glyphWidth = 12) => {
    parts.push(glyph(cx + glyphWidth / 2));
    parts.push(
      html`<text x="${round(cx + glyphWidth + 5)}" y="${y + 4}" font-size="11" fill="${MUTED}"
        >${text}</text
      >`,
    );
    cx = round(cx + glyphWidth + 5 + textWidth(text, 11) + 18);
  };
  entry((gx) => verdictGlyph('safe', gx, y, 4.5), 'safe');
  entry((gx) => verdictGlyph('unsure', gx, y, 4.5), 'needs you');
  entry((gx) => verdictGlyph('exploitable', gx, y, 4.5), 'exploitable');
  entry((gx) => verdictGlyph('fixed', gx, y, 5), 'fixed');
  entry(
    (gx) =>
      html`<circle cx="${gx - 4}" cy="${y}" r="2.5" fill="${MUTED}" /><circle
          cx="${gx + 4}"
          cy="${y}"
          r="5"
          fill="${MUTED}"
        />`,
    'bigger = more severe',
    16,
  );
  entry(
    (gx) =>
      html`<rect
        x="${gx - 8}"
        y="${y - 6}"
        width="16"
        height="12"
        rx="3"
        fill="${STORM}"
        opacity="0.35"
      />`,
    'model refused',
    16,
  );
  entry(
    (gx) =>
      html`<rect
        x="${gx - 8}"
        y="${y - 6}"
        width="16"
        height="12"
        fill="url(#mg-hatch)"
        stroke="${MUTED}"
        stroke-width="0.6"
        stroke-dasharray="2 2"
      />`,
    'offline',
    16,
  );
  return parts;
}

/** A thin confidence bar, 0–100%. */
export function meter(confidence: number | null): Child {
  if (confidence === null) return null;
  const width = round(Math.max(0, Math.min(1, confidence)) * 100);
  return html`<svg class="meter" viewBox="0 0 100 6" preserveAspectRatio="none" aria-hidden="true">
    <rect class="meter-track" width="100" height="6" rx="3" />
    <rect class="meter-fill" width="${width}" height="6" rx="3" />
  </svg>`;
}

/** The court's mark: scales inside a ring. */
export function scalesMark(className = 'mark-scales'): Child {
  return html`<svg class="${className}" viewBox="0 0 48 48" aria-hidden="true">
    <circle cx="24" cy="24" r="22" />
    <path
      d="M24 11v24M15 35h18M13 16h22M24 11l-1.5 2.5h3zM13 16l-5 10h10zM35 16l-5 10h10zM8 26a5 3 0 0 0 10 0M30 26a5 3 0 0 0 10 0"
    />
  </svg>`;
}
