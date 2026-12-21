# Court minutes — run run-2026-12-21

Times are shown in Asia/Kolkata. 20 events recorded.

## Record

```text
── 2026-12-21 ──
22:00:00  🏛️ SYSTEM        Court is in session: 3 security issues on the docket
22:00:04  🛎️ BAILIFF       Case #17 opened: python:S4790 weak hash in src/streamlink/cache.py:42
22:00:05  🔍 INVESTIGATOR  Reading the flagged line, its callers and git history
22:01:12  🔍 INVESTIGATOR  💰 claude-haiku-5-5: 12,840 in / 1,630 out tokens (run total 12,840 in / 1,630 out)
22:01:13  🔍 INVESTIGATOR  Case file ready: MD5 only builds a cache key from the URL
22:01:13  🔍 INVESTIGATOR  Handing the case file to the prosecutor and the defender
22:02:40  ⚔️ PROSECUTOR    MD5 is broken; an attacker could force cache collisions
22:02:41  🛡️ DEFENDER      The key never protects anything; collisions only cost a cache miss
22:02:41  ⚔️ PROSECUTOR    💰 claude-sonnet-5-5: 9,200 in / 840 out tokens (run total 22,040 in / 2,470 out)
22:02:42  🛡️ DEFENDER      💰 claude-sonnet-5-5: 9,310 in / 905 out tokens (run total 31,350 in / 3,375 out)
22:12:07  ⚖️ JUDGE         Case #17 (python:S4790): SAFE, confidence 0.91 — cites P-3
22:12:07  ⚖️ JUDGE         💰 claude-opus-5-5: 15,420 in / 2,210 out tokens (run total 46,770 in / 5,585 out)
22:12:08  📜 CLERK         SAFE ruling held for a human; precedent P-3 cited, nothing new recorded
22:35:30  ⚖️ JUDGE         Case #18 (githubactions:S7630): EXPLOITABLE, confidence 0.88
22:50:11  🔧 FIXER         Tirion opened PR #41 on the fork: pass the PR title through an env var
23:11:59  ✅ VERIFIER      SonarQube still reports 1 issue on PR #41
23:12:00  🔧 FIXER         Appeal 1 of 2: sending Sonar's findings back to the fixer
23:59:58  ✅ VERIFIER      Quality gate passed on PR #41

── 2026-12-22 ──
00:00:02  ⚖️ JUDGE         Case #19 (python:S2245): no verdict after two rounds of evidence
00:01:00  📰 REPORTER      Court adjourned: 1 fixed, 1 held for a human, 1 hung jury
```

## Rulings

- SAFE: 1
- EXPLOITABLE: 1

## Model usage

| Model | Calls | Input tokens | Output tokens |
| --- | ---: | ---: | ---: |
| claude-haiku-5-5 | 1 | 12,840 | 1,630 |
| claude-sonnet-5-5 | 2 | 18,510 | 1,745 |
| claude-opus-5-5 | 1 | 15,420 | 2,210 |
| **Total** | 4 | 46,770 | 5,585 |
