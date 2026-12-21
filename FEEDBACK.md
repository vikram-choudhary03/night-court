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
