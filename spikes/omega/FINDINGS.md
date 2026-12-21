# Omega 1.9.0 spike findings

Date: 2026-12-21. Packages: `@future-agi/omega-core`, `@future-agi/omega-sdk` and `@future-agi/omega-memory`,
all at exactly 1.9.0 (from `package-lock.json`, installed with `npm ci`). The installed `.d.ts` files and
cookbook recipes 39, 41 and 52 at tag `v1.9.0` of `github.com/future-agi/omega` were the reference.

## Real model or mock?

`ANTHROPIC_API_KEY` was **not set** in this environment, so **no spike ran against a real model**.

| Spike                  | Model used                                                               |
| ---------------------- | ------------------------------------------------------------------------ |
| `checkpoint-resume.ts` | mock: `functionModel` from `@future-agi/omega-core/testing` (step 4)     |
| `parallel-branch.ts`   | mock: `functionModel` (prosecutor/defender 400 ms latency, judge)        |
| `handoff.ts`           | mock: `functionModel`; the clerk's `omega_handoff` tool call is scripted |
| `memory.ts`            | no model needed                                                          |
| `shell-worker.ts`      | no model needed (worker is a node one-liner)                             |

`spikes/omega/models.ts` switches to `AnthropicMessagesProvider` (`authMode: "apiKey"`, the key read by the
`token` resolver at request time) when `ANTHROPIC_API_KEY` is set, using `MODEL_FAST` (default
`claude-haiku-5-5`) and `MODEL_STRONG` (default `claude-sonnet-5-5`). That path compiles but is **unproven**:
rerun the spikes with a key before relying on live behaviour (in particular, whether a real model actually
calls `omega_handoff`).

All data goes to `.omega/spikes/<spike>/` (git-ignored). Captured outputs: `.omega/spikes/outputs/`.

## Summary

| #   | Spike             | Result                 | Why                                                                                                                                                                             |
| --- | ----------------- | ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | checkpoint-resume | **WORKS**              | Crash after step 2, a new process resumes at step 3; the effects log shows steps 1-2 ran only in the first pid.                                                                 |
| 2   | parallel-branch   | **WORKS**              | Two agents in one superstep, overlapping windows (2 x 400 ms in 462 ms); the join step gets both.                                                                               |
| 3   | handoff           | **WORKS**              | `omega_handoff` routes clerk to security-judge (`handoffChain`); `maxHandoffs: 0` surfaces it instead. Mock only.                                                               |
| 4   | memory            | **PARTIAL**            | Writes, links, tenancy and secret guard work. Recall is keyword-only (no semantic similarity by default), and quarantine needs a metadata shape the docstring doesn't describe. |
| 5   | shell-worker      | **WORKS**              | Runner and supervisor both run the command with a 900000 ms timeout, task on stdin, host-only vars hidden (HOME/PATH/TMPDIR still reach it), key passed explicitly.             |
| -   | durable scheduler | **EXISTS (code only)** | `DurableRunWorker` and friends are in core. The `omega` CLI is not installed: it's in the separate npm package `@future-agi/omega`.                                             |

## 1. checkpoint-resume.ts: WORKS

**APIs (1.9.0):**

- `defineWorkflow(options: DefineWorkflowOptions): OmegaWorkflow` returns `{ workflow, agents, tools }`; pass `.workflow` to the runner.
- Step builders: `inputStep(id?)`, `toolStep(id, toolName, { arguments, retry })`, `agentStep(id, agentLike, { input })`,
  `outputStep(id?, { inputFrom })`. Templates such as `{{input.caseId}}` and `{{nodes.step3.content.verdict}}`.
- `new AgentWorkflowRunner({ runtime, agents, onEvent, journal, onCheckpoint, durability, maxConcurrency, ... })`.
- `runner.run(workflow: AgentWorkflow, input: AgentWorkflowRunInput): Promise<AgentWorkflowRunOutput>`.
- `runner.resume(workflow, input, { checkpoint, previousSteps?, previousCheckpoints?, runId? }): Promise<AgentWorkflowRunOutput>`.
- Event `workflow.checkpointed` with `event.checkpoint: AgentWorkflowCheckpoint` = `{ id, phase: "after_superstep" | "waiting" | "failed" | "finished", superstep, createdAt, completedNodeIds, scheduledNodeIds, matchedEdgeIds, nextNodeIds, state }`. The run input is at `checkpoint.state.input`.
- Retry: `retry: { maxAttempts (1-10), backoffMs (0-30000), backoffFactor, maxIntervalMs, jitter, retryOn }` per step, or `defineWorkflow({ stepDefaults: { retry, onError } })`. Event `workflow.step.retrying`.
- Tools: `tool({ name, description, schema: zodSchema, execute })`; zod 4 works directly as the Standard Schema.

**Commands and output:**

```text
$ npx tsx spikes/omega/checkpoint-resume.ts --reset --crash-after=2
fresh run (pid 2313322)
  step started: step1 (attempt 1)
  step retrying: step1 after error: simulated 503 from SonarQube
  checkpointed: phase=after_superstep superstep=1 completed=[input,step1] next=[step2]
  step started: step2 (attempt 1)
  checkpointed: phase=after_superstep superstep=2 completed=[input,step1,step2] next=[step3]
  --crash-after=2: exiting the process now (pid 2313322)
(exit 1)
$ npx tsx spikes/omega/checkpoint-resume.ts
resuming run workflow_run_7a27a495-... from superstep 2; next=[step3] (pid 2313526)
  step started: step3 (attempt 1)
  ...
  checkpointed: phase=finished superstep=5 completed=[input,step1,step2,step3,step4,final] next=[]
status: succeeded
output: "Ruling: Case AZ-0001 is a true positive."
effects log (one line per step attempt, all processes):
  step1 attempt=1 pid=2313322
  step1 attempt=2 pid=2313322
  step2 attempt=1 pid=2313322
  step3 attempt=1 pid=2313526
  step4 attempt=1 pid=2313526
```

Steps 1-2 ran only in the crashed process (pid 2313322). The resumed process (2313526) ran only steps 3-4.
The retry option worked: step 1 failed once and succeeded on attempt 2.

**Gotchas:**

- The runner awaits `onEvent`, so a synchronous temp-file + `renameSync` in the handler is on disk before the
  next superstep starts. This is the recipe 39 pattern. Omega doesn't persist anything itself unless you pass
  `onCheckpoint` (with `durability: "sync" | "async" | "exit"`) or use a `WorkflowRunStore`
  (`FileWorkflowRunStore`).
- The resumed result's `steps` include the pre-crash steps (taken from the checkpoint), so `steps` alone
  can't tell what ran in which process; use your own effects log or `superstep > checkpoint.superstep`.
- A crash **inside** a step (after its side effect, before the checkpoint) re-runs that step on resume.
  Steps must be idempotent, or use the tool journal (see Durable). The spike passes `journal: false`.
  Without a journal, the runner warns once on the first run of a workflow with tool steps.
- **No fsync.** The spike's temp file + `renameSync` is atomic against a process crash, but it never
  fsyncs the file or its directory, so a power loss or OS crash can lose the newest checkpoint. The real
  store (P5) must write, fsync, close, rename, then fsync the directory.
- Validate the saved checkpoint when you read it back: the spike uses a zod schema (`z.json()` for `state`).
- `workflow.step.started` fires once per step, not per retry attempt. Retries show up as `workflow.step.retrying`.

## 2. parallel-branch.ts: WORKS

**APIs:** `defineWorkflow({ steps, edges })` with `workflowEdge(source, target, options?)`. Once you give
`edges`, steps aren't chained for you. All ready nodes of a superstep start at once (cap them with the
runner's `maxConcurrency`). A node with several matched incoming edges gets `{ inputs: [...] }` as its default
edge input. `reduce: { key: "append" | "merge" | "sum" | "last" | "messages" }` and `joinInput: "array"`
shape the join.

```text
$ npx tsx spikes/omega/parallel-branch.ts
  superstep 1 starts [prosecutor,defender]
  superstep 2 starts [judge]
status: succeeded, supersteps: 4, wall time: 462 ms
  prosecutor: superstep=1 13:26:42.971Z -> 13:26:43.416Z
  defender: superstep=1 13:26:42.971Z -> 13:26:43.417Z
their run windows overlap (ran concurrently): true
two 400 ms calls finished in 462 ms total (serial would be >= 800)
judge's default join input: {"inputs":[{"id":"run_...","agentId":"prosecutor","sessionId":"session_...","traceId":"trace_...","content":"The hard-coded password is ..."}, ...]}
output: "Judge saw 631 chars containing both briefs: prosecutor=true defender=true"
```

**Gotchas:**

- The default join input is each agent's whole run envelope (run, session and trace ids, counts), serialized
  into the judge's prompt. Give the join step an explicit `input` template
  (`{{nodes.prosecutor.content}}` / `{{nodes.defender.content}}`) or a `reduce` to send only the briefs.
- "Parallel" here means separate graph nodes in the same superstep, not a single step that fans out. A single
  step that fans out over a list is `mapStep(id, workflow, { maxConcurrency })`.

## 3. handoff.ts: WORKS (mock model)

**APIs:** `agent({ ..., handoffs: ["security-judge"], handoffPolicies? })`. The reserved tool name is
`OMEGA_HANDOFF_TOOL_NAME = "omega_handoff"` with arguments `{ agent, reason, payload? }`.
`createOmega({ agents, providers })`, then
`app.run(agentId, input, { maxHandoffs? }): Promise<RunOutput>`. A routed run sets
`metadata.handoffChain`; with `maxHandoffs: 0` the request is surfaced on
`RunOutput.handoff: { toAgentId, reason, payload? }`. In workflows: `agentStep(id, a, { handoffs: "route" })`.

```text
$ npx tsx spikes/omega/handoff.ts
run 1 (routed):
  tools offered to clerk: [ask_agent, ask_agent_result, omega_handoff]
  final agentId: security-judge
  content: "security-judge ruling on: Continue this task. Handoff context: Security hotspot needs a security ruling.\n\n"
  metadata.handoffChain: ["clerk","security-judge"]
run 2 (maxHandoffs: 0):
  final agentId: clerk
  result.handoff: {"toAgentId":"security-judge","reason":"Security hotspot needs a security ruling.","payload":{"caseId":"AZ-0003","rule":"typescript:S5332"}}
```

**Gotchas:**

- In a multi-agent app, an agent with `tools: []` is still offered `ask_agent` and `ask_agent_result` (agent
  as tool) next to `omega_handoff`. `tools: []` does not mean "no tools at all".
- The target's last user message is `"Continue this task. Handoff context: <reason>"`. The `payload` isn't
  in that text; it goes to the target's context metadata. Put anything the target must read in `reason`, or
  read the payload yourself.
- Only the routing is proven. Whether a real Claude model reliably calls `omega_handoff` is untested
  (no key).

## 4. memory.ts: PARTIAL

**APIs (`@future-agi/omega-memory`):**

- `new FileMemoryStore(filePath, options?)`. Encrypted by default (AES-256-GCM) with a keyfile
  `<file>.key` created beside it; options include `encryption`, `tenancy: "single-org" | "multi-tenant"`,
  `writeGate` and `embedder`.
- `put(record: Omit<MemoryRecord, "id" | "createdAt" | "updatedAt">, opts?): Promise<MemoryRecord>`
  (`scope`, `content`, `tags`, `importance` required; `orgId`, `kind`, `metadata`, ...).
- `search(query: MemoryQuery): Promise<MemorySearchResult[]>` with `{ text, scopes, orgId?, ownerId?, workspaceId?, limit?, includeQuarantined? }`; results are `{ record, score, reason?, signals? }`.
- `createLink({ sourceId, targetId, kind: MemoryLinkKind, label?, weight?, metadata? }): Promise<MemoryLink>`,
  `listLinks()`, `deleteLink(id)`. `MemoryLinkKind = "about" | "supports" | "contradicts" | "updates" | "derived_from" | "part_of" | "next" | "custom"`.
- Quarantine: `memoryQuarantineVerdict({ reason, status? })`, `MEMORY_QUARANTINE_METADATA_KEY = "omegaQuarantine"`,
  `MEMORY_QUARANTINE_TAG`, `clampQuarantinedImportance(n)` (cap 0.2), `isQuarantinedMemoryRecord(record)`.
- Tenancy: `list(scope?, { identity?: MemoryScopeIdentity, allTenants? })`, `delete(id, { identity? })`;
  errors `MemoryIdentityRequiredError`, `MemoryScopeError`. Also `createTenantScopedMemoryStore`.
- Secret guard: the default `writeGate` throws `MemoryWriteBlockedError` (`code: "MEMORY_WRITE_BLOCKED"`, `blockedBy`).

```text
$ npx tsx spikes/omega/memory.ts
1. recall (shared words):
   mem_1c8441bb-b… score=15.300 "Hard-coded passwords in config files are true positives when"
   mem_8fcbc068-d… score=8.800 "Hard-coded passwords in config files are false positives bec"
   recall (paraphrase, no shared words): 0 result(s)
2. link: kind=contradicts weight=0.7; listLinks() -> 1 link(s), contradicts=1
3. quarantine [verdict merged at top level]: stored=true isQuarantined=false importance=0.2; default recall includes it=true; ...
3. quarantine [verdict under omegaQuarantine key]: stored=true isQuarantined=true importance=0.2; default recall includes it=false; includeQuarantined recall includes it=true
4. tenancy (single-org store, the default): list as acme -> 5 records (sees globex=false); list with no identity (admin) -> 6; acme deletes globex record -> false; globex deletes its own -> true
   multi-tenant store: list() with no identity -> MemoryIdentityRequiredError
   multi-tenant store: put without orgId -> MemoryScopeError
5. secret guard: token-shaped write refused -> MemoryWriteBlockedError blockedBy=[secret.github-token]
   PII write stored as: "Escalate to the clerk at [REDACTED:pii.email]."
```

**What is partial and why:**

- **Recall is not semantic by default.** With no `embedder` (and no process default from
  `setDefaultMemoryEmbedderSource`), `search` uses keyword (BM25-style) scoring only: a paraphrase with no
  shared words returns nothing. For "recall by similarity" we must supply a `MemoryEmbedder` (none ships
  with an Anthropic key alone).
- **Quarantine works, but only with the right shape.** `memoryQuarantineVerdict()` returns the verdict
  itself, and its docstring says "the metadata block to merge into a record". Merged at the top level, it is
  silently ignored: the record is recalled. It has to be nested as
  `metadata: { [MEMORY_QUARANTINE_METADATA_KEY]: verdict }`. The spike always passes importance through
  `clampQuarantinedImportance`; whether stores cap an unclamped quarantined record is **untested**, so
  always clamp. Release goes through the human promotion queue
  (`omega-memory-promotion/v1`), which this spike didn't exercise.

**Gotchas:**

- The default `single-org` tenancy treats a call **without** `identity` as the administrator's: `list()` sees
  every tenant and `delete(id)` deletes anything. Use `tenancy: "multi-tenant"` so a missing identity throws.
- Records need `orgId` (and the query needs the same `orgId`) to be visible in `org` scope.
- The store file is encrypted with a keyfile next to it (`court.json.key`, mode 0600). Losing the keyfile
  loses the store; keep both under `.omega/` and never commit them.
- The spike builds the token-shaped test string at runtime so no source file contains anything that looks
  like a credential.

## 5. shell-worker.ts: WORKS

**APIs (`@future-agi/omega-core`):**

- `createShellSubagentProfile({ id?, name?, runtime?, command, args?, cwd?, env?, timeoutMs?, memoryScope?, description?, metadata? }): SubagentProfile`.
- `new CommandSubagentRunner({ defaultTimeoutMs?, previewChars? })`, `run(input: SubagentRunInput): Promise<SubagentRunResult>`.
- `SubagentRunInput = { task, profile, sandbox: Sandbox, stdin?, timeoutMs?, cwd?, env?, signal?, trace?, parent?, metadata? }`.
  stdin defaults to `task`.
- `new SubagentSupervisor({ runner?, store?, supervisorId?, maxDepth?, maxConcurrent? })` with `start(input)`, `wait(id)`,
  `cancel(id, reason?)`, `list()`, `get(id)`, `sweepStaleSessions()`, `dispose()`.
- `new LocalSandbox({ mode: "local", root, inheritEnv?, env?, secretEnv?, timeoutMs?, ... })`.
- `SubagentRunResult = { status: "succeeded" | "failed" | "timed_out" | "cancelled", exitCode, stdout, stderr, timedOut, timeoutMs, durationMs, evidence, ... }`.

There is **no `inheritEnv` on the profile or the runner**. It's a field of the sandbox policy
(`LocalSandbox`/`DockerSandbox`). The spike always sets `inheritEnv: false` explicitly; the default is
**untested** (the type docs say `false`), so production code must set it explicitly too.

The worker env is not empty: `HOME`, `PATH`, `TEMP`, `TMP`, `TMPDIR` and `_OMEGA_SBX_REAP_ID` still reach
it (see the env names below). Only variables the parent does not pass explicitly are hidden.

```text
$ npx tsx spikes/omega/shell-worker.ts
A. runner.run, LocalSandbox without timeoutMs: status=succeeded exitCode=0 effective timeoutMs=900000
  task read from stdin: "Judge case AZ-0004 (runner, default sandbox)."
  sees SPIKE_EXPLICIT=true SPIKE_HOST_ONLY=false ANTHROPIC_API_KEY=false (key set in parent: false)
  env names visible: HOME, PATH, SPIKE_EXPLICIT, TEMP, TMP, TMPDIR, _OMEGA_SBX_REAP_ID
C. supervisor.start -> session subagent_session_... status=running budget.maxDurationMs=900000
   (this is the supervisor budget, not the result's effective timeoutMs, which run C does not print)
   supervisor.wait -> status=succeeded
D. timeout probe (timeoutMs=1500, worker sleeps 10 s): status=timed_out timedOut=true after 1513 ms

$ ANTHROPIC_API_KEY=placeholder-not-a-key npx tsx spikes/omega/shell-worker.ts
  sees SPIKE_EXPLICIT=true SPIKE_HOST_ONLY=false ANTHROPIC_API_KEY=true (key set in parent: true)
  env names visible: ANTHROPIC_API_KEY, HOME, PATH, SPIKE_EXPLICIT, TEMP, TMP, TMPDIR, _OMEGA_SBX_REAP_ID
```

(The placeholder was set only on that one command line to prove explicit pass-through; it is not a key and
is in no file.)

**Gotchas:**

- The timeout is the smaller of the command's and the sandbox policy's `timeoutMs`, and 30 s when neither
  is set (the 30 s fallback is from the type docs; the spike doesn't test it). Set `timeoutMs` on the run input or profile, and on the sandbox policy if it has one.
- `SubagentSupervisor` adds `OMEGA_SUBAGENT_DEPTH` to the worker's env. `maxDepth` defaults to 3 and
  `maxConcurrent` to 20.
- `LocalSandbox` confines only the file tools and cwd, not the spawned process, which can read the whole
  host filesystem. Use `DockerSandbox` for untrusted workers.

## Durable scheduler and tool journal: EXIST in code, CLI not installed

- **No `omega` bin** in `node_modules/.bin`. The CLI (`omega durable-task due-run`, `omega worker`, used by
  recipe 41) ships in the separate npm package `@future-agi/omega` (`npm view @future-agi/omega@1.9.0 bin`
  shows `{ omega: 'omega-launch.cjs' }`). We have **not** installed it. `@future-agi/omega-cli` does not exist (404).
- In code (read from the installed 1.9.0 `.d.ts` files; **no spike runs these**):
  - `new DurableRunWorker({ controller, workerId?, pollIntervalMs?, idleTimeoutMs?, maxRuns?, recoverStaleAfterMs?, retry?, metadata? })` with `runOnce()` and `run(): Promise<DurableRunWorkerResult>` (`stoppedReason: "idle" | "idle-timeout" | "max-runs"`).
  - `new DurableRunController({ runtime, store?, trace?, leaseStore?, retry?, ... })` with `submit(agent: AgentSpec, input: RunInput, options?)`, `dispatchNext(options?)` and `cancel(id, ...)`.
  - Stores: `InMemoryDurableRunStore`, `FileDurableRunStore(filePath)`, `SqliteDurableRunStore`.
  - Scheduling: `planOmegaDurableTaskSchedule`, `runDueOmegaDurableTaskSchedules({ schedules, queue, now?, force? })`,
    `DurableRunDueTaskScheduler`, `omegaDurableTaskScheduleDueState`. Cadences: `daily`, `hourly`, `weekly`, `interval`, `manual`.
- **Per the type signatures, the durable run queue holds agent runs (`AgentSpec` + `RunInput`), not
  workflows** (not run; to be confirmed in the Wave 4 scheduler timebox). To run our
  multi-step workflow nightly, either the queued agent starts the workflow, or we schedule ourselves and use
  `AgentWorkflowRunner` with our checkpoint files or `FileWorkflowRunStore`.
- Tool journal: `RuntimeJournalOptions = { store, runId, epochId? }` (`store` is typed `any`; pass
  `FileOmegaDurableTaskJournalStore(filePath, options?)` or `InMemoryOmegaDurableTaskJournalStore`).
  Set it with `AgentWorkflowRunner({ journal })`, `setDefaultToolJournal(...)` or `OMEGA_TOOL_JOURNAL_DIR`;
  inspect it with `toolJournalSource(target)`. With it, a resume replays a succeeded tool call and refuses a
  started or failed call of a tool that isn't marked read-only or idempotent. This spike didn't exercise it.

## PLAYBOOK features: exists / works?

| Feature                                                                       | Status in 1.9.0                                                                 |
| ----------------------------------------------------------------------------- | ------------------------------------------------------------------------------- |
| `defineWorkflow`, `AgentWorkflowRunner`                                       | exists, works                                                                   |
| `workflow.checkpointed` event                                                 | exists, works (you write the file yourself)                                     |
| `runner.resume(workflow, input, { checkpoint })`                              | exists, works across processes                                                  |
| retry options                                                                 | exists, works (`retry.maxAttempts`, `backoffMs`, ...)                           |
| parallel branches                                                             | works as graph fan-out (same superstep); default join input is noisy            |
| `omega_handoff`                                                               | exists, routing works; live-model use untested                                  |
| `FileMemoryStore` recall + `contradicts` links                                | works; recall is **keyword only** without an embedder                           |
| memory quarantine                                                             | works **only** with `metadata.omegaQuarantine = verdict` (docstring misleads)   |
| secret write guards                                                           | works (default write gate refuses token shapes, redacts PII)                    |
| `createShellSubagentProfile` / `CommandSubagentRunner` / `SubagentSupervisor` | exist, work; `inheritEnv` lives on the sandbox, not the profile                 |
| durable scheduler / `DurableRunWorker`                                        | exists in code; queues **agent runs, not workflows**; `omega` CLI not installed |
