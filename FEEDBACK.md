# Sponsor tool feedback

A running list of problems and surprises with the sponsor tools, kept from day 1. Each entry is dated
and says how to reproduce it. It feeds the hackathon feedback form.

## Sonar

- **2026-12-21:** "Sonar way" on SonarQube Cloud still has `new_security_hotspots_reviewed`, although
  hotspots have been migrated to issues and `api/hotspots/*` returns nothing.
- **2026-12-21 (Sonar / Tirion):** Tirion's SonarQube integration (Vortex) isn't available on
  SonarQube Cloud Free, which is the plan hackathon participants use.

## Tirion

- **2026-12-21:** The docs say `tirion auth login claude-plan`, but the CLI's provider id is
  `claude_code` ("no providers named claude-plan"). The setup screen showed "Anthropic · Claude plan —
  not ready" while `tirion providers show claude_code` reported "✓ ok, signed in with your Team plan".
  The real cause was an empty model catalog; `tirion providers refresh --provider claude_code` fixed it.
  The docs only mention Pro and Max, but Team works (Tirion 0.5.0.983, Claude Code 2.1.353).
- **2026-12-21:** Running `gh repo fork streamlink/streamlink --clone=true` from a Tirion session
  (Tirion 0.5.0.983, shell sandbox on) left the new clone without a `.git` directory: Tirion moved it to
  `streamlink/.git-made-by-a-sandboxed-command` because a sandboxed command had created it. The clone
  only worked after renaming it back outside the sandbox. Steps: in Auto mode, ask Tirion to fork and
  clone any repo with `gh`. Expected: a sandboxed `git clone` into the workspace is allowed, or Tirion
  asks first instead of moving the directory after the fact.

## Omega

- **2026-12-21:** Cookbook recipe 52 ("coding agent as worker") is untested with a real coding CLI.
  Its 120 s default timeout and hidden environment (`inheritEnv: false`) don't suit one.
- **2026-12-21:** The cookbook imports `@omega/core`, which only resolves inside the repo. On npm,
  `@omega/*` belongs to an unrelated third party, a supply-chain trap for anyone copying recipes.
- **2026-12-21:** `omega workflow run` doesn't persist mid-run, so a killed process leaves nothing to
  resume from unless you write your own checkpoints.
- **2026-12-21:** `memoryQuarantineVerdict()` (`@future-agi/omega-memory` 1.9.0) is documented as "the
  metadata block to merge into a record", but it returns the bare verdict. Merging it into `metadata`
  (`metadata: { ...memoryQuarantineVerdict({ reason: 'needs_review' }) }`) is silently ignored: the record
  is stored, `isQuarantinedMemoryRecord` returns false, and default `search` recalls it. It only works as
  `metadata: { [MEMORY_QUARANTINE_METADATA_KEY]: verdict }`. Repro: `npx tsx spikes/omega/memory.ts`,
  step 3. Expected: the helper returns `{ omegaQuarantine: verdict }`, or the docstring says to nest it.
- **2026-12-21:** `agent({ tools: [] })` is documented as "offers none on every path ... but keeps its
  `handoffs` tool and the forge tools", yet in a `createOmega` app with two agents the model is also
  offered `ask_agent` and `ask_agent_result` (core 1.9.0). Repro: `npx tsx spikes/omega/handoff.ts`
  prints the tool names the clerk sees. Expected: no agent-as-tool tools, or the docs list them.
- **2026-12-21:** In a fan-in workflow (two agent steps into one agent step), the join step's default
  input is `{ inputs: [...] }` holding each predecessor's whole run envelope (run, session and trace ids,
  counts), which is serialized into the next model's prompt. Repro: `npx tsx spikes/omega/parallel-branch.ts`
  ("judge's default join input"). Workaround: an explicit `input` template or `reduce`. The docs don't
  show what a fan-in agent step receives.
- **2026-12-21:** Recipe 41 drives `omega durable-task due-run` and `omega worker` from
  `packages/cli/dist`, but none of `@future-agi/omega-core`, `-sdk` or `-memory` 1.9.0 ships an `omega`
  bin. The CLI is the separate npm package `@future-agi/omega` (`npm view @future-agi/omega@1.9.0 bin`).
  The recipe page doesn't say which npm package to install. Also, `DurableRunController.submit` and
  `DurableRunWorker` queue agent runs (`AgentSpec` + `RunInput`) only, not workflows, which the scheduling
  docs don't say.
