/**
 * This oracle owns how the lobby shows its player: under the name they saved,
 * with the editor open only once they tap Edit.
 *
 * ```ts
 * save("Player One"); // → the lobby shows Player One, and an Edit button
 * reload() // → the same
 * tap("Edit Identity") // → the editor, with Player One in it
 * ```
 *
 * Which names look like no name? The lobby once gave out "Player 3" and "New
 * Sailor" itself, and took any name like those for one that nobody had chosen.
 * Its owner had to save it again after every reload, and could not host as New
 * Sailor at all: the table said Host.
 *
 * For every player with a saved name, the lobby shows that name, and the
 * editor opens only when they tap Edit. Decision by Tuomas Ukkola (GitHub
 * toumas), 2026-12-27.
 *
 * The model is the name last saved, and whether the player has tapped Edit
 * since. The driver saves names on the profile page and in the lobby, in both
 * languages, reloads, sails and returns, lets others join, and reads the
 * player's card and the table after every step.
 *
 * Limits: the name is on the phone, as every way into a lobby asks for one.
 * The phone stays connected. A voyage closes an open editor.
 */
import { oracleProperty } from "@tanstack/oracles";
import * as fc from "fast-check";
import { calibration, check } from "./parts";
import * as phone from "./phone";

const { ME, OTHERS, press, tell } = phone;
const LAW = "saved-names";

// --- Histories --------------------------------------------------------------

const NAMES = [
  "Nora",
  "Player",
  "Player One",
  "ThePlayer",
  "New Sailor",
  "Uusi merenkulkija",
  "Host",
  "Ångström | $t(x)",
] as const;
type Step = "edit" | "reload" | "voyage" | "join" | { save: string };
interface History {
  lng: "en" | "fi";
  by: "create" | "join";
  name: string;
  steps: Step[];
}
const name = fc.constantFrom(...NAMES);
const arbitrary: fc.Arbitrary<History> = fc.record({
  lng: fc.constantFrom("en", "fi"),
  by: fc.constantFrom("create", "join"),
  name,
  steps: fc.array(
    fc.oneof(
      { weight: 3, arbitrary: fc.constantFrom("edit", "reload") },
      { weight: 1, arbitrary: fc.constantFrom("voyage", "join") },
      { weight: 2, arbitrary: fc.record({ save: name }) },
    ),
    { maxLength: 5 },
  ) as fc.Arbitrary<Step[]>,
});
const plain: History = { lng: "en", by: "join", name: "Nora", steps: [] };
const cases: Record<string, History> = {
  saved: plain,
  "looks unsaved": { ...plain, name: "Player One" },
  "looks unsaved, hosts": { ...plain, by: "create", name: "New Sailor" },
  "looks unsaved, hosts in Finnish": {
    ...plain,
    lng: "fi",
    by: "create",
    name: "Uusi merenkulkija",
  },
  "looks unsaved, reloaded": {
    ...plain,
    name: "ThePlayer",
    steps: ["reload"],
  },
  edits: { ...plain, steps: ["edit"] },
  "others join meanwhile": { ...plain, steps: ["edit", "join"] },
  "saves another": { ...plain, steps: ["edit", { save: "Player" }] },
  "reloads while editing": { ...plain, steps: ["edit", "reload"] },
  "sails while editing": { ...plain, steps: ["edit", "voyage"] },
};

// --- Model ------------------------------------------------------------------

interface Look {
  /** The name on the player's card, or in the open editor. */
  card: string | null;
  editor: string | null;
  table: string;
}
function walk({ lng, by, name: first, steps }: History) {
  let name = first;
  let isOpen = false;
  const looks: Look[] = [];
  const reached = new Set<string>(["saved"]);
  const isOdd = () => /Player|New Sailor/.test(name);
  if (isOdd()) reached.add("looks unsaved");
  if (by === "create") {
    if (name === "New Sailor" && lng === "en")
      reached.add("looks unsaved, hosts");
    if (name === "Uusi merenkulkija" && lng === "fi")
      reached.add("looks unsaved, hosts in Finnish");
  }
  const look = () =>
    looks.push({
      card: isOpen ? null : name,
      editor: isOpen ? name : null,
      table: name,
    });
  look();
  for (const step of steps) {
    if (step === "edit") {
      isOpen = true;
      reached.add("edits");
    } else if (step === "join") {
      if (isOpen) reached.add("others join meanwhile");
    } else if (step === "reload" || step === "voyage") {
      if (isOpen)
        reached.add(
          step === "reload" ? "reloads while editing" : "sails while editing",
        );
      if (isOdd() && step === "reload") reached.add("looks unsaved, reloaded");
      isOpen = false;
    } else if (isOpen) {
      name = step.save;
      isOpen = false;
      reached.add("saves another");
    }
    look();
  }
  return { looks, reached: [...reached] };
}

// --- Driver -----------------------------------------------------------------

const WORDS = {
  en: { save: "Save Profile", edit: "Edit Identity" },
  fi: { save: "Tallenna profiili", edit: "Muokkaa profiilia" },
};
const FIELD = "#display-name";

function driver(h: History, observe: (c: string, v: unknown) => void) {
  return phone.withPhone(["AAAAAA"], observe, async () => {
    const words = WORDS[h.lng];
    const save = async (name: string) => {
      await phone.type(FIELD, name);
      await press(words.save);
      await phone.pass(200);
    };
    await phone.load(
      `/${h.lng}/identify?next=${h.by === "create" ? h.by : "join&code=AAAAAA"}`,
    );
    await save(h.name);
    const code = phone.mine().lobby?.code as string;
    if (h.by === "create")
      for (const id of OTHERS)
        await tell(code, id, phone.enter("JOIN_LOBBY", id, `Mate ${id}`));
    const host = h.by === "create" ? ME : "p0";
    const isOpen = () => phone.shown(FIELD).length > 0;
    let mates = 0;
    const look = () => {
      const [field] = phone.shown(FIELD) as HTMLInputElement[];
      const [card] = phone.shown("p.text-xl");
      observe("look", {
        card: card?.textContent ?? null,
        editor: field?.value ?? null,
        table: phone.at(code).context.players.find((p) => p.id === ME)?.name,
      });
    };
    look();
    for (const step of h.steps) {
      if (step === "edit") {
        if (!isOpen()) await press(words.edit);
      } else if (step === "join") {
        const id = `q${++mates}`;
        await tell(code, id, phone.enter("JOIN_LOBBY", id, `Mate ${id}`));
      } else if (step === "reload") await phone.load(`/${h.lng}/lobby`);
      else if (step === "voyage") {
        // The host's own connection says so, whoever it is.
        const say = (type: string) =>
          host === ME
            ? phone.use((game) =>
                type === "START_GAME"
                  ? game.startGame()
                  : void game.handleBackToLobby(),
              )
            : tell(code, host, { type });
        await say("START_GAME");
        await say("BACK_TO_LOBBY");
      } else if (isOpen()) await save(step.save);
      await phone.pass(100);
      look();
    }
  });
}

// --- Law --------------------------------------------------------------------

oracleProperty<History, Look[]>({
  id: LAW,
  owns: ["app/components/MyProfile.tsx"],
  law: {
    statement:
      "For every player with a saved name, the lobby shows that name, and the editor opens only when they tap Edit.",
    authority:
      "Decision by Tuomas Ukkola (GitHub toumas), 2026-12-27: a player with a saved name sees that name in the lobby, and the editor opens only when they tap Edit.",
    limits:
      "The name is on the phone, and the phone stays connected. A voyage closes an open editor.",
  },
  histories: {
    arbitrary,
    runs: 30,
    fixedSeeds: [1212],
    bases: 1,
    states: Object.keys(cases),
    constructed: Object.entries(cases).map(([name, value]) => ({
      name,
      enters: [name],
      build: () => value,
    })),
  },
  model: (h) => walk(h).looks,
  reached: (h) => walk(h).reached,
  driver,
  check: (_, trace, looks) => check(LAW, trace, "look", looks),
  calibrations: calibration(LAW, "looks unsaved", "look", {
    card: null,
    editor: "Player One",
    table: "Player One",
  }),
});
