# Contributing: Git workflow for Acoustic Sense

Two people work on connected parts of one system:

| Person | GitHub | Owns |
|---|---|---|
| Muhammad Hamza | `ViRus06-R` | Web app, REST API, ingestion, database schema |
| Faaiz Khan | `faaizkhanM` | DevOps layer (Docker, Jenkins, Grafana, secrets), node simulator, firmware-side contract |

The MQTT message format and the REST API are the seams between those parts. The rules below make sure they can only change in a way both sides have seen. `.github/CODEOWNERS` lists who owns which files.

## 1. Branches

`main` is always deployable and protected. Nobody pushes to it directly. Every change is a short-lived branch off `main`, merged through a pull request.

| Prefix | Use for | Example |
|---|---|---|
| `feat/` | New behaviour | `feat/alert-export-filters` |
| `fix/` | Bug fixes | `fix/heartbeat-timeout-off-by-one` |
| `contract/` | Changes to MQTT payloads/topics or API request/response shapes | `contract/telemetry-add-battery-mv` |
| `ci/` | Jenkinsfile, Docker, compose, Grafana | `ci/selenium-stage` |
| `test/` | Tests only | `test/rbac-reports-export` |
| `docs/` | Documentation only | `docs/broker-tls-setup` |
| `chore/` | Dependencies, refactors with no behaviour change | `chore/bump-next-16-5` |

Use lower-case kebab-case and keep each branch to one topic. Delete the branch after merging.

## 2. Commit messages ([Conventional Commits](https://www.conventionalcommits.org/))

```
<type>(<scope>): <imperative summary, max 72 chars>

<why, if not obvious>

BREAKING CHANGE: <what breaks and what the other side must do>   (only when it applies)
```

- **Types:** `feat`, `fix`, `contract`, `ci`, `build`, `test`, `docs`, `refactor`, `chore`.
- **Scopes:** `mqtt`, `api`, `auth`, `ui`, `db`, `alerts`, `nodes`, `docker`, `jenkins`, `grafana`, `secrets`, `sim`.
- **Breaking payload or API changes** add `!` after the scope and a `BREAKING CHANGE:` footer, for example `contract(mqtt)!: rename score to mean_score`.

```
feat(alerts): add CSV export filter for severity
fix(mqtt): drop telemetry whose node_id differs from the topic
contract(mqtt): add optional battery_mv to telemetry
ci(jenkins): run Selenium RBAC suite against the compose stack
```

## 3. Pull requests

1. Open the PR from your branch to `main`, fill in the template, and keep it small (under about 400 changed lines where possible).
2. **Jenkins must be green**: secret scan, lint and typecheck, unit tests, Docker build, compose stack, and the Selenium RBAC tests.
3. **One approving review from a code owner** who is not the author. With two people, this means the other person always reviews.
4. **Squash-merge.** The squash commit title follows the commit convention above. This keeps `main` as one readable commit per change.
5. Resolve every review conversation before merging. Re-request review after significant pushes.

### Contract changes (MQTT payloads, topics, API shapes)

These files describe the same contract and must change together, in one PR:

| File | Role |
|---|---|
| `docs/mqtt-contract.md` | Written contract; the firmware is built from it |
| `lib/server/ingest.ts` | What the backend accepts (Zod schemas) |
| `scripts/simulator.py` | What the stand-in nodes publish |
| `tests/contract/mqtt-contract.test.ts` | Fails in CI if the three above disagree |

- Prefer **additive** changes: new optional fields. The backend already ignores unknown fields, so old firmware keeps working.
- A **breaking** change (rename, remove, type change, new required field) needs the `contract/` branch prefix, a `!` commit, and a note in the PR saying when the firmware will be updated.
- API routes keep their path and response shape. Add a field rather than changing one.

## 4. Secrets

- Never commit `.env`, `.env.local`, keys, certificates, database dumps or `mosquitto/passwd`. `.gitignore` blocks them, and the Jenkins **Secret scan** stage fails the build if one slips through.
- New configuration goes in three places: read it from `process.env`, validate it in `lib/server/env.ts`, and add it to `.env.example` / `.env.docker.example` with an **empty** value.
- Run `sh scripts/ci/check-secrets.sh` before pushing.
- If a secret was ever committed, **rotate it**. Deleting it in a later commit does not remove it from history.

## 5. Branch protection on `main` (one-time setup, repo admin)

Go to Settings > Branches > Add rule for `main` and turn on:

- Require a pull request before merging: 1 approval, dismiss stale approvals, require review from Code Owners.
- Require status checks to pass: the Jenkins status (via the GitHub Branch Source plugin).
- Require conversation resolution.
- Do not allow bypassing the above settings, and block force pushes and deletions.

## 6. Releases

Tag releases on `main` as `vMAJOR.MINOR.PATCH` (for example `v0.3.0`). A breaking contract change bumps MINOR while the project is at 0.x. Jenkins tags images with the short commit SHA. A release tag is what gets deployed to the demo VM after the manual approval step.
