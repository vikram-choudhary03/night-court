# Sonar client fixtures

Responses used by `src/sonar/*.test.ts`. Recorded on 2026-12-22 from the public, unauthenticated
SonarQube Cloud API (no token was sent or stored), then trimmed to the fields the client reads.
Issue keys, rules, paths and messages are real; analysis UUIDs, hashes, dates and effort were
dropped.

| File                                        | Source                                                                                                                                                                                  |
| ------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `issues-search-page1.json`, `-page2.json`   | recorded `api/issues/search?componentKeys=vikram-choudhary03_streamlink&impactSoftwareQualities=SECURITY&issueStatuses=OPEN&ps=3`, split into two pages of `ps=2` with `total` set to 3 |
| `issues-search-former-hotspot.json`         | recorded, same query with `tags=former-hotspot`, first 2 of 30 issues, `total` set to 2                                                                                                 |
| `issue-open.json`                           | recorded `api/issues/search?issues=AaKYj7Smf69cmf-_Z1yG&additionalFields=comments,transitions` (anonymous)                                                                              |
| `issue-open-authenticated.json`             | derived: as above with the `transitions` an issue admin sees                                                                                                                            |
| `do-transition-accept.json`                 | derived: the issue after `transition=accept` (status `RESOLVED`, resolution `WONTFIX`, `issueStatus` `ACCEPTED`)                                                                        |
| `add-comment.json`, `issue-accepted-*.json` | derived: the accepted issue with / without the court's comment                                                                                                                          |
| `gate-ok.json`                              | recorded `api/qualitygates/project_status?projectKey=vikram-choudhary03_night-court&pullRequest=5`                                                                                      |
| `gate-none.json`                            | recorded `api/qualitygates/project_status?projectKey=vikram-choudhary03_streamlink` (no gate on the fork)                                                                               |
| `gate-not-found.json`                       | recorded HTTP 404 body for a pull request that has no analysis yet                                                                                                                      |
| `gate-error.json`                           | derived from `gate-ok.json` with `new_security_rating` failing                                                                                                                          |
| `rate-limited.json`, `maintenance.html`     | synthetic: a 429 and an HTML page were not provoked on purpose                                                                                                                          |

The write endpoints (`do_transition`, `add_comment`) were not called while recording: they change
real issues. Their fixtures follow the documented `{ "issue": { ... } }` response shape.
