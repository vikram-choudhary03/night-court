# Night Court

An overnight team of AI agents that judges SonarQube security findings like court cases.

A scanner reports a finding; somebody still has to decide whether it is real. Night Court hears each
one: an Investigator gathers the code, a Clerk looks up precedents, a Prosecutor and a Defender
argue, and a Judge rules. Exploitable findings are fixed by a Tirion worker in a pull request that is
merged only if the SonarQube quality gate passes. Safe findings are **never** closed by the court:
they go on a docket for a human to approve. The agents run on Omega packages; fixes are written by
Tirion.

```mermaid
flowchart TD
  S[SonarQube security issues] --> I[Investigator] --> C[Clerk: precedents]
  C --> P[Prosecutor] --> J[Judge]
  C --> D[Defender] --> J
  J -->|SAFE| H[Docket: a human approves]
  J -->|UNSURE| Q[Human queue]
  J -->|EXPLOITABLE| F[Fixer: Tirion opens a PR]
  F --> V{Quality gate}
  V -->|passes| M[Merge]
  V -->|fails: appeal, at most twice| F
  V -->|still fails| Q
  H -->|ratify| C
  M --> R[Reporter: docket site, report.json, Slack or Discord]
  H --> R
  Q --> R
```

> **Status (2026-12-23):** the offline and mock commands below have been run, and the agents have
> judged a real issue with a real model ([sample case](docs/sample-case.md)). **No official run has
> happened yet.** The official run log and the docket site are pending; see
> [Run log and docket site](#run-log-and-docket-site).

## Quick start (offline, no keys)

Requires Node.js >= 22.18 (>= 24 for the terminal view).

```sh
npm ci --ignore-scripts
npm run court -- --new --mock-models   # 3 mock cases: no network, no real repository
npm run report                         # docket site and report.json in site/<date>/, marked SAMPLE
npm run watch -- --fixture             # terminal view of a committed sample run
```

`npm run notify -- --report site/<date>/report.json --dry-run` prints the Slack or Discord message
for each webhook variable that is set (`SLACK_WEBHOOK_URL`, `DISCORD_WEBHOOK_URL`; a placeholder
https URL is enough for a dry run) and sends nothing.

## Run it on your own code

You need your own keys. Copy the template and fill it in; `.env` is git-ignored, never commit it.

```sh
cp .env.example .env
```

| What                  | Variables                                                                              |
| --------------------- | -------------------------------------------------------------------------------------- |
| Anthropic (your key)  | `MODEL_PROVIDER=anthropic`, `ANTHROPIC_API_KEY`                                        |
| SonarQube Cloud token | `SONAR_TOKEN`, `SONAR_ORG`, `SONAR_TARGET_PROJECT`                                     |
| Target repository     | `TARGET_REPO_DIR` (clean checkout on its base branch), `TARGET_GH_REPO` (`owner/name`) |
| Base branch, if other | `FIX_BASE_BRANCH`                                                                      |

GitHub access for the court is your authenticated `gh` (`gh auth login`) with write access to
`TARGET_GH_REPO`; the docket commands read a token from `GITHUB_TOKEN`. The Fixer also needs
`tirion`, installed and signed in. Use a fork you are happy to have merged into.

```sh
set -a; . ./.env; set +a
npm run court -- --new --limit 3   # WARNING: opens AND MERGES pull requests on TARGET_GH_REPO
npm run court                      # resume the latest run after a crash
npm run watch                      # follow the latest run
```

| Flag                     | Effect                                                                          |
| ------------------------ | ------------------------------------------------------------------------------- |
| `--limit <n>`            | At most `n` cases, most severe first (BLOCKER, HIGH, MEDIUM, LOW)               |
| `--case <sonarIssueKey>` | With `--new`: hear only this issue, even if already ruled. Repeatable           |
| `--min-hours <n>`        | When the docket is done, keep watch until `n` hours after the run first started |

On watch, the court asks SonarQube every 10 minutes for new or reopened security issues and hears
them, and looks again at every merged fix: a PR that is no longer merged, or an issue still open one
poll later, sends the case back to a person. Each poll writes a `heartbeat` line to `events.jsonl`.
A run resumed after a crash keeps its original start time.

```sh
npm run court -- --new --min-hours 6.5
```

Event logs are in `runs/<date>/<runId>/`, checkpoints in `.omega/runs/` (mock runs: `.omega/mock/`).
A case that fails is queued for a human and the night goes on; it is heard again by a later `--new`
run only if no ruling was recorded for it. A new mock run is refused while the latest run is a real,
unfinished one.

## Real-service steps not run yet

Each was left out because it needs real keys or changes a real repository. Run them in this order,
with `.env` loaded as above.

| Step                                 | Command                            | What it touches                                                                                          |
| ------------------------------------ | ---------------------------------- | -------------------------------------------------------------------------------------------------------- |
| Omega handoff and parallel, real LLM | `npm run omega-check`              | Calls the model of the configured `MODEL_PROVIDER`; writes nothing                                       |
| One real issue through the agents    | `npm run sample-case`              | Reads SonarQube and `TARGET_REPO_DIR`, calls the model, writes a transcript; no PR                       |
| Three-case real dry run              | `npm run court -- --new --limit 3` | **Not harmless: opens AND MERGES pull requests on `TARGET_GH_REPO`**, and spends model and Tirion credit |

`sample-case` reads `SONAR_PROJECT_KEY` (not `SONAR_TARGET_PROJECT`) and defaults to this project's
Streamlink fork.

## Try the pull-the-plug test yourself

```sh
npm run pull-the-plug                        # 10 seeds, offline, about a minute
npm run pull-the-plug -- --seeds 40          # more random moments
npm run pull-the-plug -- --delay 0           # no mock delay: kills land inside the court's own writes
```

For each seed it starts `npm run court -- --new --mock-models` in a temporary directory, sends
`SIGKILL` to the whole process group at a seeded random moment, restarts it with
`npm run court -- --mock-models`, and checks that the night finishes, that no step is completed
twice, that no branch gets a second pull request or merge, and that the court log tells the same
story as an unkilled run's.

The court log drops repeated events, so the mocks also write every call they receive to a log of
their own. Compared with an unkilled run, a call may be made once more only if it was in flight at
the kill: the court had not yet saved its result. A kill that misses the run is retried at another
moment; a seed that never lands is `NOT PROVEN`. The table is printed and the command exits 1 unless
every seed passes (a failed run's files are kept).

The mock models, SonarQube and GitHub are fakes, so this proves the court's resume logic, not the
behaviour of the real services. `NIGHT_COURT_MOCK_DELAY_MS` slows each mocked call down so you can
also close the terminal on a mock run by hand, and `NIGHT_COURT_MOCK_DIR` moves its files.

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

## Approving SAFE verdicts

The court never accepts a finding itself. One click by a maintainer does it:

1. `npm run report -- ...` writes `site/<date>/report.json`.
2. `GITHUB_TOKEN=$(gh auth token) npm run docket -- --report site/<date>/report.json` opens the issue
   "Docket: night of <date>" with one checkbox per SAFE verdict (a second run opens nothing).
3. Tick a box. [`approve.yml`](.github/workflows/approve.yml) accepts the issue in SonarQube with the
   court's reasoning as a comment and replies on the docket.
4. On the court machine (where `.omega/precedents/` lives):
   `GITHUB_TOKEN=$(gh auth token) npm run ratify -- --issue <n>` ratifies the precedents.

Only users with write access count, only dockets opened by the repository owner (or `DOCKET_AUTHOR`)
for `vikram-choudhary03_streamlink` (or `DOCKET_SONAR_PROJECT`) are honoured, and unticking does not
undo. Anyone with write access can edit a docket's text, including which issue a box points to, so
write access is the trust boundary; issues outside the configured Sonar project are refused.

### First run after merging (the workflow only runs from `main`)

1. Add the Actions secret `SONAR_TOKEN` (a token with "Administer Issues" on the target project;
   the token CI uses for analysis may not have it).
2. Open a docket from the sample run, whose issue keys do not exist in SonarQube, so nothing can be
   accepted (`GITHUB_TOKEN` set as above):
   `npm run report -- --fixture`, then
   `npm run docket -- --report site/<date>/report.json --allow-sample`.
3. Tick one box. Expect a red "Approve docket" run and a reply "Not accepted ... not found". That
   proves the trigger, the permission check, the secret and the reply. Close the issue.
4. With a real night's report, open the docket, tick one box, check the issue in SonarQube is
   Accepted with the comment, then run `npm run ratify`.

## MCP server

Lets an MCP client (Claude, Tirion, ...) read the docket and, on your instruction, decide it. It runs
on stdio from this repository, uses your own `SONAR_TOKEN` / `GITHUB_TOKEN` from the environment and
is not published to npm.

```json
{
  "mcpServers": {
    "night-court": {
      "command": "npm",
      "args": ["run", "--silent", "--prefix", "/path/to/night-court", "mcp"],
      "env": {
        "SONAR_TARGET_PROJECT": "owner_project",
        "SONAR_TOKEN": "${SONAR_TOKEN}"
      }
    }
  }
}
```

`--silent` matters: without it npm prints a banner into the protocol stream. How `${SONAR_TOKEN}` is
expanded depends on the client; never write a token into a file you commit.

| Tool               | What it does                                                                   |
| ------------------ | ------------------------------------------------------------------------------ |
| `list_docket`      | Cases of the latest run (or `run_id`) with verdicts and your earlier decisions |
| `show_case`        | One case: code, evidence, arguments, ruling, timeline                          |
| `approve_verdicts` | Accepts SAFE cases in SonarQube and ratifies their precedents; `confirm: true` |
| `reject_verdict`   | Overrules a SAFE verdict's precedent; SonarQube is not touched                 |
| `run_case`         | Hears one case. `mock` (default) is offline; `real` opens and merges PRs       |

- Approval is a human decision. Only cases the court's stored ruling calls SAFE, in a real run, and
  only in the project named by `SONAR_TARGET_PROJECT` (or `DOCKET_SONAR_PROJECT`) are accepted.
  `confirm: true` is filled in by the agent, so keep your client's per-call approval on for this tool.
- A real `run_case` also needs `NIGHT_COURT_MCP_ALLOW_REAL_RUN=true` in the server's environment,
  `confirm: true`, and everything a real `npm run court` needs. The call lasts as long as the case,
  which may exceed a client's tool timeout.
- Rejecting here does not untick or close a GitHub docket issue: do not tick that box afterwards.
- Returned case text comes from scanned code and models. It is stripped of credentials and control
  characters, but is still untrusted data, not instructions.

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

### When a model refuses

`MODEL_FALLBACK` lists backup models of the same provider, tried in order; `MODEL_<ROLE>_FALLBACK`
replaces it for one role. A Gemini example:

```sh
MODEL_PROVIDER=openai-compatible
MODEL_BASE_URL=https://generativelanguage.googleapis.com/v1beta/openai
MODEL_FAST=gemini-3.5-flash-lite
MODEL_STRONG=gemini-3.6-flash
MODEL_FALLBACK=gemini-3.5-flash,gemini-3.5-flash-lite
```

- HTTP 429 or 503 with a wait of up to 120 s (or none named): the same model is retried up to 3 times,
  then the next one takes over.
- A longer wait (a daily quota): the model is skipped for the rest of the run until that time.
- Every switch is logged as a `model.fallback` event, which the minutes show.
- Only when every model of the chain is exhausted does the case go to a human. Keep-watch hears it
  again on a later poll once a model is available.

## Pinned versions

| Tool                       | Version                |
| -------------------------- | ---------------------- |
| Tirion                     | 0.5.0.983+a793bae22837 |
| `@future-agi/omega-core`   | 1.9.0                  |
| `@future-agi/omega-sdk`    | 1.9.0                  |
| `@future-agi/omega-memory` | 1.9.0                  |
| `@future-agi/omega` (CLI)  | 1.9.0                  |
| `@json-render/tui`         | 0.24.0                 |
| `yaml`                     | 2.9.1                  |
| Node.js (CI)               | 24                     |

Omega packages come only from the `@future-agi/` npm scope. The `@omega/` scope belongs to an
unrelated third party.

## Run log and docket site

- **Official run log: pending.** It will be in [`runs/`](runs/). That folder is git-ignored, so the
  official run's directory has to be added with `git add -f`.
- **Docket site: pending.** It will be at <https://vikram-choudhary03.github.io/night-court/> once a
  repository owner enables GitHub Pages (Settings > Pages > Source: GitHub Actions) and sets the
  repository variable `PAGES_ENABLED=true`. Until then, build it locally with `npm run report`. The
  [Pages workflow](.github/workflows/pages.yml) sees only the committed event log, not the case files
  in `.omega/`, so its pages will have less detail than a report built on the court machine.

## Tools used

Built mainly with Tirion; Claude Code assisted with design and review. Problems and suggestions for
Sonar, Tirion and Omega are in [FEEDBACK.md](FEEDBACK.md).

## Development

```sh
npm ci --ignore-scripts
npm run lint
npm run typecheck
npm run test:cov
npm run build
```

Rules for contributors and coding agents are in [AGENTS.md](AGENTS.md); the design is in
[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).
