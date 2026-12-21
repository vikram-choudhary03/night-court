# P3 spike: Tirion as an unattended headless worker

Date: 2026-12-21. Tirion `0.5.0.983+a793bae22837`, provider `claude_code` (Claude Team plan),
Linux. Target: Streamlink fork checkout at `35e8cc36`, local branch `nightcourt/spike-test`
(deleted afterwards, never pushed).

**Result: it works.** One full run finished unattended with exit 0. One run was killed with SIGTERM
after 4 s, exited 143, and was resumed in the same session to exit 0. No permission prompt, hang or
denial in either run.

## How to reproduce

```sh
TARGET_REPO_DIR=/path/to/streamlink npx tsx spikes/tirion/run-fix.ts                 # full run
TARGET_REPO_DIR=/path/to/streamlink npx tsx spikes/tirion/run-fix.ts --kill-after=4  # kill + resume
```

The script creates (or reuses) branch `nightcourt/spike-test` and refuses to switch away from a dirty
tree. It spawns `tirion` with an allowlisted environment (PATH, HOME, locale, XDG and TMPDIR only; no
keys or tokens) and writes the result-json, stdout and stderr under `.omega/spike-tirion/<stamp>/`
(git-ignored). Tirion authenticates from its own store in `~/.tirion`, so the child needs no key in
its environment. The script does not undo the edits: reset the target checkout yourself afterwards.

Tasks given to the agent: add a Google-style docstring to `random_token` in
`src/streamlink/utils/random.py` (full run), and to `pad_pkcs5` and `unpad_pkcs5` in
`src/streamlink/utils/crypto.py` (kill + resume run).

Tests: `run-fix.test.ts` covers exit mapping, argument building, the env allowlist and the zod schema
(fixtures trimmed from the real result files). `run-fix.main.test.ts` runs `main()` end to end,
including kill + resume, against a temporary git repo and a fake `tirion` shell script on PATH that
mimics the real one's stderr line, result file and SIGTERM → 143 behaviour.

## Flags

Every flag in the brief exists under that name in 0.5.0.983 and worked as written:

| Flag                                        | Status | Notes                                                                                      |
| ------------------------------------------- | ------ | ------------------------------------------------------------------------------------------ |
| `--prompt -`                                | works  | Reads UTF-8 stdin. Without `-`, piped stdin is prepended to the first prompt.              |
| `--cd <DIR>` (`-C`)                         | works  | Workspace, settings and session store are resolved from `DIR`.                             |
| `--mode build`                              | works  | Values: ask, plan, build, orchestrate, freehand.                                           |
| `--format result-json`                      | works  | One aggregate JSON object on stdout after the run, identical to `--result-file`.           |
| `--result-file <FILE>`                      | works  | Also written for a killed run (exit 143, `outcome.status: "cancelled"`).                   |
| `--max-model-requests 15`                   | works  | **Per turn**, not per session. Echoed as `effective_restrictions.max_model_requests`.      |
| `--timeout 900`                             | works  | Wall clock for the whole run. On expiry it exits **143**, the same code as SIGTERM.        |
| `--prompt-permission-mode allow-and-record` | works  | Already the default. Other values: `auto-approve-ask`, `fail-on-ask`.                      |
| `--allow-network=github.com`                | works  | Comma-separated host list. A bare flag allows every host. Not exercised (no network asks). |

Differences from the brief:

- **Resume syntax.** Resume headless with `tirion --resume <session_id> --prompt - ...`, which adds a
  new turn (`turn-2`) to the same session. `tirion sessions resume <id>` opens the TUI, so a worker
  can't use it. Resuming does not continue the cut-off turn on its own: it needs a prompt (the script
  sends "You were interrupted. Continue..."). The hint Tirion prints on SIGTERM
  (`next: continue it in the session with tirion --resume sess_...`) leaves out `--prompt`, and
  without it a TUI opens.
- **Exit codes** (`tirion --help`, "Exit codes"): `0` success, `1` "the operation failed" (the brief
  calls this "incomplete"), `2` usage error, `3` not found, `75` connection lost and safe to rerun,
  `130` SIGINT, `143` SIGTERM **or `--timeout` expiry**. `classifyExit()` maps these to `done`,
  `incomplete`, `usage-error`, `not-found`, `retry-safe` and `killed`, and a signal death with no
  code also maps to `killed`. `isRetryable()` is true for `retry-safe` and `killed`. To tell a timeout
  from a kill, read the result file, not the exit code.
- Related flags worth knowing for the Fixer: `--session-id <id>` plus `--resume-existing` (the caller
  picks the session id up front, so a crash before the first stderr line still leaves a resumable
  handle), `--ephemeral` (no session log, cannot be resumed), `--output-schema`,
  `--output-last-message`, `--in-process`, `--shell-sandbox required`, `--no-subagents`, `-q`.

## result-json (schema_version 1)

Real top-level keys: `schema_version, session_id, outcome{status}, exit_code, exit_classification,
turn_ids, final_text, stop_reason, tools{calls,successes,errors,denials},
permissions{mode,auto_approved,denied}, provider, configured_model, effective_model, model_steps,
sandbox_degraded, approval_bypass, effective_restrictions, usage`.

- `usage` is **nested**: `usage.session` (cumulative across turns), `usage.turn` (this turn only) and
  `usage.pricing_status[]`. Each totals object has `input_tokens`, `output_tokens`,
  `reasoning_output_tokens`, `cached_input_tokens`, `cache_write_input_tokens`,
  `estimated_usd_micros`, `subscription_covered_usd_micros`, `provider_request_attempts`, and a large
  `provider_requests[]` with one record per model request. There is no `total_tokens`.
- `outcome.status` values seen: `completed` and `cancelled`. `exit_classification` values seen:
  `success` and `cancelled`.
- A cancelled run **omits** `stop_reason`, `effective_model`, `turn_ids` and `final_text`, so the zod
  schema treats them as `nullish`. `TirionResultSchema` in `run-fix.ts` is loose: it checks the
  fields we use and passes the rest through.
- stderr always opens with `tirion: session sess_<hex>`, even with `--format result-json`. The script
  falls back to that line when no result file exists.

## Runs observed

| Run                  | Exit | Class                 | Wall (script) | Tirion's own clock | Model (configured → effective) | Tools (errors) | Input tokens (cached) | Output tokens | Est. USD\* |
| -------------------- | ---- | --------------------- | ------------- | ------------------ | ------------------------------ | -------------- | --------------------- | ------------- | ---------- |
| Full                 | 0    | success / completed   | 11.7 s        | 10 s               | sonnet-5-5 → **haiku-5-5**     | 3 (0)          | 79,491 (39,333)       | 978           | 0.084      |
| Killed (SIGTERM @4s) | 143  | cancelled / cancelled | 4.4 s         | 3 s                | sonnet-5-5 → (omitted)         | 1 (0)          | 18,216 (10,509)       | 118           | 0.033      |
| Resumed (turn-2)     | 0    | success / completed   | 15.2 s        | 14 s               | sonnet-5-5 → sonnet-5-5        | 6 (3)          | 103,250 (turn)        | 1,361 (turn)  | 0.064      |
| Session after resume | n/a  | n/a                   | n/a           | n/a                | n/a                            | n/a            | 121,466 (102,247)     | 1,479         | 0.097      |

\*`usd_origin: local_estimate`. All of it is `subscription_covered_usd_micros` on the Team plan.

- The full run made 5 provider requests (4 model steps) and added a 9-line docstring with no other
  changes.
- Kill + resume: SIGTERM is graceful ("stopping after the current step... send the signal again to
  exit now"). The process exited 143 about 0.4 s after the signal and still wrote the result file.
  `--resume` reopened `sess_e9210463915afc27` (same id, `turn-2`). `usage.session` on resume is
  cumulative: 18,216 + 103,250 = 121,466 input tokens. The resumed turn finished the edit (17 lines
  across both functions).
- The 3 tool errors in the resumed turn were all recovered by the agent itself. In order:
  `apply_patch` refused because the file had not been read this session ("no read_slice snapshot");
  a chained shell check was skipped because that patch failed; and `python` is not on PATH (exit
  127), so it retried with `python3`.

## Permissions and sandbox

- Both runs reported `permissions.auto_approved: 0` and `denied: 0`, with no `permission:` lines on
  stderr and `tools.denials: 0`. Reading files, patching, and sandboxed `python3`/`git diff` shell
  commands all ran without an ask. `sandbox_degraded: false` and `approval_bypass: false`.
- No network ask happened, so `--allow-network=github.com` was accepted but not exercised.
- Nested launch works: the spike ran inside another Tirion session (with that session's escalation
  for network and `~/.tirion` writes). The child got none of the parent's `TIRION_SANDBOX*` variables,
  because of the env allowlist.

## Gotchas for the Fixer

1. **Silent model downshift.** With `configured_model` claude-sonnet-5-5, the full run's
   `effective_model` was claude-haiku-5-5. Cost-aware routing picks the model per turn, and the only
   place it shows is the result file and the stderr summary. To pin quality, check `effective_model`
   or look into `--build-base-model` and model profiles.
2. **143 is ambiguous**: timeout, SIGTERM, and an update stopping the process all give 143. Read
   `outcome.status` / `exit_classification`.
3. **Resume needs a prompt** and is a new turn. Keep the original task text and resend a "continue"
   prompt with `--resume <id> --prompt -`. To get a resumable handle before any output, pass
   `--session-id` with an id the Fixer chooses.
4. `--max-model-requests` limits each turn. A resume gets a fresh budget of 15.
5. `--result-file` is the reliable channel. stdout carries the same JSON, but parse the file.
6. Untested: what a kill does to edits made before it. Here the kill landed after one `grep` and
   before any edit. Tirion has no reason to roll back files, so the Fixer should treat the checkout
   as possibly dirty after a kill and let the resumed turn (or a reset) settle it.
7. Keep the whole worker run outside the caller's OS sandbox, or allow its network and `~/.tirion`
   writes. Tirion needs both to reach the provider and store the session.
