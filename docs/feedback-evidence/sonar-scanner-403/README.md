# Scanner 403 with a revoked token

**Cause (confirmed by the account owner):** the `SONAR_TOKEN` secret held a token that had been revoked.
The owner revoked it on 2026-12-23 after creating a new one.

**Finding:** the scanner's 403 ("Failed to query JRE metadata") does not say the token is revoked, and
it fails at the JRE download, which looks unrelated to authentication.

**Repro:** revoke a token, then run `SonarSource/sonarqube-scan-action` with it.

**Fix:** the new token was set as the secret (2026-12-23T05:42:47Z). The re-run of run 51257158024
(attempt 2, head 19ea569) passed, including the SonarCloud scan, and the quality gate was OK.

The failing log lines are in [ci-log.txt](ci-log.txt).
