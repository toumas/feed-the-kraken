# Snake roguelite prototype

Classic snake as a roguelite: your body is your build. It is a package of its
own, apart from the Feed the Kraken companion, and tests one question: is it
fun to build a gut while you steer?

```sh
npm install
npm run dev                          # play it
npm test                             # unit tests
npm run test:oracles                 # the oracles, then their gaps, one at a time
npm run test:oracles -- --no-mutants # only the oracles
npm run typecheck && npm run lint:oracles
npm run build                        # one HTML file, dist/index.html
```

The interface uses [UI SDK](https://ui-sdk.dev). Its docs for the installed
version are in `node_modules/@ui-sdk/react/docs/llms.txt`. The oracles are in
`oracles/`; the repository's `AGENTS.md` says how to work with them.

## The rules

Approved by Tuomas Ukkola (GitHub toumas), 2026-12-30. The oracles hold the
code to them.

- **Digestion.** Food stays on the cell where you ate it while your body slides
  over it, one segment per step. Organs trigger in order, and it pays out as
  nutrition when it leaves the tail.
- **Growth.** Each payout adds a plain segment at the tail.
- **Biting yourself cuts you there.** You lose everything behind the bite,
  including undigested food, and the severed piece becomes a wall.
- **Hitting a wall costs 3 tail segments.** You die below length 3.
- **Room.** Reach a nutrition quota within a step limit. Then the exit opens:
  leave, or stay for extra length while hazards ramp up.
- **Shop.** Pay in plain segments, and swap an organ in for any plain segment
  you have left. The shop does not reorder organs.

Food is worth 1 when you eat it.

| Organ | What it does to the food that slides over it |
| --- | --- |
| Stomach | +2 |
| Doubler | ×2 |
| Splitter | Cuts it into two halves, and each triggers the organs behind it |
| Hoarder | +1 per plain segment behind it |
| Venom gland | Bursts on the cell where you ate |
| Ghost rib | Nothing: you can cross your body here |

So food through a Stomach and then a Doubler pays 6, and the other way round 4.

## Readings to confirm

The rules above leave these open. The code does the following, and nobody has
decided it yet.

- The tip of your tail is safe to enter, because it leaves as you arrive,
  unless food is about to pay out there.
- A wall you hit stops you where you are until you turn, and no step is
  counted. Undigested food under the 3 lost segments is lost too.
- A venom burst dissolves the walls in the 3×3 cells around the food, and the
  food gains +1 per wall.
- A Hoarder counts a segment that grows on the same step.
- Food you eat is replaced at once, so that a room always holds 3. Food, the
  exit and rocks land at random on free cells that you can reach.
- Once the exit is open, a rock falls after 10 steps, then after 9, 8 and so on
  down to 3. It never falls within 2 steps of your head, nor beside the exit.
- If you reach the quota when no cell is free for the exit, it opens as soon as
  one is.
- The shop takes the plain segments nearest the tail, and never leaves you
  shorter than 3.

## Controls

Turn with the arrow keys, WASD or a swipe. Hold Space, or the button, for slow
motion: it lasts 5 seconds and comes back in 12. P or Escape pauses.

## A run

Three rooms of 15 by 15 cells, with the shop after the first two. You start 6
long with one Stomach. The shop sells 3 organs, picked at random. The numbers
are for tuning, and are in `src/engine/run.ts`.

| Room | Quota | Step limit | Rocks |
| --- | --- | --- | --- |
| 1 | 15 | 130 | 4 |
| 2 | 60 | 150 | 9 |
| 3 | 220 | 170 | 14 |

| Organ | Price in segments |
| --- | --- |
| Doubler | 4 |
| Splitter, Hoarder | 3 |
| Stomach, Venom gland | 2 |
| Ghost rib | 1 |

Two turns can wait, one for each step, so quick double turns work. A turn back
on your own neck is ignored.

## Not in the prototype

Enemies and encircling them, bosses, the Egg sac, molting, and unlocks.
