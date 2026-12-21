# Night Court architecture

> May still change. This is the current design (PRD §6).

## Two repos

| Repo                              | Purpose                                            | SonarQube project                |
| --------------------------------- | -------------------------------------------------- | -------------------------------- |
| `night-court` (public, MIT)       | Agents, workflows, report generator, GitHub Action | `vikram-choudhary03_night-court` |
| `streamlink` fork (public, BSD-2) | The codebase on trial                              | `vikram-choudhary03_streamlink`  |

## System

```
                                    ┌──────────────────────────┐
   ⏰ 10 PM nightly ─────────────▶  │ OMEGA durable scheduler  │  (one run per night, never twice)
                                    └────────────┬─────────────┘
                                                 ▼
 ┌─────────────────────────── OMEGA: the courthouse (crash-safe workflow) ─────────────────────────┐
 │   🛎  BAILIFF ──────▶ pulls the docket from SonarQube (security issues on the fork)             │
 │        │              skips cases already ruled (memory) → opens one "case" per issue          │
 │        ▼                                                                                       │
 │   🔍  INVESTIGATOR ──▶ flagged line, callers, data flow, git history → case file              │
 │        ▼                                                                                       │
 │   ⚔️  PROSECUTOR  ║  🛡  DEFENDER      (parallel, arguing from the case file only)              │
 │        └─────┬─────┘                                                                           │
 │              ▼                                                                                 │
 │   ⚖️  JUDGE ─────────▶ verdict + confidence; cites precedents; may ask for more evidence once │
 │        ├── EXPLOITABLE ─▶ 🔧 FIXER ──▶ [ TIRION headless ] ──▶ PR on fork                     │
 │        │                     ✅ VERIFIER ◀── SonarQube result for that PR                      │
 │        │                        ├─ pass ─▶ merge                                               │
 │        │                        └─ fail ─▶ APPEAL → Fixer with Sonar's findings (×2) → human   │
 │        └── SAFE ────────▶ held for a human (agents NEVER mark safe themselves)                 │
 │   📜  CLERK ─────────▶ court minutes in runs/ + precedents (pending until ratified)             │
 │   💾 checkpoint after every step                                                               │
 └───────────────────────────────────────────────┬────────────────────────────────────────────────┘
                                                 ▼
   📰  COURT REPORTER (end of run) ──▶ 🌐 HTML docket ──▶ 📋 GitHub issue (checkboxes) ──▶ Slack + Discord
                                                 ▼
   👤 human ticks boxes ──▶ GitHub Action ──▶ SonarQube: `accept` + comment ──▶ precedent ratified
```

## One case as a workflow

```
 step 1         step 2            step 3                  step 4        step 5          step 6
┌────────┐ 💾 ┌────────────┐ 💾 ┌───────────────────┐ 💾 ┌────────┐ 💾 ┌─────────┐ 💾 ┌────────┐
│ intake │──▶ │investigate │──▶ │ prosecute ║ defend │──▶ │ judge  │──▶ │ fix via │──▶ │ verify │
└────────┘    └────────────┘    └───────────────────┘    └────────┘    │ Tirion  │    └───┬────┘
                                                                       └────▲────┘        │
                                                                            └── appeal ───┘
```

The steps map to `CaseStep` in `src/contracts/case.ts`. A checkpoint (`src/contracts/checkpoint.ts`) is
saved after every step; on restart a case resumes at its `nextStep`. The step running at the moment of a
crash re-runs, so every external call in it must be idempotent.

## Contracts

`src/contracts/` holds the zod schemas every module codes against: `Case`, `CaseStep`, `CaseFile`,
`Argument`, `Ruling`, `FixAttempt`, `Precedent`, `CourtEvent` (one JSONL line per event) and
`Checkpoint`. Changing a contract must be called out in the PR description.
