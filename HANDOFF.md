# Oracle testing handoff

## Current state

Three oracles cover cabin search, conversion, and voyage admission and reset. Their files and shared driver are in `party/oracles/`. The corresponding fixes are in commits `8815c97`, `c380e7f`, and `6596dcc`. Commit `cdb5de5` adds coverage for a restored cabin search with missing status.

The fixes reevaluate cabin readiness after a disconnect, restrict conversion target selection to the Cult Leader, and ignore resets during unfinished manual role selection. Offline officers retain their cabin reservations.

## Verification

The latest gap check passed 378 oracle tests and reported zero gaps for the selected owned functions. The existing 454 unit tests passed during this work. Typecheck and changed-file Biome checks passed. The gap check excluded `e2e/composition.test.ts` because Vitest cannot load its Playwright test. Browser tests were not run.

Run the gap check with a fresh output directory:

```sh
NODE_OPTIONS=--no-experimental-webstorage npx oracle-gaps --package . --source party/machine/cabin-claims.ts,party/machine/gameMachine.ts,app/utils/conversion-targets.ts --seed 1212 --out "$(mktemp -d)"
```

Zero gaps applies to the functions declared in the oracle ownership lists. Much of the game machine remains unowned by these oracles.

## Next work

A restored snapshot can indicate cabin setup while `cabinSearchStatus` is missing. The oracle checks that this does not crash, but the ritual remains stuck. Consider cancelling the incomplete ritual and returning to idle, with coverage through snapshot restoration. Review this recovery behavior before implementing it.

An independent review of the oracle laws, models, and ownership would help assess coverage, particularly inline XState actions and transport authentication. The conversion fix validates the player ID carried by the event. It does not authenticate that ID against the sending connection.
