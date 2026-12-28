/**
 * This oracle owns how a player gets out of the profile editor in the lobby
 * without saving: Cancel closes it, and nothing has changed.
 *
 * ```ts
 * edit(); type("Nora"); tap("Cancel") // → the lobby shows Mia, with her photo
 * edit(); tap("Remove Photo"); tap("Cancel") // → the same
 * edit() // → Mia and her photo again, and not what was typed before
 * ```
 *
 * Who needs a Cancel, when Save does no harm? A player who has removed their
 * photo. Saving takes a photo, so without a camera at hand they could neither
 * save nor go back.
 *
 * For every profile edit in the lobby, Cancel closes the editor and keeps the
 * saved name and photo. Decision by Tuomas Ukkola (GitHub toumas), 2026-12-28.
 *
 * The model is the profile last saved, and a draft that starts from it at every
 * Edit and ends with it. The driver opens the editor on the real lobby page,
 * types, removes the photo, takes another, tries to save, may lose the network,
 * and cancels or saves. After every edit it reads the player's card, what the
 * real server has, what the phone remembers, and what the editor starts with
 * when it is opened again.
 *
 * Limits: the lobby alone; the profile page has its own way back. The player's
 * name and photo are not changed elsewhere meanwhile.
 */
import { oracleProperty } from "@tanstack/oracles";
import * as fc from "fast-check";
import { giveCamera, openCamera, PHOTO } from "./camera";
import { calibration, check } from "./parts";
import * as phone from "./phone";

const LAW = "cancelled-edit";
const CODE = "AAAAAA";

// --- Histories --------------------------------------------------------------

type Act =
  | "remove photo"
  | "take photo"
  | "open camera"
  | "save"
  | { type: string };
interface Edit {
  acts: Act[];
  /** The phone has lost its network by the time of the Cancel. */
  offline: boolean;
}
type History = Edit[];
const arbitrary: fc.Arbitrary<History> = fc.array(
  fc.record({
    acts: fc.array(
      fc.oneof(
        fc.constantFrom("remove photo", "take photo", "open camera", "save"),
        fc.record({ type: fc.constantFrom("Nora", "", "Zoe") }),
      ),
      { maxLength: 4 },
    ) as fc.Arbitrary<Act[]>,
    offline: fc.boolean(),
  }),
  { minLength: 1, maxLength: 3 },
);
const edit = (...acts: Act[]): Edit => ({ acts, offline: false });
const cases: Record<string, History> = {
  "nothing changed": [edit()],
  "name changed": [edit({ type: "Nora" })],
  "photo removed": [edit("remove photo")],
  "photo taken": [edit("take photo")],
  "camera open": [edit("open camera")],
  "could not save": [edit("remove photo", "save")],
  "cancelled offline": [{ ...edit({ type: "Nora" }), offline: true }],
  "cancelled after a save": [
    edit({ type: "Nora" }, "take photo", "save"),
    edit({ type: "Zoe" }, "remove photo"),
  ],
};

// --- Model ------------------------------------------------------------------

interface Profile {
  name: string;
  photo: string | null;
}
interface Look {
  isOpen: boolean;
  card: Profile;
  table: Profile;
  phone: Profile;
  /** What the editor starts with when it is opened again. */
  next: Profile;
}
function walk(history: History) {
  let saved: Profile = { name: phone.MY_NAME, photo: "data:image/photo" };
  const reached = new Set<string>();
  let hasSaved = false;
  const looks = history.map(({ acts, offline }): Look => {
    let draft = saved;
    let isSaved = false;
    let hasFailed = false;
    let isCameraOpen = false;
    for (const act of acts) {
      // A saved edit is over, and an open camera hides the photo's buttons.
      if (isSaved) break;
      if (typeof act === "object") draft = { ...draft, name: act.type };
      else if (act === "save") {
        isSaved = Boolean(draft.name && draft.photo);
        hasFailed ||= !isSaved;
      } else if (isCameraOpen) continue;
      else if (act === "remove photo") draft = { ...draft, photo: null };
      else if (act === "take photo") draft = { ...draft, photo: PHOTO };
      else isCameraOpen = true;
    }
    if (isSaved) {
      saved = draft;
      hasSaved = true;
    } else {
      if (!acts.length) reached.add("nothing changed");
      if (draft.name !== saved.name) reached.add("name changed");
      if (!draft.photo) reached.add("photo removed");
      if (draft.photo === PHOTO) reached.add("photo taken");
      if (isCameraOpen) reached.add("camera open");
      if (hasFailed) reached.add("could not save");
      if (offline) reached.add("cancelled offline");
      if (hasSaved) reached.add("cancelled after a save");
    }
    return {
      isOpen: false,
      card: saved,
      table: saved,
      phone: saved,
      next: saved,
    };
  });
  return { looks, reached: [...reached] };
}

// --- Driver -----------------------------------------------------------------

const FIELD = "#display-name";
/** The photo in the part of the page where this is. */
const photoBy = (selector: string) =>
  phone
    .shown(selector)[0]
    ?.closest(".rounded-xl")
    ?.querySelector("img")
    ?.getAttribute("src") ?? null;

function driver(history: History, observe: (c: string, v: unknown) => void) {
  return phone.withPhone([CODE], observe, async () => {
    giveCamera(() => "works");
    await phone.scan(CODE);
    const has = (name: string) =>
      phone
        .shown("button")
        .some(
          (b) => name === (b.textContent?.trim() || b.getAttribute("title")),
        );
    const isOpen = () => phone.shown(FIELD).length > 0;
    const press = async (name: string) => {
      if (has(name)) await phone.press(name);
    };
    for (const { acts, offline } of history) {
      await phone.press("Edit Identity");
      for (const act of acts) {
        if (!isOpen()) break;
        if (typeof act === "object") await phone.type(FIELD, act.type);
        else if (act === "save") await press("Save Profile");
        else if (act === "remove photo") await press("Remove Photo");
        else if (has("Open Camera")) await openCamera(act === "take photo");
      }
      if (isOpen()) {
        if (offline) await phone.drop();
        await press("Cancel");
        if (offline) await phone.back();
      }
      const wasOpen = isOpen();
      const card = {
        name: phone.shown("p.text-xl")[0]?.textContent ?? null,
        photo: photoBy("p.text-xl"),
      };
      const seat = phone
        .at(CODE)
        .context.players.find((p) => p.id === phone.ME);
      if (!wasOpen) await phone.press("Edit Identity");
      const [field] = phone.shown(FIELD) as HTMLInputElement[];
      observe("edit", {
        isOpen: wasOpen,
        card,
        table: { name: seat?.name, photo: seat?.photoUrl },
        phone: { name: phone.mine().myName, photo: phone.mine().myPhoto },
        next: { name: field.value, photo: photoBy(FIELD) },
      });
      await press("Cancel");
      if (isOpen()) return;
    }
  });
}

// --- Law --------------------------------------------------------------------

const MIA: Profile = { name: phone.MY_NAME, photo: "data:image/photo" };
oracleProperty<History, Look[]>({
  id: LAW,
  owns: ["app/components/MyProfile.tsx"],
  law: {
    statement:
      "For every profile edit in the lobby, Cancel closes the editor and keeps the saved name and photo.",
    authority:
      "Decision by Tuomas Ukkola (GitHub toumas), 2026-12-28: for every profile edit in the lobby, Cancel closes the editor and keeps the saved name and photo.",
    limits:
      "The lobby alone. The name and photo are not changed elsewhere meanwhile.",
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
  check: (_, trace, looks) => check(LAW, trace, "edit", looks),
  calibrations: calibration(LAW, "photo removed", "edit", {
    isOpen: false,
    card: { ...MIA, photo: null },
    table: MIA,
    phone: MIA,
    next: MIA,
  }),
});
