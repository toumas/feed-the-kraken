/**
 * The gap check, one oracle at a time.
 *
 * oracle-gaps gives each change to the code ten seconds over all the oracles
 * that reach it. Some thirty reach the game machine, so in one run most of its
 * changes run out of time before the oracle that would reject them has its
 * turn. A change is caught as soon as one oracle rejects it, so here each
 * oracle has a run of its own, over the changes that nobody has caught yet:
 * first those in the files it owns, then those in any file. The small oracles
 * go first, which leaves the slow ones less to judge. What runs out of time
 * even so is tried again, one law at a time.
 *
 *   npm run test:oracles                 every oracle, then every gap
 *   npm run test:oracles -- --no-mutants every oracle, no gaps
 *
 * The last line is `oracle-gaps: done …`. The exit code is 1 when an oracle
 * fails or a gap is left.
 */
import { spawn } from "node:child_process";
import { once } from "node:events";
import {
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { availableParallelism, tmpdir } from "node:os";
import path from "node:path";

const SOURCES = [
  "middleware.ts",
  "app/api/feedback/route.ts",
  "app/components/ActionButtons.tsx",
  "app/components/CharacterCards.tsx",
  "app/components/ConnectingView.tsx",
  "app/components/Converted.tsx",
  "app/components/FoundCard.tsx",
  "app/hooks/useWaiting.ts",
  "app/components/GameView.tsx",
  "app/components/GunsGiven.tsx",
  "app/components/LanguageSelector.tsx",
  "app/components/MyProfile.tsx",
  "app/components/Notices.tsx",
  "app/components/PhotoCamera.tsx",
  "app/components/PlayerSelectionList.tsx",
  "app/components/RoleReveal.tsx",
  "app/components/RoleTeam.tsx",
  "app/components/WaitingOverlay.tsx",
  "app/components/views/DenialView.tsx",
  "app/context/leaving.ts",
  "app/context/seat.ts",
  "app/hooks/useCamera.ts",
  "app/hooks/useCopy.ts",
  "app/hooks/useCountdown.ts",
  "app/hooks/useDraft.ts",
  "app/hooks/useLobbyPage.ts",
  "app/hooks/useRefusal.ts",
  "app/hooks/useSending.ts",
  "app/hooks/useStart.ts",
  "app/hooks/useTableClock.ts",
  "app/hooks/useUnread.ts",
  "app/i18n/client.ts",
  "app/utils/crew.ts",
  "app/utils/message-text.ts",
  "app/utils/role-utils.ts",
  "app/utils/ship-code.ts",
  "app/utils/shuffle.ts",
  "app/utils/voyage-actions.ts",
  "party/machine/gameMachine.ts",
  "party/machine/cabin-claims.ts",
  "party/machine/prompts.ts",
  "party/visibility.ts",
  "party/identity.ts",
  "party/snapshot.ts",
  "party/index.ts",
  "party/machine/constants.ts",
];
const ORACLES = "party/oracles";
/** Reaches almost nothing, so its run lists every change soonest. */
const LISTER = "quiz-order";
const LANES = 5;
const CONTEXTS = Math.max(1, Math.floor((availableParallelism() - 2) / LANES));

const out = mkdtempSync(path.join(tmpdir(), "oracle-gaps-"));
const started = Date.now();
const say = (line) =>
  console.log(
    `oracle-gaps: ${line} (${Math.round((Date.now() - started) / 1000)} s)`,
  );

// --- One run of the tool ----------------------------------------------------

const children = new Set();
/** The tool starts a process of its own, so each run is stopped as a group. */
const stop = (signal = "SIGTERM") => {
  for (const child of children)
    try {
      process.kill(-child.pid, signal);
    } catch {
      // It has ended already.
    }
};
for (const signal of ["SIGINT", "SIGTERM"])
  process.on(signal, () => {
    stop(signal);
    process.exit(signal === "SIGINT" ? 130 : 143);
  });

async function run(command, args, env, log) {
  const child = spawn(path.join("node_modules/.bin", command), args, {
    env: { ...process.env, ...env },
    detached: true,
  });
  children.add(child);
  let output = "";
  for (const stream of [child.stdout, child.stderr])
    stream.on("data", (data) => {
      output += data;
    });
  const [code] = await once(child, "close");
  children.delete(child);
  writeFileSync(log, output);
  return { code, output };
}

let runs = 0;
/** Judges changes with one oracle, or one of its laws. */
async function judge(oracle, only, law) {
  const dir = path.join(out, `${++runs}-${oracle}${law ? `-${law}` : ""}`);
  const { code } = await run(
    "oracle-gaps",
    [
      ...["--package", ".", "--source", SOURCES.join(), "--seed", "1212"],
      ...["--config", "vitest.oracles.config.ts", "--no-store"],
      ...["--contexts", String(CONTEXTS), "--out", dir],
      ...(only ? ["--only", only.join()] : []),
    ],
    {
      GAPS_ORACLE: testFile(oracle),
      ...(law && { GAPS_LAW: law }),
    },
    `${dir}.log`,
  );
  const results = path.join(dir, "results.jsonl");
  if (code !== 0 || !existsSync(results))
    throw new Error(`${oracle} could not be judged: see ${dir}.log`);
  return readFileSync(results, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line))
    .filter((row) => row.outcome)
    .map((row) =>
      // Cut off before any test reached the change: late, not unlisted.
      row.outcome === "uncovered" && row.detail === "out of time"
        ? { ...row, outcome: "timeout" }
        : row,
    );
}

// --- What is known of each change -------------------------------------------

/** By change: where it is, whether it is caught, and what each oracle said. */
const changes = new Map();
function record(oracle, rows) {
  for (const row of rows) {
    const change = changes.get(row.id) ?? { row, caught: false, by: new Map() };
    changes.set(row.id, change);
    if (row.outcome === "killed") change.caught = true;
    else if (row.outcome !== "uncovered") change.by.set(oracle, row.outcome);
  }
}
const open = () => [...changes.values()].filter((c) => !c.caught);
const late = (oracle) => open().filter((c) => c.by.get(oracle) === "timeout");

/** Runs jobs side by side, each with what is still open when it starts. */
async function inLanes(jobs) {
  const queue = [...jobs];
  await Promise.all(
    Array.from({ length: LANES }, async () => {
      for (let job = queue.shift(); job; job = queue.shift()) await job();
    }),
  );
}

// --- The check --------------------------------------------------------------

const testFile = (oracle) => `${ORACLES}/${oracle}.oracle.test.ts`;
const ids = (list) => list.map((c) => c.row.id);

/** The oracles, those with the fewest tests first, or null when one fails. */
async function runOracles() {
  const { code, output } = await run(
    "oracle-gaps",
    [
      ...["--package", ".", "--source", SOURCES.join(), "--seed", "1212"],
      ...["--no-mutants", "--no-store", "--out", path.join(out, "baseline")],
    ],
    {},
    path.join(out, "baseline.log"),
  );
  if (code !== 0 || !output.includes("oracle files pass")) {
    const lines = output.split("\n");
    const failures = lines.filter((l) => /baseline fail|^ +\w+:/.test(l));
    console.log([...new Set(failures.length ? failures : lines)].join("\n"));
    return null;
  }
  const passed = output.matchAll(
    /baseline pass \S*\/(\S+)\.oracle\.test\.ts: (\d+) tests/g,
  );
  const tests = new Map([...passed].map(([, name, n]) => [name, Number(n)]));
  const oracles = [...tests.keys()].sort((a, b) => tests.get(a) - tests.get(b));
  const missing = readdirSync(ORACLES)
    .filter((file) => file.endsWith(".oracle.test.ts"))
    .filter(
      (file) => !oracles.includes(path.basename(file, ".oracle.test.ts")),
    );
  if (missing.length)
    throw new Error(`${missing.join()} own no file in SOURCES`);
  return oracles;
}

const lawsOf = async (oracle) => {
  const { output } = await run(
    "vitest",
    ["list", "--config", "vitest.oracles.config.ts", "--json"],
    { GAPS_ORACLE: testFile(oracle) },
    path.join(out, `${oracle}.list`),
  );
  const tests = JSON.parse(output.slice(output.indexOf("[")));
  return [...new Set(tests.map(({ name }) => name.split(" > ")[0]))];
};

async function main() {
  const listing = process.argv.includes("--no-mutants")
    ? null
    : judge(LISTER).catch((error) => error);
  const oracles = await runOracles();
  if (!oracles) {
    stop();
    say(`done failed, log ${out}/baseline.log`);
    return 1;
  }
  say("baseline all oracle files pass");
  if (!listing) {
    say("done completed, no gaps judged");
    return 0;
  }
  const listed = await listing;
  if (listed instanceof Error) throw listed;
  record(LISTER, listed);

  /** By oracle: the changes it has judged. */
  const judged = new Map([[LISTER, new Set(ids(open()))]]);
  const pass = (wants) =>
    inLanes(
      oracles.map((oracle) => async () => {
        const done = judged.get(oracle) ?? new Set();
        judged.set(oracle, done);
        const left = ids(
          open().filter((c) => !done.has(c.row.id) && wants(oracle, c)),
        );
        if (!left.length) return;
        for (const id of left) done.add(id);
        record(oracle, await judge(oracle, left));
        say(`progress ${oracle}: ${open().length} of ${changes.size} open`);
      }),
    );
  const text = new Map(
    oracles.map((oracle) => [oracle, readFileSync(testFile(oracle), "utf8")]),
  );
  await pass((oracle, { row }) => text.get(oracle).includes(row.source));
  await pass(() => true);

  // By law, a change that ran out of time is late until every law has spoken.
  const retries = [];
  for (const oracle of oracles.filter((oracle) => late(oracle).length)) {
    const said = new Map(ids(late(oracle)).map((id) => [id, new Set()]));
    for (const law of await lawsOf(oracle)) retries.push({ oracle, law, said });
  }
  await inLanes(
    retries.map(({ oracle, law, said }) => async () => {
      const left = ids(late(oracle));
      if (!left.length) return;
      for (const row of await judge(oracle, left, law))
        if (row.outcome === "killed") record(oracle, [row]);
        else said.get(row.id).add(row.outcome);
      say(`progress ${oracle}, ${law}: ${late(oracle).length} late`);
    }),
  );
  for (const { oracle, said } of retries)
    for (const [id, outcomes] of said)
      if (!outcomes.has("timeout")) {
        const [outcome = "timeout"] = [...outcomes].filter(
          (o) => o !== "uncovered",
        );
        changes.get(id).by.set(oracle, outcome);
      }

  const gaps = open().filter((c) => c.by.size);
  for (const { row, by } of gaps)
    console.log(
      `oracle-gaps: gap ${row.id} ${row.source}:${row.line} ${row.function}: ` +
        `${JSON.stringify(row.original)} → ${JSON.stringify(row.replacement)}; ` +
        [...by].map(([oracle, said]) => `${oracle} ${said}`).join(", "),
    );
  // The tool judges only what an `owns` list names.
  const unlisted = new Map();
  for (const { row } of open().filter((c) => !c.by.size)) {
    const where = `${row.source}#${row.function}`;
    unlisted.set(where, (unlisted.get(where) ?? 0) + 1);
  }
  for (const [where, n] of unlisted)
    console.log(`oracle-gaps: unlisted ${where}: ${n}`);
  const file = path.join(out, "gaps.json");
  writeFileSync(
    file,
    JSON.stringify(
      gaps.map(({ row, by }) => ({ ...row, by: Object.fromEntries(by) })),
      null,
      2,
    ),
  );
  const caught = changes.size - open().length;
  say(
    `summary ${changes.size} changes, ${caught} caught, ${gaps.length} gaps, ` +
      `${open().length - gaps.length} that no oracle lists`,
  );
  say(`done completed, ${gaps.length} gaps, report ${file}`);
  return gaps.length ? 1 : 0;
}

main().then(
  (code) => process.exit(code),
  (error) => {
    stop();
    say(`done error: ${error.message}`);
    process.exit(3);
  },
);
