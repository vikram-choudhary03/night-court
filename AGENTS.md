# Rules for every task in night-court

- Language: TypeScript (ESM, strict). Validate external data with zod. No `any`.
- Shared types live in src/contracts/. Do not change a contract without saying so in the PR description.
- Each module owns its folder (src/<module>/) and has tests in the same folder (*.test.ts).
- Tests are required for every change. Coverage of new code must stay >= 80%; avoid duplicated code (<3%).
- Never push to main. Work on a branch and open a pull request; SonarQube must pass before merge.
- Never commit secrets. Read keys only from environment variables (see .env.example). Test fixtures
  must not contain anything that looks like a real token, password or key.
- Omega packages: only @future-agi/omega-*, exact pinned versions. Never install from @omega/*.
- Prefer Omega's documented APIs; when unsure, read the installed package source in node_modules
  and the cookbook recipes 39, 41, 52 rather than guessing names.
- External calls (SonarQube, GitHub, Tirion) must be idempotent or guarded, because a step can re-run
  after a crash.
- Log through the court event logger (src/log/), never console.log in library code.
- If a sponsor tool (Sonar, Tirion, Omega) behaves unexpectedly, add a dated line to FEEDBACK.md.
- Keep PRs small and focused; describe what changed and how it was tested.
