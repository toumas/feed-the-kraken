import { Button } from "@ui-sdk/react/button";
import {
  Dialog,
  DialogBackdrop,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@ui-sdk/react/dialog";
import {
  Meter,
  MeterIndicator,
  MeterLabel,
  MeterTrack,
  MeterValue,
} from "@ui-sdk/react/meter";
import {
  Progress,
  ProgressIndicator,
  ProgressLabel,
  ProgressTrack,
  ProgressValue,
} from "@ui-sdk/react/progress";
import { useShortcut } from "@ui-sdk/react/shortcuts";
import { Toggle } from "@ui-sdk/react/toggle";
import {
  type PointerEvent,
  type ReactNode,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
import type { Segment } from "../engine/gut";
import { leaveShop, purchase, ROOMS } from "../engine/run";
import type { Dir, Event } from "../engine/snake";
import { Body, OrganIcon } from "./Body";
import { draw, NOTE_LASTS, type Note, short } from "./draw";
import { enterRoom, type Game, isPlaying, newGame, pass, steer } from "./game";
import { ORGANS } from "./organs";
import { Shop } from "./Shop";
import { play } from "./sound";

/** How far a finger moves before it counts as a turn, in pixels. */
const SWIPE = 20;
const GAIN = "#14302a";
const LOSS = "#c52c1e";
const randomSeed = () => Math.floor(Math.random() * 2 ** 31);

/** What of a game shows outside the board, which is drawn on its own. */
const shows = ({ run, isPaused, isWaiting, isSlow, focus }: Game) =>
  [run, isPaused, isWaiting, isSlow, Math.round(focus * 40)] as const;

/** The notes that rise from the board after a step. */
function annotate(events: readonly Event[], head: number, born: number) {
  return events.flatMap((event): Note[] => {
    switch (event.type) {
      case "ate":
        return [];
      case "organ": {
        const { name, color } = ORGANS[event.organ];
        return [{ cell: event.cell, text: name, color, size: 0.6, born }];
      }
      case "paid": {
        const size = Math.min(2.2, 0.9 + event.nutrition / 30);
        const text = `+${short(event.nutrition)}`;
        return [{ cell: event.cell, text, color: GAIN, size, born }];
      }
      default: {
        const text = `−${event.lost}`;
        return [{ cell: head, text, color: LOSS, size: 1.4, born }];
      }
    }
  });
}

/** Each organ has its note, so that a good gut plays a tune. */
function sing(events: readonly Event[]) {
  events.forEach((event, i) => {
    const after = i * 0.05;
    if (event.type === "ate") play(523, { after, length: 0.07 });
    else if (event.type === "organ") play(ORGANS[event.organ].pitch, { after });
    else if (event.type === "paid") {
      play(659, { after, length: 0.1 });
      play(880, { after: after + 0.08, length: 0.2 });
    } else play(90, { after, length: 0.3, type: "sawtooth" });
  });
}

export function App({ saved }: { saved?: Game }) {
  // The game changes on every frame, and the page only when it shows.
  const [shown, setShown] = useState(() => saved ?? newGame(randomSeed()));
  const live = useRef(shown);
  const change = useCallback((next: Game) => {
    const before = shows(live.current);
    live.current = next;
    if (shows(next).some((part, i) => part !== before[i])) setShown(next);
  }, []);
  const [isStarted, setStarted] = useState(saved !== undefined);
  const [isMuted, setMuted] = useState(false);
  const board = useRef<HTMLCanvasElement>(null);
  const { run, isPaused, isWaiting, isSlow, focus } = shown;
  const { room, level, phase } = run;

  useEffect(() => window.claude?.hot?.snapshot(() => live.current), []);

  useEffect(() => {
    const canvas = board.current;
    const pen = canvas?.getContext("2d");
    if (!canvas || !pen) return;
    const calm = matchMedia("(prefers-reduced-motion: reduce)");
    let notes: Note[] = [];
    let last = performance.now();
    let frame = requestAnimationFrame(function show(now) {
      // A page that comes back after a while does not leap ahead.
      const { game, events } = pass(live.current, Math.min(50, now - last));
      last = now;
      change(game);
      const [head] = game.run.room.board.cells;
      if (events.length && !isMuted) sing(events);
      notes = [...notes, ...annotate(events, head, now)].filter(
        ({ born }) => now - born < NOTE_LASTS,
      );
      const side = Math.round(canvas.clientWidth * devicePixelRatio);
      if (canvas.width !== side) canvas.width = canvas.height = side;
      draw(pen, side, game, notes, now, calm.matches);
      frame = requestAnimationFrame(show);
    });
    return () => cancelAnimationFrame(frame);
  }, [change, isMuted]);

  const go = (dir: Dir) => {
    if (isStarted) change(steer(live.current, dir));
  };
  const slow = useCallback(
    (isSlow: boolean) => change({ ...live.current, isSlow }),
    [change],
  );
  const pause = useCallback(
    (isPaused: boolean) => change({ ...live.current, isPaused, isSlow: false }),
    [change],
  );
  const begin = () => {
    change(newGame(randomSeed()));
    setStarted(true);
  };

  useShortcut("up w", () => go("up"), { description: "Go up" });
  useShortcut("right d", () => go("right"), { description: "Go right" });
  useShortcut("down s", () => go("down"), { description: "Go down" });
  useShortcut("left a", () => go("left"), { description: "Go left" });
  useShortcut("p escape", () => pause(true), {
    description: "Pause",
    when: () => isStarted && isPlaying(live.current),
  });

  useEffect(() => {
    // Slow motion is held, and a shortcut only knows presses.
    const hold = (event: KeyboardEvent) => {
      if (event.key !== " " || event.repeat) return;
      const isDown = event.type === "keydown";
      if (isDown && (event.target as Element).closest("button")) return;
      slow(isDown);
    };
    const leave = () => {
      if (isPlaying(live.current) && !live.current.isWaiting) pause(true);
    };
    addEventListener("keydown", hold);
    addEventListener("keyup", hold);
    addEventListener("blur", leave);
    return () => {
      removeEventListener("keydown", hold);
      removeEventListener("keyup", hold);
      removeEventListener("blur", leave);
    };
  }, [slow, pause]);

  const swipe = useSwipe(go);
  const isOpen = room.exit !== null;
  return (
    <main className="counter" data-slow={isSlow || undefined} {...swipe}>
      <div className="awning" aria-hidden="true" />
      <header>
        <h1>Long lunch</h1>
        <p>
          Room {level + 1} of {ROOMS.length}
        </p>
        <Toggle className="tool" pressed={isMuted} onPressedChange={setMuted}>
          Mute
        </Toggle>
        <Button
          className="tool"
          onClick={() => pause(true)}
          disabled={phase !== "room"}
        >
          Pause
        </Button>
      </header>
      <div className="stage" tabIndex={-1}>
        <canvas
          ref={board}
          role="img"
          aria-label={`The room, ${room.board.size} by ${room.board.size} cells`}
        />
      </div>
      <section className="panel" aria-label="Your lunch">
        <div className="gauges">
          <Progress
            value={Math.min(room.nutrition, room.quota)}
            max={room.quota}
            getValueLabel={() => `${short(room.nutrition)} of ${room.quota}`}
          >
            <ProgressLabel>Nutrition</ProgressLabel>
            <ProgressValue>
              {short(room.nutrition)} of {room.quota}
            </ProgressValue>
            <ProgressTrack>
              <ProgressIndicator />
            </ProgressTrack>
          </Progress>
          <Meter
            className="steps"
            value={isOpen ? room.rockIn : room.steps}
            max={isOpen ? room.rockGap : ROOMS[level].limit}
            getValueLabel={() => String(isOpen ? room.rockIn : room.steps)}
            data-low={(!isOpen && room.steps < 30) || undefined}
          >
            <MeterLabel>{isOpen ? "Next rock in" : "Steps left"}</MeterLabel>
            <MeterValue>{isOpen ? room.rockIn : room.steps}</MeterValue>
            <MeterTrack>
              <MeterIndicator />
            </MeterTrack>
          </Meter>
        </div>
        <output className="notice">
          {isWaiting
            ? "Swipe or press an arrow key to set off"
            : run.blocked
              ? "Ouch! Turn to go on"
              : isOpen
                ? "The exit is open. Leave, or stay and grow"
                : "Eat until the exit opens"}
        </output>
        <Body body={room.board.body} gut={room.board.gut} />
        <Organs body={room.board.body} />
        <Button
          className="slow"
          onPointerDown={() => slow(true)}
          onPointerUp={() => slow(false)}
          onPointerCancel={() => slow(false)}
          onPointerLeave={() => slow(false)}
          onContextMenu={(event) => event.preventDefault()}
        >
          <Meter value={Math.round(focus * 100)} aria-label="Slow motion left">
            <MeterTrack>
              <MeterIndicator />
            </MeterTrack>
          </Meter>
          <span>
            Hold to slow down <kbd>Space</kbd>
          </span>
        </Button>
      </section>
      <Card isOpen={!isStarted}>
        <DialogTitle>Long lunch</DialogTitle>
        <DialogDescription>
          Snake, but your body is your build.
        </DialogDescription>
        <ul className="rules">
          <li>
            <OrganIcon organ="stomach" />
            Food stays where you ate it while your body slides over it. Each
            organ changes it, and it pays out at your tail.
          </li>
          <li>
            <OrganIcon organ="doubler" />
            Order matters: a Stomach before a Doubler pays 6, the other way
            round 4.
          </li>
          <li>
            <OrganIcon organ="ghost" />
            Bite yourself and you lose the rest. A wall costs 3 segments. Below
            3 you are dead.
          </li>
        </ul>
        <p className="keys">
          Turn with the arrow keys, WASD or a swipe. Hold Space or the button to
          slow down.
        </p>
        <Button onClick={begin}>Start eating</Button>
      </Card>
      <Card isOpen={isStarted && isPaused} onClose={() => pause(false)}>
        <DialogTitle>On a break</DialogTitle>
        <DialogDescription>Your food will wait.</DialogDescription>
        <Button onClick={() => pause(false)}>Back to lunch</Button>
      </Card>
      <Card isOpen={phase === "shop"}>
        <Shop
          run={run}
          onBuy={(offer, slot) =>
            change({ ...live.current, run: purchase(run, offer, slot) })
          }
          onLeave={() => change(enterRoom(live.current, leaveShop(run)))}
        />
      </Card>
      <Card isOpen={phase === "won" || phase === "lost"}>
        <DialogTitle>
          {phase === "won"
            ? "What a lunch!"
            : room.status === "starved"
              ? "You starved"
              : "You got too short"}
        </DialogTitle>
        <DialogDescription>
          {phase === "won"
            ? "You ate your way through all three rooms."
            : `Room ${level + 1}, with ${short(room.nutrition)} of ${room.quota} nutrition.`}
        </DialogDescription>
        <dl>
          <div>
            <dt>Best payout</dt>
            <dd>{short(shown.biggest)}</dd>
          </div>
          <div>
            <dt>Longest</dt>
            <dd>{shown.longest}</dd>
          </div>
        </dl>
        <Body body={room.board.body} />
        <Button onClick={begin}>Eat again</Button>
      </Card>
    </main>
  );
}

/** What each organ in the body does, where there is room to say it. */
function Organs({ body }: { body: readonly Segment[] }) {
  const organs = [...new Set(body)].filter((s) => s !== null);
  return (
    <ul className="organs">
      {organs.map((organ) => (
        <li key={organ}>
          <OrganIcon organ={organ} />
          <span>
            <b>{ORGANS[organ].name}.</b> {ORGANS[organ].effect}
          </span>
        </li>
      ))}
    </ul>
  );
}

/** A dialog over the board. Only one with `onClose` can be waved away. */
function Card({
  isOpen,
  onClose,
  children,
}: {
  isOpen: boolean;
  onClose?: () => void;
  children: ReactNode;
}) {
  return (
    <Dialog
      open={isOpen}
      onOpenChange={() => onClose?.()}
      dismissible={onClose !== undefined}
    >
      <DialogBackdrop />
      <DialogContent finalFocus=".stage">{children}</DialogContent>
    </Dialog>
  );
}

/** Turns where a finger goes. One drag can make several turns. */
function useSwipe(go: (dir: Dir) => void) {
  const from = useRef<{ finger: number; x: number; y: number } | null>(null);
  return {
    onPointerDown: ({ target, pointerId, clientX, clientY }: PointerEvent) => {
      // A thumb that holds a button leaves the other one free to turn.
      if ((target as Element).closest("button")) return;
      from.current = { finger: pointerId, x: clientX, y: clientY };
    },
    onPointerMove: ({ buttons, pointerId, clientX, clientY }: PointerEvent) => {
      if (!buttons || from.current?.finger !== pointerId) return;
      const dx = clientX - from.current.x;
      const dy = clientY - from.current.y;
      if (Math.max(Math.abs(dx), Math.abs(dy)) < SWIPE) return;
      from.current = { finger: pointerId, x: clientX, y: clientY };
      if (Math.abs(dx) > Math.abs(dy)) go(dx > 0 ? "right" : "left");
      else go(dy > 0 ? "down" : "up");
    },
  };
}
