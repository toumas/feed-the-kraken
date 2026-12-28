/**
 * This oracle owns what becomes of a name and photo that a player saves in the
 * lobby when the message is lost: the table gets them once the phone is back.
 *
 * ```ts
 * save("Nora"); lose(); comeBack() // → the table shows Nora
 * save("Nora"); lose(); reload(); comeBack() // → the same
 * save("Nora"); lose(); saveInAnotherTab("Zoe"); comeBack() // → Zoe
 * save("Nora"); lose(); voyageStarts(); comeBack() // → the old name
 * ```
 *
 * How can a message be lost on a phone that is connected? The phone learns
 * late that its connection has died. Until then it takes the save for sent: it
 * closed the editor, remembered Nora, and the others went on seeing Mia.
 *
 * For every name and photo saved in the lobby, the table shows them once the
 * phone is connected again, even if the first message was lost. If a voyage has
 * started meanwhile, the table keeps the old ones. Decision by Tuomas Ukkola
 * (GitHub toumas), 2026-12-28. A Save while the phone knows it is offline does
 * nothing: decision by Tuomas Ukkola (GitHub toumas), 2026-12-25. Nor does a
 * lost save bring back a player whom the host removed, by the same.
 *
 * The model keeps the last profile that a save took. The table has it once a
 * message arrives, or the phone is back with no voyage on. The driver saves in
 * one or two tabs of the real lobby page, cuts the network before the message
 * leaves, on its way, or on the answer's way back, loads the page again, lets
 * others join, and reads the real server's table and each tab's own card, also
 * when the player has just left in the other tab.
 *
 * Limits: a save counts as made once the phone took it for sent. A lost save is
 * the latest: the player has not gone to another lobby since.
 */
import { oracleProperty } from "@tanstack/oracles";
import * as fc from "fast-check";
import { giveCamera, openCamera } from "./camera";
import { calibration, check } from "./parts";
import * as phone from "./phone";

const { ME, tell } = phone;
const LAW = "kept-profile";
const CODE = "AAAAAA";

// --- Histories --------------------------------------------------------------

/** A message takes five milliseconds, and so does its answer. */
const CUTS = [0, 2, 8, 14] as const;
interface Save {
  /** Which tab it is made in, if there are two. */
  tab: 0 | 1;
  name: string;
  photo: string;
  /** The network goes so many milliseconds later, or stays. */
  cut: (typeof CUTS)[number] | null;
  /** What follows. After "nothing" a phone without a network stays so. */
  next: "nothing" | "back" | "reload" | "join";
}
interface History {
  tabs: 1 | 2;
  saves: Save[];
  /** What the host does before the phone is back for good. */
  host: "waits" | "sails" | "removes me";
  /** Then the player leaves, and saves in another tab before that hears it. */
  leaves: boolean;
}
const arbitrary: fc.Arbitrary<History> = fc.record({
  tabs: fc.constantFrom(1, 2),
  saves: fc.array(
    fc.record({
      tab: fc.constantFrom(0, 1),
      name: fc.constantFrom("Nora", "Zoe", phone.MY_NAME),
      photo: fc.constantFrom("data:image/photo", "data:image/new"),
      cut: fc.constantFrom(null, ...CUTS),
      next: fc.constantFrom("nothing", "back", "reload", "join"),
    }),
    { minLength: 1, maxLength: 4 },
  ),
  host: fc.oneof(
    { weight: 2, arbitrary: fc.constant("waits") },
    { weight: 1, arbitrary: fc.constantFrom("sails", "removes me") },
  ),
  leaves: fc.boolean(),
}) as fc.Arbitrary<History>;
const nora: Save = {
  tab: 0,
  name: "Nora",
  photo: "data:image/new",
  cut: 0,
  next: "nothing",
};
const zoe: Save = { ...nora, name: "Zoe", photo: "data:image/photo" };
const one = (...saves: Save[]): History => ({
  tabs: 1,
  saves,
  host: "waits",
  leaves: false,
});
const cases: Record<string, History> = {
  arrived: one({ ...nora, cut: null }),
  lost: one(nora),
  "answer lost": one({ ...nora, cut: 8 }),
  "lost, reloaded": one({ ...nora, next: "reload" }),
  "lost, others join": one({ ...nora, next: "join" }),
  "lost twice": one({ ...nora, next: "back" }, zoe),
  "saved offline": one(nora, zoe),
  "lost, then saved in another tab": {
    ...one({ ...nora, next: "back" }, { ...zoe, tab: 1, cut: null }, nora),
    tabs: 2,
  },
  "lost in another tab": {
    ...one({ ...nora, cut: null }, { ...zoe, tab: 1 }),
    tabs: 2,
  },
  "saved after leaving in another tab": {
    ...one({ ...nora, cut: null }),
    tabs: 2,
    leaves: true,
  },
  "lost, then a voyage": { ...one(nora), host: "sails" },
  "lost, then removed": { ...one(nora), host: "removes me" },
};

// --- Model ------------------------------------------------------------------

type Profile = { name: string; photo: string } | null;
interface Look {
  table: Profile;
  /** The player's card in each tab, on the lobby page. */
  cards: Profile[];
}
function walk({ tabs, saves, host, leaves }: History) {
  const reached = new Set<string>();
  let table: Profile = { name: phone.MY_NAME, photo: "data:image/photo" };
  // What the phone took for saved.
  let last: Profile = table;
  let isOnline = true;
  let lostIn: number | null = null;
  let lost = 0;
  const looks: Look[] = [];
  const look = () => looks.push({ table, cards: Array(tabs).fill(table) });
  const back = () => {
    isOnline = true;
    table = last;
  };
  for (const { tab, name, photo, cut, next } of saves) {
    const here = tabs === 2 ? tab : 0;
    const isNew = last?.name !== name || last.photo !== photo;
    if (!isOnline) reached.add("saved offline");
    else {
      last = { name, photo };
      if (cut === null || cut > 5) table = last;
      if (cut === null) reached.add("arrived");
      else if (cut > 5) reached.add("answer lost");
      else if (isNew) {
        reached.add("lost");
        if (++lost > 1) reached.add("lost twice");
        if (next === "reload") reached.add("lost, reloaded");
        if (next === "join") reached.add("lost, others join");
        if (tabs === 2 && here === 1) reached.add("lost in another tab");
      }
      if (lostIn !== null && lostIn !== here && isNew)
        reached.add("lost, then saved in another tab");
      if (cut !== null && cut < 5) lostIn = here;
      isOnline = cut === null;
    }
    if (next === "back" || next === "reload") {
      back();
      look();
    }
  }
  const isOwed = table?.name !== last?.name || table?.photo !== last?.photo;
  if (host === "waits") {
    back();
    look();
    if (leaves && tabs === 2) {
      reached.add("saved after leaving in another tab");
      looks.push({ table: null, cards: [] });
    }
  } else if (host === "sails") {
    if (isOwed) reached.add("lost, then a voyage");
    // On the voyage, and in the lobby after it.
    looks.push({ table, cards: [] });
    look();
  } else {
    if (isOwed) reached.add("lost, then removed");
    looks.push({ table: null, cards: [] });
  }
  return { looks, reached: [...reached] };
}

// --- Driver -----------------------------------------------------------------

const FIELD = "#display-name";
function driver(
  { tabs: count, saves, host, leaves }: History,
  observe: (c: string, v: unknown) => void,
) {
  return phone.withPhone([CODE], observe, async () => {
    const tabs = [phone.open()];
    await phone.scan(CODE);
    if (count === 2) {
      tabs.push(phone.open());
      await phone.load("/en/lobby");
    }
    let isOnline = true;
    let mates = 0;
    const back = async () => {
      await phone.back();
      isOnline = true;
    };
    const table = () => {
      const seat = phone.at(CODE).context.players.find((p) => p.id === ME);
      return seat ? { name: seat.name, photo: seat.photoUrl } : null;
    };
    const look = (withCards = true) => {
      const cards = [];
      for (const tab of withCards ? tabs : []) {
        phone.look(tab);
        const [name] = phone.shown("p.text-xl");
        const photo = name?.closest(".rounded-xl")?.querySelector("img");
        cards.push({
          name: name?.textContent ?? null,
          photo: photo?.getAttribute("src") ?? null,
        });
      }
      observe("look", { table: table(), cards });
    };
    for (const { tab, name, photo, cut, next } of saves) {
      phone.look(tabs[tab] ?? tabs[0]);
      await phone.press("Edit Identity");
      giveCamera(() => "works", photo);
      await openCamera(true);
      await phone.type(FIELD, name);
      await phone.press("Save Profile", undefined, 0);
      if (!isOnline) {
        // The editor is still there, as nothing was saved.
        await phone.press("Cancel");
      } else if (cut === null) await phone.pass(50);
      else {
        await phone.pass(cut);
        await phone.cut();
        isOnline = false;
      }
      if (next === "join") {
        const id = `q${++mates}`;
        await tell(CODE, id, phone.enter("JOIN_LOBBY", id, `Mate ${id}`));
      }
      if (next === "reload") await phone.load("/en/lobby");
      if (next === "back" || next === "reload") {
        await back();
        look();
      }
    }
    if (host === "waits") {
      await back();
      look();
      if (!leaves || count === 1) return;
      phone.look(tabs[0]);
      await phone.press("Edit Identity");
      await phone.type(FIELD, "Zoe");
      phone.look(tabs[1]);
      await phone.press("Abandon Ship", undefined, 0);
      phone.look(tabs[0]);
      await phone.press("Save Profile", undefined, 0);
      await phone.pass(500);
      look(false);
      return;
    }
    if (isOnline) await phone.drop();
    if (host === "sails") {
      await tell(CODE, "p0", { type: "START_GAME" });
      await back();
      look(false);
      await tell(CODE, "p0", { type: "BACK_TO_LOBBY" });
      await phone.drop();
      await back();
      look();
    } else {
      await tell(CODE, "p0", { type: "KICK_PLAYER", targetPlayerId: ME });
      await back();
      look(false);
    }
  });
}

// --- Law --------------------------------------------------------------------

oracleProperty<History, Look[]>({
  id: LAW,
  owns: ["app/context/seat.ts"],
  law: {
    statement:
      "For every name and photo saved in the lobby, the table shows them once the phone is connected again, even if the first message was lost.",
    authority:
      "Decision by Tuomas Ukkola (GitHub toumas), 2026-12-28: for every name and photo saved in the lobby, the table shows them once the phone is connected again, even if the first message was lost; if a voyage has started meanwhile, the table keeps the old ones.",
    limits:
      "A save made while the phone knows it is offline does nothing. The player has not gone to another lobby since.",
  },
  histories: {
    arbitrary,
    runs: 25,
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
  calibrations: calibration(LAW, "lost", "look", {
    table: { name: phone.MY_NAME, photo: "data:image/photo" },
    cards: [{ name: phone.MY_NAME, photo: "data:image/photo" }],
  }),
});
