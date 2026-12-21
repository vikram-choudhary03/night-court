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
- **2026-12-21:** A headless Build run silently ran on a cheaper model: `result-json` showed
  `configured_model: claude-sonnet-5-5` but `effective_model: claude-haiku-5-5`, and nothing on
  stderr flagged the switch apart from the model name in the final summary line. Steps:
  `echo "add a docstring to random_token in src/streamlink/utils/random.py" | tirion --prompt - --mode build --format result-json --result-file r.json`
  in a Streamlink checkout, then `jq '{configured_model,effective_model}' r.json`. Expected: a
  documented flag to pin the model for a headless worker, or a warning when routing downshifts.
- **2026-12-21:** In `--prompt` runs, exit code `143` means SIGTERM, `--timeout` expiry, or an
  update stopping the run (`tirion --help`, "Exit codes"). A worker can't tell a timeout from a kill
  without parsing the result file. A distinct code for timeout would make retry logic simpler.
- **2026-12-21:** After SIGTERM, a `--prompt` run prints
  `next: continue it in the session with tirion --resume sess_…`, but that command opens the TUI.
  The headless form is `tirion --resume sess_… --prompt -` with a new prompt, and the resumed run
  starts a new turn instead of finishing the cut-off one. Steps: start any `--prompt` run, send
  SIGTERM after a few seconds, and read the hint on stderr.
- **2026-12-21:** `tirion --help` says to run `tirion help headless` for the result schema, but that
  guide is one paragraph and doesn't describe the `result-json` fields. The real shape had to be read
  off a live run: usage is nested under `usage.session`, `usage.turn` and `usage.pricing_status`, and
  a cancelled run omits `stop_reason`, `effective_model`, `turn_ids` and `final_text` instead of
  writing them as null.
- **2026-12-21:** In Auto mode, the outer session held `git checkout -- <file>` in the target repo as
  "discards uncommitted work this session didn't make", although a headless `tirion --prompt` child
  started by that same session had made the edit. Edits made by nested runs aren't traced back to the
  parent. Workaround: commit the edits on the throwaway branch, then delete it.

## Omega

- **2026-12-21:** Cookbook recipe 52 ("coding agent as worker") is untested with a real coding CLI.
  Its 120 s default timeout and hidden environment (`inheritEnv: false`) don't suit one.
- **2026-12-21:** The cookbook imports `@omega/core`, which only resolves inside the repo. On npm,
  `@omega/*` belongs to an unrelated third party, a supply-chain trap for anyone copying recipes.
- **2026-12-21:** `omega workflow run` doesn't persist mid-run, so a killed process leaves nothing to
  resume from unless you write your own checkpoints.
