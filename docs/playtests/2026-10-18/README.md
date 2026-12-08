# Eleven-player playtest — 18 October 2026

Local Next.js frontend and local PartyServer Worker, with eleven isolated
Chromium browser contexts at 430 × 932, plus a 932 × 430 landscape check.
No production deployment or production game was changed.

## Bug reproduced and fixed

The readiness dialog exceeded a landscape phone's viewport with eleven players.
Its heading was clipped and only 40% of the Cancel button was in the viewport,
even after Playwright attempted to scroll it into view.

The shared readiness dialog now has a viewport height limit and a shrinking,
scrollable player list. Its heading and actions remain visible. The dialog itself
can scroll as a fallback when its other content exceeds the available height.

[Before](landscape-readiness-before.png) · [After](landscape-readiness-after.png)

The added browser regression checks that the heading and Cancel button are fully
in view, then scrolls to player eleven and checks Cancel remains fully visible.
It cancels the ritual and continues the full voyage.

## Coverage

- Eleven-player manual role assignment and original cultist privacy.
- Readiness with an offline player and reconnection.
- Guns stash allocation and quiz completion.
- Original cultist conversion and prevention of repeat conversion.
- Cabin search, flogging, tongue removal, and cult cabin search.
- Denial of command, feeding crew to the Kraken, cult victory, lobby return.
- Resilience scenario: competing cabin claims under delayed updates, cancellation
  and retry, early elimination, disconnected gun recipient, reallocation,
  host reload, victory, and a new automatically assigned eleven-player voyage.

## Checks

- Both eleven-player browser scenarios passed (4.1 minutes combined).
- Final full voyage with landscape regression passed (2.3 minutes).
- No browser page errors in either scenario.

- Relevant component tests: 26 passed.
- TypeScript checks: passed for app and Worker.
- Biome check and git diff whitespace check: passed.

Run browser scenarios with local servers already started:

```sh
NEXT_PUBLIC_PARTYKIT_HOST=localhost:1999 npm run dev
npm run worker:dev
PLAYWRIGHT_BASE_URL=http://127.0.0.1:3000 npx playwright test \
  e2e/eleven-player-playthrough.spec.ts \
  e2e/eleven-player-resilience.spec.ts --project=chromium --retries=0
```

The app is a physical board-game companion: these tests cover the application's
voyage and ritual flows, rather than simulating the physical navigation board.
