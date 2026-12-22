## What and why

<!-- One or two sentences. Link the issue / SRDS requirement if there is one. -->

## Type

- [ ] feat  - [ ] fix  - [ ] contract (MQTT payload / topic / API shape)  - [ ] ci / build  - [ ] docs  - [ ] test  - [ ] refactor / chore

## Contract checklist (required when the type is "contract", or the PR touches `docs/mqtt-contract.md`, `lib/server/ingest.ts`, `scripts/simulator.py`, `app/api/**`)

- [ ] `docs/mqtt-contract.md`, `lib/server/ingest.ts` and `scripts/simulator.py` change **in this same PR**
- [ ] `tests/contract/mqtt-contract.test.ts` passes (it fails when those three disagree)
- [ ] Breaking change? Commit uses `!` / `BREAKING CHANGE:` and the firmware side was told (link)
- [ ] API route kept its path and response shape, or the change is listed below

## Secrets and config

- [ ] No password, token, key or real `.env` in the diff (`sh scripts/ci/check-secrets.sh` is clean)
- [ ] New settings are read from the environment, added to `lib/server/env.ts` and to the env templates with an empty value

## Evidence

- [ ] Jenkins pipeline green (lint, unit, compose up, Selenium RBAC)
- [ ] Screenshots / logs for UI or behaviour changes
