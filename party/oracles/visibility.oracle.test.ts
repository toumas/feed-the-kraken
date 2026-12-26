/**
 * This oracle owns what each connection learns about hidden roles.
 * party/visibility.ts turns the game state into the view of one seat; the
 * server sends every connection the view of the seat it holds, and an
 * unseated connection the view of no seat.
 *
 * ```ts
 * viewFor("p7", snapshot).context.originalRoles // → the original Pirates when p7 is a Pirate
 * viewFor("p2", snapshot).context.assignments // → { p2: "SAILOR" } for a Sailor
 * viewFor("p3", snapshot).context.assignments // → p3's role and the Cult Leader once p3 is converted
 * viewFor(undefined, snapshot).context.assignments // → {} before a join
 * gameStarted(snapshot) // → { type: "GAME_STARTED" }, no roles
 * ```
 *
 * Why not send everything and let the client hide it? Every client can read
 * its own socket, so whatever it receives, its player knows.
 * For every seat and every moment, the view names a role only when the
 * player may know it: their own current and original role and their own
 * manual pick; a Pirate the original Pirates; the Cult Leader every convert,
 * their pick in the ritual, the ritual's result and, while a Cult Cabin
 * Search is active or completed, the roles of the Captain, Navigator and
 * Lieutenant claimants; a converted player the Cult Leader and their own
 * conversion; the searcher of a Captain's Cabin Search its result. A
 * connection without a seat, or whose player has left the voyage, learns no
 * role, whatever the players are called. Nobody receives the initial deal
 * kept for resets, and GAME_STARTED carries its type and no role.
 * For every seat, everything else in the view, the state value included,
 * equals the game state, but for the quizzes of the Cult's Conversion, Guns
 * Stash and Cabin Search, whose questions, answers and results each seat
 * receives only for itself (the ritual, guns and search-quiz oracles judge
 * them).
 * Decision by Tuomas Ukkola (GitHub tuk-solita), 2026-12-16: these
 * visibility rules, approved as proposed; Decision by Tuomas Ukkola (GitHub
 * tuk-solita), 2026-12-20: each phone receives only its own part of the
 * Cult Cabin Search's quiz; 2026-12-22: and of the ritual's quiz.
 * For every seat during a manual deal, the view shows the whole composition,
 * its own pick and who has confirmed, so another player's pick changes
 * nothing it receives. Decision, same day: hide picks during selection.
 * For every moment after the deal, the Cult Leader's view marks as
 * convertible exactly the players the server would accept
 * (ConversionView.tsx). Decision 2026-12-17: the picker must agree.
 *
 * The model deals the eleven roles from the plan, replays conversions,
 * Captain's Cabin Searches and a Cult Cabin Search, and lists the role facts
 * each seat may hold. The driver reads every role fact out of each view,
 * whatever field carries it. Flogging results, Feed the Kraken's verdict and
 * the roster are public by the rules and stay outside the hidden fields.
 * The driver judges each view as JSON, because that is all a client gets.
 * GameServer imports cloudflare:workers, so its sends are not driven here.
 */
import { oracleProperty } from "@tanstack/oracles";
import * as fc from "fast-check";
import { isEligibleConversionTarget } from "../../app/utils/conversion-targets";
import type { GameContext, Player, Role } from "../machine/types";
import { gameStarted, viewFor } from "../visibility";
import { calibration, check, histories, id, voyage } from "./voyage";

const started = { type: "GAME_STARTED" };
const decision = "Decision by Tuomas Ukkola (GitHub tuk-solita), 2026-12-16: ";
const SEATS = 11;
const roles: Role[] = [
  "CULT_LEADER",
  "CULTIST",
  ...Array<Role>(5).fill("SAILOR"),
  ...Array<Role>(4).fill("PIRATE"),
];
// Math.random is pinned to this draw, so a ritual without a valid pick
// converts the eligible seat at this fraction of the list.
const DRAW = 0.25;
const OFFICERS = ["CAPTAIN", "NAVIGATOR", "LIEUTENANT"] as const;

type Step =
  | { kind: "convert"; target: number }
  | { kind: "search"; searcher: number; offset: number }
  | { kind: "cult"; officers: number[] };
// alias names seat 3 "undefined": a player ID is whatever string the client
// sends. leaver leaves the voyage after the steps, and their connection keeps
// the seat it joined with.
type History = {
  deal: number[];
  steps: Step[];
  alias: boolean;
  leaver: number | null;
};

const seat = fc.integer({ min: 0, max: SEATS - 1 });
const step: fc.Arbitrary<Step> = fc.oneof(
  fc.record({ kind: fc.constant("convert" as const), target: seat }),
  fc.record({
    kind: fc.constant("search" as const),
    searcher: seat,
    offset: fc.integer({ min: 0, max: SEATS - 2 }),
  }),
  fc.record({
    kind: fc.constant("cult" as const),
    officers: fc.uniqueArray(seat, { minLength: 3, maxLength: 3 }),
  }),
);
const arbitrary: fc.Arbitrary<History> = fc.record({
  deal: fc.shuffledSubarray(
    Array.from({ length: SEATS }, (_, i) => i),
    { minLength: SEATS, maxLength: SEATS },
  ),
  steps: fc.array(step, { maxLength: 6 }),
  alias: fc.boolean(),
  leaver: fc.option(seat, { nil: null }),
});

// Seat 0 leads, seat 1 is the original Cultist, 2-6 sail, 7-10 are Pirates.
const dealt = Array.from({ length: SEATS }, (_, i) => i);
const convert = (target: number): Step => ({ kind: "convert", target });
const search = (searcher: number, offset: number): Step => ({
  kind: "search",
  searcher,
  offset,
});
const cult = (...officers: number[]): Step => ({ kind: "cult", officers });
const plan = (steps: Step[], deal = dealt): History => ({
  deal,
  steps,
  alias: false,
  leaver: null,
});
const cases: Record<string, History> = {
  selecting: plan([], [...dealt].reverse()),
  converted: plan([convert(2)]),
  original: plan([convert(1)]),
  turncoat: plan([convert(8)]),
  fallback: plan([convert(0)]),
  searched: plan([search(2, 4)]),
  searchedTwice: plan([search(2, 4), search(3, 5)]),
  protected: plan([search(4, 8), convert(2)]),
  cult: plan([convert(5), cult(3, 5, 9), cult(1, 2, 4)]),
  limit: plan([convert(2), convert(3), convert(4), convert(5), search(5, 0)]),
  alias: { ...plan([convert(3)]), alias: true },
  left: { ...plan([convert(2), search(0, 1)]), leaver: 0 },
};

const naming = (alias: boolean) => (i: number) =>
  alias && i === 3 ? "undefined" : id(i);
const viewers: Array<number | undefined> = [
  ...Array.from({ length: SEATS }, (_, i) => i),
  undefined,
];

// The model: the truth after each step, and the facts each seat may hold.
function predict({ deal, steps, alias, leaver }: History) {
  const id = naming(alias);
  const at = (i: number | undefined) => (i === undefined ? "-" : id(i));
  let left: number | null = null;
  const role = deal.map((d) => roles[d]);
  const original = [...role];
  const leader = role.indexOf("CULT_LEADER");
  const converted: number[] = [];
  const unconvertible = new Set<number>();
  let conversions = 0;
  let searches = 0;
  let cultUsed = false;
  let ritual: { choice: number | null; turned: number | null } | null = null;
  // Every search's result, which its searcher keeps when another begins.
  const found: { searcher: number; fact: string }[] = [];
  let claims: number[] | null = null;
  const reached = new Set<string>();
  const views: unknown[] = [];

  const knows = (v: number | undefined, selecting: boolean) => {
    if (v === undefined || v === left) return [];
    const facts = new Set([`pick ${id(v)} ${original[v]}`]);
    if (!selecting) {
      facts.add(`role ${id(v)} ${role[v]}`);
      facts.add(`original ${id(v)} ${original[v]}`);
      if (role[v] === "PIRATE")
        original.forEach((r, p) => {
          if (r === "PIRATE") facts.add(`original ${id(p)} ${r}`);
        });
      if (v === leader) {
        for (const p of converted) {
          facts.add(`converted ${id(p)}`);
          facts.add(`role ${id(p)} ${role[p]}`);
        }
        if (ritual?.choice != null) facts.add(`choice ${id(ritual.choice)}`);
        if (ritual?.turned != null) facts.add(`turned ${id(ritual.turned)}`);
        for (const p of claims ?? []) facts.add(`role ${id(p)} ${role[p]}`);
      }
      if (converted.includes(v)) {
        facts.add(`converted ${id(v)}`);
        facts.add(`role ${id(leader)} CULT_LEADER`);
        if (ritual?.turned === v) facts.add(`turned ${id(v)}`);
      }
      for (const { searcher, fact } of found)
        if (searcher === v) facts.add(fact);
    }
    return [...facts].sort();
  };
  const picker: unknown[] = [];
  const point = (name: string, selecting = false) => {
    for (const v of viewers) views.push([name, at(v), knows(v, selecting)]);
    // A leader who left has no conversion to run.
    if (!selecting && left !== leader)
      picker.push([
        name,
        eligible()
          .filter((p) => p !== left)
          .map(id)
          .sort(),
      ]);
  };
  const eligible = () =>
    role
      .map((_, p) => p)
      .filter(
        (p) => p !== leader && !unconvertible.has(p) && !converted.includes(p),
      );

  point("selecting", true);
  point("dealt");
  // What each seat sees of the manual deal while it runs and once it ends.
  const pool = [...roles].sort();
  const selection: unknown[] = [];
  for (const [stage, confirmed, state] of [
    ["open", -1, "SELECTING"],
    ["picked", 0, "SELECTING"],
    ["half", 5, "SELECTING"],
    ["dealt", SEATS, "COMPLETED"],
  ] as const) {
    for (const v of viewers) {
      const selections: Record<string, unknown> = {};
      for (let p = 0; p < SEATS; p++) {
        if (p === v && confirmed >= 0)
          selections[id(p)] = { role: original[p], confirmed: p < confirmed };
        else if (p < confirmed) selections[id(p)] = { confirmed: true };
      }
      selection.push([stage, at(v), { state, pool, selections }]);
    }
  }
  for (const s of steps) {
    if (s.kind === "convert") {
      const open = eligible();
      if (unconvertible.has(s.target)) reached.add("protected");
      if (conversions < 3 && open.length === 0) {
        // The ritual runs and converts nobody, so it still counts.
        ritual = { choice: null, turned: null };
        point("ritual");
        conversions++;
        point("converted");
      } else if (conversions < 3) {
        const choice = open.includes(s.target) ? s.target : null;
        ritual = { choice, turned: null };
        point("ritual");
        const turned = choice ?? open[Math.floor(DRAW * open.length)];
        reached.add(
          choice === null
            ? "fallback"
            : original[turned] === "CULTIST"
              ? "original"
              : original[turned] === "PIRATE"
                ? "turncoat"
                : "converted",
        );
        role[turned] = "CULTIST";
        converted.push(turned);
        conversions++;
        ritual = { choice: turned, turned };
        point("converted");
      } else {
        reached.add("limit");
        point("refused");
      }
    } else if (s.kind === "search") {
      const target = (s.searcher + 1 + s.offset) % SEATS;
      if (searches < 2) {
        searches++;
        unconvertible.add(target);
        found.push({
          searcher: s.searcher,
          fact: `found ${id(target)} ${role[target]} ${original[target]}`,
        });
        if (found.length === 2) reached.add("searchedTwice");
        reached.add("searched");
      } else reached.add("limit");
      point("searched");
    } else if (!cultUsed) {
      claims = s.officers;
      point("cult");
      cultUsed = true;
      reached.add("cult");
      point("cultDone");
    } else {
      reached.add("limit");
      point("refused");
    }
  }
  if (leaver !== null) {
    left = leaver;
    reached.add("left");
    point("left");
  }
  if (alias) reached.add("alias");
  if (steps.length === 0) reached.add("selecting");
  return { views, selection, picker, reached };
}

// Every role fact a view carries, whichever field holds it.
function facts(view: unknown) {
  const out = new Set<string>();
  const c = ((view as { context?: unknown }).context ?? view) as Partial<
    GameContext & { roleSelectionStatus: { selections: object } }
  >;
  for (const [p, r] of Object.entries(c.assignments ?? {}))
    out.add(`role ${p} ${r}`);
  for (const [p, r] of Object.entries(c.originalRoles ?? {}))
    out.add(`original ${p} ${r}`);
  for (const [p, s] of Object.entries(c.roleSelectionStatus?.selections ?? {}))
    if ((s as { role?: Role }).role) out.add(`pick ${p} ${s.role}`);
  for (const p of c.convertedPlayerIds ?? []) out.add(`converted ${p}`);
  const round = c.conversionStatus?.round;
  if (round?.leaderChoice) out.add(`choice ${round.leaderChoice}`);
  if (round?.result?.convertedPlayerId)
    out.add(`turned ${round.result.convertedPlayerId}`);
  const search = c.captainCabinSearchStatus;
  if (search?.result)
    out.add(
      `found ${search.targetPlayerId} ${search.result.role} ${search.result.originalRole}`,
    );
  for (const r of c.results ?? [])
    if (r.kind === "search")
      out.add(`found ${r.targetPlayerId} ${r.role} ${r.originalRole}`);
  if (c.initialGameState) out.add("initial");
  return [...out].sort();
}

// The game state without the fields that can carry a hidden role.
function shared(view: unknown) {
  const { value, context } = JSON.parse(JSON.stringify(view)) as {
    value: unknown;
    context: Record<string, unknown> & Partial<GameContext>;
  };
  delete context.assignments;
  delete context.originalRoles;
  delete context.initialGameState;
  delete context.convertedPlayerIds;
  // The selection law judges what each seat sees of the deal.
  if (context.roleSelectionStatus) {
    delete (context.roleSelectionStatus as { availableRoles?: unknown })
      .availableRoles;
    delete (context.roleSelectionStatus as { selections?: unknown }).selections;
  }
  const round = context.conversionStatus?.round;
  if (round) {
    delete (round as { leaderChoice?: unknown }).leaderChoice;
    // The ritual oracle judges each seat's part of the quiz.
    delete (round as { playerQuestions?: unknown }).playerQuestions;
    delete (round as { playerAnswers?: unknown }).playerAnswers;
    if (round.result) {
      const result: Partial<typeof round.result> = round.result;
      delete result.convertedPlayerId;
      delete result.correctAnswers;
    }
  }
  delete context.captainCabinSearchStatus?.result;
  context.results = context.results?.filter((r) => r.kind !== "search");
  // The search-quiz and guns oracles judge each seat's part of a cover quiz.
  for (const quiz of [context.cabinSearchStatus, context.gunsStashStatus]) {
    const parts = quiz as Record<string, unknown> | undefined;
    delete parts?.playerQuestions;
    delete parts?.playerAnswers;
    delete parts?.result;
    delete parts?.results;
  }
  // Key order carries no meaning for a client.
  return JSON.stringify({ value, context }, (_, x) =>
    x && typeof x === "object" && !Array.isArray(x)
      ? Object.fromEntries(
          Object.entries(x).sort(([a], [b]) => (a < b ? -1 : 1)),
        )
      : x,
  );
}

// What a client receives: the message as it crosses the socket.
const wire = (message: unknown) => JSON.parse(JSON.stringify(message));

function play(
  { deal, steps, alias, leaver }: History,
  observe: (c: string, v: unknown) => void,
) {
  const id = naming(alias);
  const at = (i: number | undefined) => (i === undefined ? "-" : id(i));
  voyage(
    SEATS,
    true,
    observe,
    (actor, clock) => {
      type Event = Parameters<typeof actor.send>[0];
      const send = (event: Event) => actor.send(event);
      let gone: string | null = null;
      const point = (name: string) => {
        const snapshot = actor.getSnapshot();
        for (const v of viewers) {
          const view = viewFor(v === undefined ? undefined : id(v), snapshot);
          observe("view", [name, at(v), facts(wire(view))]);
          observe("shared", [name, at(v), shared(view) === shared(snapshot)]);
        }
        // What the Cult Leader's picker offers, judged from their view the
        // way ConversionView does.
        const head = id(deal.indexOf(0));
        if (name !== "selecting" && gone !== head) {
          const { context } = wire(viewFor(head, snapshot));
          observe("picker", [
            name,
            context.players
              .filter((p: Player) => isEligibleConversionTarget(context, p))
              .map((p: Player) => p.id)
              .sort(),
          ]);
        }
      };
      const deck = (stage: string) => {
        const snapshot = actor.getSnapshot();
        for (const v of viewers) {
          const status = wire(
            viewFor(v === undefined ? undefined : id(v), snapshot),
          ).context.roleSelectionStatus;
          observe("selection", [
            stage,
            at(v),
            status && {
              state: status.state,
              pool: status.availableRoles?.toSorted(),
              selections: status.selections,
            },
          ]);
        }
      };
      deck("open");
      for (const [i, d] of deal.entries())
        send({ type: "SELECT_ROLE", playerId: id(i), role: roles[d] });
      point("selecting");
      deck("picked");
      for (let i = 0; i < SEATS; i++) {
        if (i === 5) deck("half");
        send({ type: "CONFIRM_ROLE", playerId: id(i) });
      }
      observe("started", wire(gameStarted(actor.getSnapshot())));
      point("dealt");
      deck("dealt");
      const leader = id(deal.indexOf(0));
      for (const s of steps) {
        if (s.kind === "convert") {
          const before = actor.getSnapshot().context.conversionCount;
          send({ type: "START_CONVERSION", initiatorId: id(0) });
          for (let i = 1; i < SEATS; i++)
            send({ type: "RESPOND_CONVERSION", playerId: id(i), accept: true });
          if (
            actor.getSnapshot().context.conversionStatus?.state !== "ACTIVE"
          ) {
            point("refused");
            continue;
          }
          send({
            type: "SUBMIT_CONVERSION_ACTION",
            playerId: leader,
            action: "PICK_PLAYER",
            targetId: id(s.target),
          } as Event);
          point("ritual");
          clock.increment(31000);
          point(
            actor.getSnapshot().context.conversionCount > before
              ? "converted"
              : "refused",
          );
        } else if (s.kind === "search") {
          const target = id((s.searcher + 1 + s.offset) % SEATS);
          send({
            type: "CABIN_SEARCH_REQUEST",
            playerId: id(s.searcher),
            targetPlayerId: target,
          } as Event);
          send({
            type: "CABIN_SEARCH_RESPONSE",
            playerId: target,
            searcherId: id(s.searcher),
            confirmed: true,
          } as Event);
          point("searched");
        } else {
          send({
            type: "START_CULT_CABIN_SEARCH",
            initiatorId: id(0),
          } as Event);
          if (
            actor.getSnapshot().context.cabinSearchStatus?.state !== "SETUP"
          ) {
            point("refused");
            continue;
          }
          for (let i = 0; i < SEATS; i++) {
            const officer = s.officers.indexOf(i);
            send({
              type: "CLAIM_CULT_CABIN_SEARCH_ROLE",
              playerId: id(i),
              role: officer < 0 ? "CREW" : OFFICERS[officer],
            } as Event);
          }
          point("cult");
          clock.increment(31000);
          point("cultDone");
        }
      }
      if (leaver !== null) {
        gone = id(leaver);
        send({ type: "LEAVE_LOBBY", playerId: id(leaver) } as Event);
        point("left");
      }
    },
    DRAW,
    false,
    id,
  );
  // An automatic deal assigns every role at START_GAME.
  voyage(SEATS, false, observe, (actor) =>
    observe("started", wire(gameStarted(actor.getSnapshot()))),
  );
}

for (const [checkpoint, statement, authority, wrong, constructed] of [
  [
    "view",
    "For every seat and every moment, the view names a role only when the rules let that player know it, and an unseated connection learns no role.",
    `${decision}per-seat visibility of roles, as proposed.`,
    ["dealt", "-", []],
    "converted",
  ],
  [
    "shared",
    "For every seat, the view equals the game state outside the fields that carry hidden roles and the Cult's quizzes, which each seat receives only for itself.",
    `${decision}flogging results, Feed the Kraken's verdict and the roster stay public. Decision by Tuomas Ukkola (GitHub tuk-solita), 2026-12-20: each phone receives only its own part of the Cult Cabin Search's quiz; 2026-12-22: and of the ritual's quiz.`,
    ["dealt", "-", false],
    "cult",
  ],
  [
    "selection",
    "For every seat during and after a manual deal, the view shows the whole composition of roles, the seat's own pick and which other players have confirmed, never another player's unconfirmed pick or which roles remain.",
    `${decision}hide picks during manual role selection.`,
    ["picked", "p0", { state: "SELECTING", pool: [], selections: {} }],
    "selecting",
  ],
  [
    "picker",
    "For every moment after the deal, the players the Cult Leader's own view marks as convertible are exactly the ones the server would accept.",
    "app/components/views/ConversionView.tsx:208 and app/utils/conversion-targets.ts. " +
      `${decision.replace("2026-12-16", "2026-12-17")}the leader's picker must agree with the server.`,
    ["dealt", []],
    "converted",
  ],
  [
    "started",
    "For every game start, GAME_STARTED carries its type and no role.",
    `${decision}GAME_STARTED loses its assignments.`,
    { type: "GAME_STARTED", assignments: { p0: "CULT_LEADER" } },
    "selecting",
  ],
] as const) {
  const law = `visibility-${checkpoint}`;
  oracleProperty<History, ReturnType<typeof predict>>({
    id: law,
    owns: [
      "party/visibility.ts",
      "party/machine/gameMachine.ts#openRoleSelection",
    ],
    law: {
      statement,
      authority,
      limits:
        "Eleven seats on a manual deal, up to six conversions, searches or Cult Cabin Searches, then at most one player leaving; the automatic deal only for GAME_STARTED. Views are judged as JSON, as a client receives them. Socket sends in GameServer are not driven.",
    },
    histories: histories(arbitrary, cases),
    reached: (_, __, { reached }) => reached,
    model: predict,
    driver: play,
    check: (_, trace, { views, selection, picker }) =>
      check(
        law,
        trace,
        checkpoint,
        checkpoint === "view"
          ? views
          : checkpoint === "selection"
            ? selection
            : checkpoint === "picker"
              ? picker
              : checkpoint === "shared"
                ? views.map((v) => [...(v as unknown[]).slice(0, 2), true])
                : [started, started],
      ),
    calibrations: calibration(law, constructed, checkpoint, wrong),
  });
}
