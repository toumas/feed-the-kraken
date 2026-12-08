# Expanded testing — 18 October 2026

Local testing of the current worktree, including the readiness and flogging
landscape fixes. No production deployment was made.

## Results

- Full unit suite: **454 tests passed across 42 files**.
- Live Worker checks: duplicate-tab presence and disconnect/reconnect during a
  pending action both passed.
- **33 browser checks passed on Playwright 1.57.0**, eleven each in Chromium,
  Firefox, and WebKit. Coverage includes lobby return, captain announcement and
  dismissal persistence, automatic roles, unknown voyage codes, kick and rejoin,
  navigation protection, profile persistence, manual five-player roles,
  unavailable/cancelled role choices, and full eleven-player manual roles.
- Firefox completed the full eleven-player reload voyage on Playwright 1.56.1
  before the upgrade (2.4 minutes).
- Upgraded WebKit full voyage: **passed in 4.0 minutes with tracing enabled**.
  This includes the previously crashing flogging reload and later elimination
  reloads, victory on all eleven clients, and lobby return for all eleven.
- App and Worker TypeScript checks: passed after the dependency upgrade.
- Biome and whitespace checks: passed.

## Fixes in this batch

### Role-reveal helper timing

Tracing stretched five separate Playwright click calls beyond the application's
existing two-second reveal window. The trace recorded calls spanning 21.54s to
24.25s; the screenshot showed only four active tap indicators. This was a test
helper failure, not evidence of an application role-reveal bug.

Both helpers now send one five-click sequence with a 50ms inter-event delay.
The application timing requirement is preserved. Both helpers were verified in
all three browsers, including eleven-player manual assignment.

[Before](role-reveal-helper-before.jpeg) ·
[After](role-reveal-helper-after.png)

### WebKit reload crash

The initial WebKit voyage and isolated diagnostics crashed on the requester's
reload during pending flogging. The macOS crash reports consistently recorded
`EXC_BREAKPOINT` / `SIGTRAP` in `WebCore::Navigation::initializeForNewWindow`,
followed by document-loading frames. The dedicated diagnostic run preserved
`page.reload: Page crashed` at line 241 of the eleven-player reload scenario.

This matches the documented [Playwright 1.56 WebKit reload regression](https://github.com/microsoft/playwright/issues/37766).
The maintainer states that its fix ships in 1.57. The test-only dependency and
lockfile were updated from 1.56.1 to 1.57.0, and matching browser binaries were
installed. The application code was not changed in this batch.

[After: WebKit victory](webkit-157-victory.png) ·
[After: eleven back in the lobby](webkit-157-lobby.png) ·
[After: landscape result](webkit-157-landscape.png)

[Before-upgrade failure trace](/private/tmp/kraken-webkit-final-results/eleven-player-reload-Eleve-31c79-reloads-and-finish-a-voyage-webkit/trace.zip)

The lockfile also synchronizes its root PartyServer version metadata to the
existing exact pin in package.json; its resolved dependency remains unchanged.

## Full voyage coverage

Eleven isolated mobile browser sessions join and choose roles, verify original
cultist privacy, handle readiness with an offline player reconnecting, distribute
guns, complete quizzes and conversions, prevent repeated conversion, reload both
sides of pending actions, decline and retry a cabin search, dismiss flogging
results in landscape, remove a tongue, claim cabin positions, deny command,
complete two Kraken eliminations, observe cult victory on all clients, and return
all eleven to the lobby. The scenario checks for unhandled browser page errors.

## Reproduction

With the local Next.js app and Worker running:

```sh
npx playwright install chromium firefox webkit
NODE_OPTIONS=--no-experimental-webstorage npm run test:unit
npm run test:multiplayer-presence
PLAYWRIGHT_BASE_URL=http://127.0.0.1:3000 npx playwright test \
  e2e/game.spec.ts e2e/role_selection.spec.ts \
  e2e/navigation-protection.spec.ts e2e/persistence.spec.ts \
  e2e/join-errors.spec.ts e2e/kick_player.spec.ts \
  e2e/first_captain.spec.ts e2e/back_to_lobby.spec.ts \
  --project=chromium --project=firefox --project=webkit --retries=0 \
  --output=/private/tmp/kraken-157-smoke-results
KRAKEN_EVIDENCE_DIR=/private/tmp/kraken-webkit-157-evidence \
  PLAYWRIGHT_BASE_URL=http://127.0.0.1:3000 npx playwright test \
  e2e/eleven-player-reload.spec.ts --project=webkit --retries=0 \
  --trace=retain-on-failure --output=/private/tmp/kraken-webkit-157-results
npm run typecheck
```

Concurrent Playwright commands need separate output directories: an intermediate
traced attempt lost cleanup artifacts when another invocation reused the default
directory. The preserved diagnostic and final verification use dedicated paths.
