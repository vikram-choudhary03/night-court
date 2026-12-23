# Sponsor tool feedback

A running list of problems and surprises with the sponsor tools, kept from day 1. It feeds the
hackathon feedback form.

**Entry format** (every new finding about Sonar, Tirion or Omega):

- **Date** and **tool + exact version**
- **Docs say:** link or quote. "Not captured" means we have no quote and say so rather than guess.
- **What happened:** the exact command and trimmed output
- **Repro:** minimal steps
- **Workaround:** what we did
- **Severity:** blocker / major / minor
- **Evidence:** raw logs, outputs and small repro scripts under
  [`docs/feedback-evidence/<tool>-<short-name>/`](docs/feedback-evidence/). No secrets; local paths
  are shown as `<workspace>/`.

Versions used throughout: Tirion `0.5.0.983+a793bae22837`; Omega `@future-agi/omega-core`, `-sdk` and
`-memory` `1.9.0`; SonarQube Cloud (Free plan, "Sonar way" gate, as of 2026-12-21).

## Top asks

- **Sonar:** say on the PR when a gate condition was skipped (S2); make the SonarQube loop usable on the
  free plan or say clearly that it is not (S4).
- **Tirion:** never run on a different model without failing or saying so (T3); do not leave a cloned
  repository broken (T2); say which part of a held command caused the hold (T9, T10).
- **Omega:** make quarantine work as documented and give it a reviewed release path (O1, O9); publish
  cookbook recipes with installable package names (O2).

## Sonar

### S1. "Sonar way" still gates on hotspot review after hotspots were migrated to issues

- **Date / version:** 2026-12-21, SonarQube Cloud Free, "Sonar way" gate.
- **Docs say:** Sonar's announcement: "We've decided to phase out the concept of Security Hotspots."
  Migrated items are tagged `former-hotspot`. (Link not captured.)
- **What happened:** the gate for night-court PR #1 still lists a hotspot condition, while the hotspot
  API is empty and the 30 migrated items are issues:
  ```
  $ curl -s ".../api/qualitygates/project_status?projectKey=vikram-choudhary03_night-court&pullRequest=1"
  "metricKey": "new_security_hotspots_reviewed" ... "actualValue": "100.0"
  $ curl -s ".../api/hotspots/search?projectKey=vikram-choudhary03_streamlink"
  {"paging":{"pageIndex":1,"pageSize":100,"total":0},"hotspots":[],"components":[]}
  $ curl -s ".../api/issues/search?componentKeys=vikram-choudhary03_streamlink&tags=former-hotspot&ps=1"
  paging total: 30
  ```
- **Repro:** call the three endpoints above on any project analysed after the migration.
- **Workaround:** none needed; the condition always reads 100%. It is just misleading.
- **Suggestion:** drop the hotspot condition from "Sonar way" once a project's hotspots are migrated.
- **Severity:** minor.
- **Evidence:** [`sonar-hotspot-gate-condition/`](docs/feedback-evidence/sonar-hotspot-gate-condition/)

### S2. Under Automatic Analysis, "Sonar way" has no coverage condition and no coverage

- **Date / version:** 2026-12-21, SonarQube Cloud Free, Automatic Analysis on.
- **Docs say:** not captured. We expected Sonar way's "coverage on new code >= 80%" condition to apply.
- **What happened:** PR #1's gate has five conditions (reliability, security and maintainability
  ratings, duplication, hotspots reviewed) and **no coverage condition**; the coverage measures are empty:
  ```
  $ curl -s ".../api/measures/component?component=vikram-choudhary03_night-court&pullRequest=1&metricKeys=new_coverage,coverage"
  {"component":{..."measures":[],"pullRequest":"1"}}
  ```
  The gate passes whatever the coverage is, and nothing on the PR says the condition was dropped.
- **Repro:** import a TypeScript repo with Automatic Analysis, open a PR, read the gate and measures.
- **Workaround:** analysis in CI with an lcov report (night-court PR #5).
- **Suggestion:** show on the PR that the coverage condition was skipped because no coverage was reported.
- **Severity:** major (the gate silently checks less than it appears to).
- **Evidence:** [`sonar-automatic-analysis-coverage/`](docs/feedback-evidence/sonar-automatic-analysis-coverage/)

### S3. One `npm ci` line fails the gate with security rating C

- **Date / version:** 2026-12-21, SonarQube Cloud Free, rule `githubactions:S6505`.
- **Docs say:** the rule's message: "Omitting "--ignore-scripts" allows lifecycle scripts to run during
  package installation."
- **What happened:** PR #1's `.github/workflows/ci.yml` had `- run: npm ci`. The issue is a
  `VULNERABILITY` tagged `former-hotspot`, so `new_security_rating` became 3 (C) and the gate failed.
  Before the migration this was a hotspot that a reviewer could mark safe.
- **Repro:** add a workflow step `run: npm ci` and open a PR.
- **Workaround:** `npm ci --ignore-scripts` (fine for this repo; packages that need install scripts
  would break).
- **Suggestion:** have the rule's message give the safe form (`npm ci --ignore-scripts`) and when it will not work.
- **Severity:** minor (works as designed, but nearly every Node project's first CI file trips it).
- **Evidence:** [`sonar-npm-ci-former-hotspot/`](docs/feedback-evidence/sonar-npm-ci-former-hotspot/)

### S4. Vortex (Tirion's SonarQube loop) is not available on SonarQube Cloud Free

- **Date / version:** 2026-12-21, Tirion 0.5.0.983, SonarQube Cloud Free.
- **Docs say:** not captured.
- **What happened:** seen during setup on 2026-12-21. Free is the plan hackathon participants use. No
  command output was saved.
- **Repro:** not recorded.
- **Workaround:** our own Verifier polls `api/qualitygates/project_status` for each fix PR.
- **Suggestion:** offer Vortex on Free for public projects, or state the plan requirement where it is advertised.
- **Severity:** major (the obvious "both tools" integration is unavailable to participants).
- **Evidence:** none captured.

### S5. `api/rules/show` returns no rule description to an anonymous caller

- **Date / version:** 2026-12-22, SonarQube Cloud Free, Web API `api/rules/show`.
- **Docs say:** not captured. We expected the public rule's description (`htmlDesc` or
  `descriptionSections`).
- **What happened:** HTTP 200 with name, severity, tags and impacts, but no description field at all:
  ```
  $ curl -s "https://sonarcloud.io/api/rules/show?key=python:S4790&organization=vikram-choudhary03"
  {"rule":{"key":"python:S4790",...,"name":"Weak hashing algorithms should not be used",...}}
  ```
  Whether a token changes this is untested (none was available).
- **Repro:** run the command above without a token and search the body for `Desc`.
- **Workaround:** the Investigator gets the rule name alone when the description is empty.
- **Suggestion:** return the public rule's description to anonymous callers, or document that a token is needed.
- **Severity:** minor.
- **Evidence:** [`sonar-rules-show-anonymous/`](docs/feedback-evidence/sonar-rules-show-anonymous/)

### S6. The scanner's 403 does not say the token is revoked

- **Date / version:** 2026-12-23, sonar-scanner-cli 8.5.0 (`sonarqube-scan-action` v9.0.0), SonarQube
  Cloud Free.
- **Docs say:** not captured.
- **What happened:** the `SONAR_TOKEN` secret held a token that had been revoked: the account owner
  revoked it on 2026-12-23 after creating a new one. The CI scan then failed in every attempt:
  ```
  ERROR Failed to query JRE metadata: GET https://api.sonarcloud.io/analysis/jres?... failed with HTTP 403
  Forbidden. Please check the property sonar.token or the environment variabl[e ...]
  ```
  The message does not say the token is revoked, and it fails while downloading a Java runtime (JRE),
  which looks unrelated to authentication. With the new token set as the secret, the re-run passed.
- **Repro:** revoke a token, then run the scan action with it.
- **Workaround:** set a valid token as the `SONAR_TOKEN` secret and re-run the job.
- **Suggestion:** check the token first and say that it has been revoked.
- **Severity:** major (no analysis, so no quality gate on the pull request).
- **Evidence:** [`sonar-scanner-403/`](docs/feedback-evidence/sonar-scanner-403/)

## Tirion

### T1. Setup docs name a provider id the CLI doesn't have

- **Date / version:** 2026-12-21, Tirion 0.5.0.983, Claude Code 2.1.353.
- **Docs say:** `tirion auth login claude-plan`; the plan list mentions Pro and Max only.
- **What happened:** `no providers named claude-plan`; the CLI's id is `claude_code`. The setup screen
  showed "Anthropic · Claude plan — not ready" while `tirion providers show claude_code` reported
  "✓ ok, signed in with your Team plan". The cause was an empty model catalog.
- **Repro:** fresh install, run the documented login command.
- **Workaround:** `tirion providers refresh --provider claude_code`. A Team plan works.
- **Suggestion:** fix the provider id in the setup docs, mention Team plans, and report an empty model catalog as such.
- **Severity:** minor.
- **Evidence:** none captured (seen during setup, before we kept evidence).

### T2. The sandbox moves a freshly cloned `.git` aside

- **Date / version:** 2026-12-21, Tirion 0.5.0.983, Auto mode, shell sandbox `best_effort`, Linux.
- **Docs say:** not captured.
- **What happened:**
  ```
  $ gh repo fork streamlink/streamlink --clone=true --default-branch-only -- ./streamlink
  Exit code: 0
  Tirion moved <workspace>/streamlink/.git aside to <workspace>/streamlink/.git-made-by-a-sandboxed-command:
  a sandboxed command made it where Git takes a repository's location or configuration from.
  $ git -C streamlink status
  fatal: not a git repository (or any of the parent directories): .git
  ```
  Moving it back inside the sandbox is refused (`shell blocked a write to protected directory ".git"`).
- **Repro:** in Auto mode, ask Tirion to clone any repo into the workspace.
- **Workaround:** rename it back with `sandbox_permissions: require_escalated`. Every later `git commit`,
  `git worktree add` and `git merge` also needed escalation.
- **Suggestion:** treat a `.git` made by an approved `git clone` as expected, or make the clone command fail.
- **Severity:** major (the clone reports success but is broken).
- **Evidence:** [`tirion-sandbox-git-moved/`](docs/feedback-evidence/tirion-sandbox-git-moved/)

### T3. A headless Build run silently ran on a cheaper model

- **Date / version:** 2026-12-21, Tirion 0.5.0.983, `--prompt` headless.
- **Docs say:** not captured; we found no documented flag to pin a headless worker's model.
- **What happened:** `result-json` had `"configured_model": "claude-sonnet-5-5"` but
  `"effective_model": "claude-haiku-5-5"`; stderr only showed the model name in the summary line:
  `tirion: completed in 10s · 3 tool calls · 1 file · claude-haiku-5-5 · 79,491 input and 978 output tokens`.
- **Repro:** `echo "add a docstring to random_token in src/streamlink/utils/random.py" | tirion --prompt - --mode build --format result-json --result-file r.json`
  in a Streamlink checkout, then read `configured_model` and `effective_model` in `r.json`.
- **Workaround:** the Fixer (P9) passes `--build-base-model` and checks `effective_model` after each run
  (not yet verified to pin it).
- **Suggestion:** a flag that pins the model, or fails the run when the effective model differs.
- **Severity:** major (a security fix may be written by a weaker model without anyone noticing).
- **Evidence:** [`tirion-model-downshift/`](docs/feedback-evidence/tirion-model-downshift/)

### T4. Exit code 143 can't tell a timeout from a kill

- **Date / version:** 2026-12-21, Tirion 0.5.0.983.
- **Docs say:** `tirion --help`: "143 terminated — a --prompt run received SIGTERM, its --timeout expired,
  or an update stopped it".
- **What happened:** our SIGTERM after 4 s exited 143 with `outcome.status: cancelled`; a timeout or an
  update would give the same code.
- **Repro:** start a `--prompt` run, `kill -TERM` it, check `$?`.
- **Workaround:** read `incomplete.reason` from the result file to tell them apart.
- **Suggestion:** use distinct exit codes for timeout, signal and update.
- **Severity:** minor.
- **Evidence:** [`tirion-exit-143/`](docs/feedback-evidence/tirion-exit-143/)

### T5. The resume hint after a kill opens the interactive UI

- **Date / version:** 2026-12-21, Tirion 0.5.0.983.
- **Docs say:** the stderr hint itself: ``next: continue it in the session with `tirion --resume sess_e9210463915afc27` ``.
- **What happened:** that command opens the TUI, which a worker can't use. The headless form is
  `tirion --resume <id> --prompt -` with a **new** prompt, and it starts a new turn (`turn-2`) instead of
  finishing the cut-off one.
- **Repro:** start any `--prompt` run, SIGTERM it after a few seconds, read stderr, run the hint.
- **Workaround:** the Fixer resumes with `--resume <id> --prompt -` and repeats the task on stdin.
- **Suggestion:** have headless runs print the headless resume command.
- **Severity:** minor.
- **Evidence:** [`tirion-resume-hint/`](docs/feedback-evidence/tirion-resume-hint/)

### T6. The `result-json` fields aren't documented

- **Date / version:** 2026-12-21, Tirion 0.5.0.983.
- **Docs say:** `tirion --help` points to `tirion help headless` "for the accepted keywords and where the
  result lands"; that guide is one paragraph and lists no result fields.
- **What happened:** we read the shape off live runs: usage sits under `usage.turn`, `usage.session` and
  `usage.pricing_status`; a cancelled run omits `stop_reason`, `effective_model`, `turn_ids` and
  `final_text` instead of writing them as null.
- **Repro:** `tirion help headless`, then compare with a real result file.
- **Workaround:** a zod schema with those fields optional (spikes/tirion).
- **Suggestion:** publish a JSON schema for `result-json` and link it from `tirion help headless`.
- **Severity:** minor.
- **Evidence:** [`tirion-headless-schema/`](docs/feedback-evidence/tirion-headless-schema/)

### T7. Auto mode holds overwrites of clean, committed files as "discarding work"

- **Date / version:** 2026-12-21, Tirion 0.5.0.983, Auto mode.
- **Docs say:** not captured.
- **What happened:** three times Auto held a step with "Discards uncommitted or untracked work this session
  didn't make" although nothing uncommitted existed: `git checkout -- <file>` on edits made by a headless
  child the same session started; `git checkout origin/main -- FEEDBACK.md` in a worktree the session had
  just created; and a whole-file replace of a committed `ci.yml` in such a worktree.
- **Repro:** in Auto mode, create a worktree, then overwrite one of its committed files whole.
- **Workaround:** targeted `search_replace` edits, or commit-then-delete on throwaway branches.
- **Suggestion:** check `git status` before claiming work would be discarded; a clean, committed file is recoverable.
- **Severity:** minor (costs a retry each time).
- **Evidence:** [`tirion-auto-held-discards/`](docs/feedback-evidence/tirion-auto-held-discards/)

### T8. Auto mode holds reading `.env.example` and removing a test's own output

- **Date / version:** 2026-12-22, Tirion 0.5.0.983+a793bae22837, Auto mode, subagent.
- **Docs say:** not captured.
- **What happened:** a read-only command that included `cat .env.example` (the committed, keyless
  template) was held as "May read or change a credential or other secret file". Later
  `rm -r src/reporter/__snapshots__`, a directory the session's own test run had just written, was held
  as "Discards uncommitted or untracked work this session didn't make".
- **Repro:** in Auto mode, `cat .env.example`; or run Vitest to create new snapshots, then remove the
  snapshot directory.
- **Workaround:** leave `.env.example` out of the command; refresh snapshots with `vitest -u`.
- **Suggestion:** treat committed `*.example` templates and files written by the same session as ordinary files.
- **Severity:** minor.
- **Evidence:** [`tirion-auto-held-reads/`](docs/feedback-evidence/tirion-auto-held-reads/)

### T9. A compound first command fails with no permission choice to make

- **Date / version:** 2026-12-22, Auto mode, P20 worktree.
- **What happened:** one command chaining `git status`, `ls`, `cat` of config files (among them
  `.env.example`) and `npm ci` failed with `permission_application_failed`: "Tirion could not prepare
  a safe permission choice. Nothing changed, and an identical call fails the same way." The message
  does not say which part it could not handle. Split into separate commands, the work ran.
- **Workaround:** one purpose per command; leave `.env.example` out (T8).
- **Docs say:** not captured.
- **Repro:** not isolated; run the chained command above as the first command in a new worktree.
- **Evidence:** none captured.
- **Suggestion:** name the part of the command that could not be handled, or offer to run it part by part.
- **Severity:** minor.

### T10. Auto mode holds multi-part commands for a reason that does not point at the cause

- **Date / version:** 2026-12-22, Tirion 0.5.0.983+a793bae22837, Auto mode, subagent.
- **Docs say:** not captured.
- **What happened:** a read-only `cat` of several files including `.env.example` was held again (T8).
  Later one command that edited two workspace files with inline Python and then tried documented npm
  scripts was held as "May delete or overwrite data outside this workspace". The message did not say
  which part, and nothing ran.
- **Repro:** not isolated.
- **Workaround:** edit with the file tools and run one short command at a time.
- **Evidence:** none captured.
- **Suggestion:** quote the part of the command that triggered the hold.
- **Severity:** minor.

## Omega

### O1. Quarantine helper's documented use is silently ignored

- **Date / version:** 2026-12-21, `@future-agi/omega-memory` 1.9.0.
- **Docs say:** `memory-quarantine.d.ts`: "The metadata block to merge into a record that must not be
  recalled yet." (on `memoryQuarantineVerdict`).
- **What happened:** merged into `metadata` as documented, the record is stored, not quarantined, and
  recalled; nested under `omegaQuarantine` it works:
  ```
  3. quarantine [verdict merged at top level]: stored=true isQuarantined=false importance=0.2; default recall includes it=true
  3. quarantine [verdict under omegaQuarantine key]: stored=true isQuarantined=true importance=0.2; default recall includes it=false
  ```
- **Repro:** `npx tsx spikes/omega/memory.ts` (step 3).
- **Workaround:** `metadata: { [MEMORY_QUARANTINE_METADATA_KEY]: verdict }` for pending precedents.
- **Suggestion:** correct the doc comment (show the `omegaQuarantine` key) or accept the top-level block; warn when it is ignored.
- **Severity:** major (an unreviewed precedent would silently influence rulings).
- **Evidence:** [`omega-memory-quarantine/`](docs/feedback-evidence/omega-memory-quarantine/)

### O2. The cookbook's `@omega/*` imports point at a third party's npm scope

- **Date / version:** 2026-12-21, Omega cookbook (main branch), npm registry.
- **Docs say:** recipes import `@omega/core`, which resolves only inside the Omega monorepo.
- **What happened:**
  ```
  $ npm view @omega/core name version maintainers
  name = '@omega/core'  version = '0.0.1-alpha.7'  maintainers = (unrelated individual)
  ```
- **Repro:** copy a recipe into a fresh project and `npm install` its imports.
- **Workaround:** use only `@future-agi/omega-*`; rule in AGENTS.md.
- **Suggestion:** import the published `@future-agi/omega-*` names in the cookbook, so recipes run when copied.
- **Severity:** major (supply-chain trap for anyone copying recipes).
- **Evidence:** [`omega-npm-scope/`](docs/feedback-evidence/omega-npm-scope/)

### O3. Recipe 41's `omega` CLI isn't in any of the core packages; durable queue is agent-only

- **Date / version:** 2026-12-21, `@future-agi/omega-core`/`-sdk`/`-memory` 1.9.0.
- **Docs say:** recipe 41 drives `omega durable-task due-run` and `omega worker` from `packages/cli/dist`
  without naming an npm package.
- **What happened:** none of the three packages ships a bin; the CLI is the separate package
  `@future-agi/omega` (`@future-agi/omega-cli` is a 404):
  ```
  omega-core bin: null  omega-sdk bin: null  omega-memory bin: null
  $ npm view @future-agi/omega@1.9.0 bin
  bin = { omega: 'omega-launch.cjs' }
  ```
  Per the 1.9.0 type signatures, `DurableRunController.submit(agent: AgentSpec, input: RunInput)` queues
  agent runs, not workflows (read from `.d.ts`, not run).
- **Repro:** install the three packages, look for `node_modules/.bin/omega`.
- **Workaround:** decision 2: pin `@future-agi/omega@1.9.0` in Wave 4 (1-hour timebox), else our own
  scheduler.
- **Suggestion:** name the CLI package in recipe 41 and say the durable queue runs agents, not workflows.
- **Severity:** minor.
- **Evidence:** [`omega-cli-package/`](docs/feedback-evidence/omega-cli-package/)

### O4. `tools: []` still offers `ask_agent` in a multi-agent app

- **Date / version:** 2026-12-21, `@future-agi/omega-core` 1.9.0.
- **Docs say:** `framework.d.ts`: "`[]` offers none on every path and refuses any tool call, but keeps its
  `handoffs` tool and the forge tools."
- **What happened:** `tools offered to clerk: [ask_agent, ask_agent_result, omega_handoff]`.
- **Repro:** `npx tsx spikes/omega/handoff.ts` (fake model; prints the offered tool names).
- **Workaround:** none yet; agents' instructions must not rely on the tool list being empty.
- **Suggestion:** make `tools: []` cover `ask_agent`, or name it in the type's documentation.
- **Severity:** minor.
- **Evidence:** [`omega-tools-empty-ask-agent/`](docs/feedback-evidence/omega-tools-empty-ask-agent/)

### O5. A fan-in step receives whole run envelopes by default

- **Date / version:** 2026-12-21, `@future-agi/omega-core` 1.9.0.
- **Docs say:** not captured; we found no description of a fan-in step's default input.
- **What happened:** the judge after prosecutor || defender got
  `{"inputs":[{"id":"run_...","agentId":"prosecutor","sessionId":"session_...","traceId":"trace_...","content":...}]}`,
  which is serialized into the next model's prompt.
- **Repro:** `npx tsx spikes/omega/parallel-branch.ts` (line "judge's default join input").
- **Workaround:** an explicit `input` template or `reduce` on the join step.
- **Suggestion:** make a fan-in's default input the upstream contents keyed by agent id, without run ids.
- **Severity:** minor (token waste, ids in prompts).
- **Evidence:** [`omega-fanin-envelope/`](docs/feedback-evidence/omega-fanin-envelope/)

### O6. Memory recall is keyword-only unless you bring an embedder

- **Date / version:** 2026-12-21, `@future-agi/omega-memory` 1.9.0.
- **Docs say:** not captured; the feature list we planned from says "recall, ranking".
- **What happened:** `recall (paraphrase, no shared words): 0 result(s)` while shared-word queries score
  normally.
- **Repro:** `npx tsx spikes/omega/memory.ts` (step 1).
- **Workaround:** decision 1: recall on `ruleKey + pattern` from a fixed vocabulary, keyword fallback.
- **Suggestion:** say in the feature list that recall is lexical without an embedder, and show how to plug one in.
- **Severity:** minor.
- **Evidence:** [`omega-keyword-recall/`](docs/feedback-evidence/omega-keyword-recall/)

### O7. Shell subagent env and timeout settings aren't where recipe 52 suggests

- **Date / version:** 2026-12-21, `@future-agi/omega-core` 1.9.0.
- **Docs say:** recipe 52 (as we read it on 2026-12-21; quote not captured) uses a 120 s timeout and
  `inheritEnv: false`.
- **What happened:** `inheritEnv` is not on `createShellSubagentProfile` or `CommandSubagentRunner`; it is
  on `LocalSandbox`. With it set to `false`, the worker still sees
  `HOME, PATH, SPIKE_EXPLICIT, TEMP, TMP, TMPDIR, _OMEGA_SBX_REAP_ID`. A 900000 ms timeout and a 1500 ms
  timeout probe both behave as set.
- **Repro:** `npx tsx spikes/omega/shell-worker.ts`.
- **Workaround:** set `inheritEnv: false` and `timeoutMs` on the sandbox and the run; pass
  `ANTHROPIC_API_KEY` explicitly.
- **Suggestion:** document where `inheritEnv` and timeouts are set, and which variables are always passed through.
- **Severity:** minor.
- **Evidence:** [`omega-shell-worker-env/`](docs/feedback-evidence/omega-shell-worker-env/)

### O8. `omega workflow run` doesn't persist mid-run

- **Date / version:** 2026-12-21, Omega docs; CLI not installed, so not reproduced by us.
- **Docs say:** (as we read it; quote not captured) the CLI saves when the run returns.
- **What happened:** not reproduced. Our own checkpoints on `workflow.checkpointed` resumed at step 3
  after a crash after step 2, without re-running steps 1-2.
- **Repro:** `npx tsx spikes/omega/checkpoint-resume.ts --reset --crash-after=2`, then run it again.
- **Workaround:** write checkpoints ourselves (temp file + rename; P5 adds fsync).
- **Suggestion:** persist after every step, or say in the docs exactly when the CLI saves.
- **Severity:** minor.
- **Evidence:** [`omega-checkpoint-persist/`](docs/feedback-evidence/omega-checkpoint-persist/)

### O9. Approving a memory doesn't release the quarantined record, and a plain `update()` does

- **Date / version:** 2026-12-22, `@future-agi/omega-memory` 1.9.0.
- **Docs say:** `memory-quarantine.d.ts`: "Release is deliberately NOT a flag on the writing command" and
  "Promotion runs through the human review queue in `memory-promotion-queue.ts`".
- **What happened:** on a multi-tenant store `writeInstitutionalMemory` throws (it calls `list` with no
  identity) unless the store is wrapped in `createTenantScopedMemoryStore`. Wrapped, it writes a second
  record and leaves the held one quarantined; we found no public call that releases it. `update()` with metadata lacking the key releases
  it with no reviewer at all:
  ```
  A. write on the multi-tenant store itself: MemoryIdentityRequiredError
  A. new record id differs from the held one: true
  A. original still quarantined: true
  B. quarantined after update(): false
  ```
- **Repro:** copy [`repro.mjs.txt`](docs/feedback-evidence/omega-quarantine-release/repro.mjs.txt) to a
  `.mjs` file inside this repo and run it with `node`.
- **Workaround:** `PrecedentMemory.ratify` rewrites the record without the quarantine key; only the
  approval flow calls it.
- **Suggestion:** provide a public `release(recordId, reviewer)` and refuse `update()` calls that drop the quarantine key.
- **Severity:** major (the human-only release is a convention, not something the store enforces).
- **Evidence:** [`omega-quarantine-release/`](docs/feedback-evidence/omega-quarantine-release/)

### O10. `omega durable-task` has no time of day, and telemetry leaves a process behind

- **Date / version:** 2026-12-22, `@future-agi/omega` 1.9.0 (CLI).
- **Docs say:** recipe 41 schedules with `omega durable-task due-run` and `omega worker` (quote not
  captured). The CLI's own notice: "Anonymous CLI/TUI product analytics and scrubbed crash reporting
  are ON by default".
- **What happened:** `cadence: "daily"` means 24 h after the last run, with no time of day or timezone;
  a schedule that has never run is due at once and names its epoch after the current instant:
  ```
  "dueReason": "never_run", "nextEpochId": "a-20261222T090000Z"
  ```
  A one-off command also left a detached `omega` process and telemetry files in `$HOME/.omega`.
- **Repro:** [`repro.sh`](docs/feedback-evidence/omega-cli-due-run/repro.sh); drop `OMEGA_TELEMETRY=0`
  to see the telemetry.
- **Workaround:** we compute the 22:00 IST slot ourselves and pass `lastRunAt` = slot minus 24 h, so
  the epoch is the same for every caller that night; the run store's claim is then exactly-once. We run
  the CLI with a minimal environment and `OMEGA_TELEMETRY=0`.
- **Suggestion:** accept a time of day and timezone for `daily`; make telemetry opt-in or end with the command.
- **Severity:** minor.
- **Evidence:** [`omega-cli-due-run/`](docs/feedback-evidence/omega-cli-due-run/)

### O11. A 429's `retryDelay` in the response body is not put on the error

- **Date / version:** 2026-12-23, `@future-agi/omega-core` 1.9.0 (`ChatCompletionsCompatibleProvider`).
- **Docs say:** `model-provider-http-error.d.ts` puts `retryAfterMs` on the error for the retry wrapper
  to read, and exports `retryAfterMsFromHeaders` (headers only).
- **What happened:** Gemini names the wait in the body (`RetryInfo`, `"retryDelay":"7166s"`), so a spent
  daily quota reaches the caller with no wait at all:
  ```
  429 threw Error 429 undefined [ 'status', 'retryAfterMs', 'errorType', 'refused' ]
  ```
- **Repro:** copy [`probe.mts.txt`](docs/feedback-evidence/omega-retry-delay-body/probe.mts.txt) to a
  `.mts` file inside this repo and run it with `npx tsx`.
- **Workaround:** `src/models/fallback.ts` reads the delay out of the error message.
- **Suggestion:** fill `retryAfterMs` from `google.rpc.RetryInfo` when there is no `Retry-After` header.
- **Severity:** minor.
- **Evidence:** [`omega-retry-delay-body/`](docs/feedback-evidence/omega-retry-delay-body/)
