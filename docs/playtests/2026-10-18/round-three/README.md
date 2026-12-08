# Another eleven-player voyage — 18 October 2026

Eleven isolated mobile Chromium sessions connected to the local Next.js app and
local PartyServer Worker. This extends the earlier playthrough with requester and
target reloads during pending actions, a declined cabin search followed by retry,
and a landscape check of the public flogging result.

## Reproduced bug

After flogging, rotating to 932 × 430 puts the Done button completely outside the
viewport. Attempting to scroll the button into view does not recover it (viewport
intersection ratio: 0). The fixed overlay has no scroll container and an unnecessary
400-pixel content spacer. This prevents the affected player from dismissing the
result to continue playing.

The fix removes that spacer, limits the result panel to the current viewport,
and enables scrolling while preserving the size of the result content and button.

[Before](landscape-flogging-before.png) · [After](landscape-flogging-after.png)

## Full voyage coverage

- All eleven join, choose roles, and reveal them; original cultist privacy checked.
- Guns stash readiness with an offline player, reconnect, distribution, quizzes.
- Original cultist conversion, duplicate prevention, another conversion.
- Cabin search: requester reload, target reload, decline, retry, private reveal.
- Flogging: requester and target reload, acceptance, landscape result dismissal.
- Tongue removal: requester and target reload, acceptance.
- Cult cabin search with eleven claims and quiz completion.
- Denial of command and two Kraken eliminations; requester and target reload
  before accepting each elimination.
- Cult victory visible to all eleven, followed by all eleven returning to lobby.
- No unhandled browser page errors.

## Verification

- Initial browser reproduction failed on the offscreen Done button.
- Game-page component tests: 32 passed.
- TypeScript checks for app and Worker: passed.
- Full eleven-player browser voyage: passed in 2.3 minutes.
- Biome and git diff whitespace checks: passed.

[Victory evidence](cult-victory-verified.png) ·
[Eleven players back in the lobby](eleven-back-in-lobby-verified.png)

Run with local servers already running:

```sh
PLAYWRIGHT_BASE_URL=http://127.0.0.1:3000 npx playwright test \
  e2e/eleven-player-reload.spec.ts --project=chromium --retries=0
```

Screenshots and checks cover the companion app's full voyage workflow. The
physical navigation board is outside the app. No deployment was made.
