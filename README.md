Night Court: an overnight team of AI agents (built on Omega, fixes written by Tirion) that judges SonarQube security issues like court cases.

## Development

Requires Node.js >= 22.18 (Node >= 24 for the terminal view).

```sh
npm ci
npm run lint
npm run test:cov
npm run watch -- --fixture   # live terminal view of the committed fixture run
npm run report -- --fixture  # static docket site and report.json in site/<date>/
```

Copy `.env.example` to `.env` and fill in your own keys. `.env` is git-ignored; never commit it.

Rules for contributors and coding agents are in [AGENTS.md](AGENTS.md); the design is in
[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

## Running the court

```sh
npm run court -- --new --mock-models   # offline dry run: 3 mock cases, no network, no real repo
npm run court                          # resume the latest run after a crash
npm run watch                          # follow the latest run
```

A real run opens and **merges** pull requests on `TARGET_GH_REPO`. It needs `MODEL_PROVIDER`
(not `mock`) and its key, `SONAR_TOKEN`, `SONAR_ORG`, `SONAR_TARGET_PROJECT`, `TARGET_REPO_DIR`
(a clean checkout of the target, on its base branch) and `TARGET_GH_REPO` (`owner/name`), plus
`tirion` and an authenticated `gh`. The three-case run, with `.env` filled in:

```sh
set -a; . ./.env; set +a; npm run court -- --new --limit 3
```

Event logs are in `runs/<date>/<runId>/`, checkpoints in `.omega/runs/` (mock runs: `.omega/mock/`).
A case that fails is queued for a human and the night goes on; it is heard again by a later `--new`
run only if no ruling was recorded for it.

## Nightly schedule

```sh
set -a; . ./.env; set +a; npm run night   # stays running; starts the court at 22:00 Asia/Kolkata
npm run night -- --once --mock-models     # one check, offline mock court
```

Omega's scheduler decides that tonight is due: `omega durable-task due-run` (CLI `@future-agi/omega`,
cookbook recipe 41) queues one paused marker run per night in `.omega/runs.sqlite`. Only the process
that queued it starts the court, so a restart or a second worker does not start it again. `omega
worker` is not used: it drives agents, not our court workflow, so `npm run night` is the worker.

- A night may start from 22:00 to 04:00 IST. A worker started later waits for the next 22:00.
- A night is started at most once. If the court fails or the machine dies, resume it with
  `npm run court`; otherwise the next night finishes it before starting its own, and starts no new
  run while it stays unfinished.
- If another court process is running at 22:00, that night's court does not start.
- Nothing is installed on the machine. Keep `npm run night` running (for example in `tmux`), or call
  `npm run night -- --once` from a scheduler of your choice.
- Dry runs (`--mock-models`) use their own store, `.omega/mock/runs.sqlite`.

## Model providers

Set `MODEL_PROVIDER` to choose the model backend (see `.env.example`):

- `anthropic` (default): needs `ANTHROPIC_API_KEY` (or `MODEL_API_KEY`). `MODEL_FAST` / `MODEL_STRONG`
  default to `claude-haiku-5-5` / `claude-sonnet-5-5`.
- `openai-compatible`: any `/chat/completions` endpoint (Gemini, Groq, OpenRouter, ...). Needs
  `MODEL_BASE_URL`, `MODEL_API_KEY`, `MODEL_FAST` and `MODEL_STRONG`.
- `mock`: deterministic scripted model, no network and no key (for tests and `--mock-models` dry runs).

Investigator, clerk and reporter use `MODEL_FAST`; prosecutor, defender and judge use `MODEL_STRONG`.
Override one role with `MODEL_INVESTIGATOR`, `MODEL_PROSECUTOR`, `MODEL_DEFENDER`, `MODEL_JUDGE`,
`MODEL_CLERK` or `MODEL_REPORTER`. Agents build models through `src/models/` and never name a provider.

## Pinned versions

| Tool                       | Version   |
| -------------------------- | --------- |
| `@future-agi/omega-core`   | 1.9.0     |
| `@future-agi/omega-sdk`    | 1.9.0     |
| `@future-agi/omega-memory` | 1.9.0     |
| `@future-agi/omega` (CLI)  | 1.9.0     |
| `@json-render/tui`         | 0.24.0    |
| Tirion                     | 0.5.0.983 |
| Node.js (CI)               | 24        |

Omega packages come only from the `@future-agi/` npm scope. The `@omega/` scope belongs to an
unrelated third party.

## Tools used

Built mainly with Tirion; Claude Code assisted with design and review.
