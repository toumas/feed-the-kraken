import type { Room } from "../engine/room";
import type { Dir } from "../engine/snake";
import type { Game } from "./game";
import { ORGANS } from "./organs";

const INK = "#14302a";
const SKIN = "#ffd479";
const BELLY = "#ffe9b5";
const BONE = "#fff8e6";
const GRASS = ["#2f7a56", "#2a704f"];
const BERRY = "#ff5a4a";
const FONT = '"Bagel Fat One", system-ui, sans-serif';

/** A note that rises from a cell for a moment. */
export interface Note {
  cell: number;
  text: string;
  color: string;
  size: number;
  born: number;
}
export const NOTE_LASTS = 900;

const SHAPES = Object.fromEntries(
  Object.entries(ORGANS).map(([organ, { shape }]) => [
    organ,
    new Path2D(shape),
  ]),
);

export const short = (value: number) => String(Number(value.toFixed(1)));

/** Draws the room on a square of `side` pixels. */
export function draw(
  pen: CanvasRenderingContext2D,
  side: number,
  game: Game,
  notes: readonly Note[],
  now: number,
  isCalm: boolean,
) {
  const { room, heading } = game.run;
  const unit = side / room.board.size;
  pen.save();
  pen.scale(unit, unit);
  // From here on, a cell is 1 by 1.
  drawGround(pen, room, isCalm ? 0 : now);
  drawSnake(pen, game, heading);
  drawNotes(pen, room.board.size, notes, now, isCalm);
  pen.restore();
}

const at = (size: number, cell: number): [x: number, y: number] => [
  (cell % size) + 0.5,
  Math.floor(cell / size) + 0.5,
];

function dot(
  pen: CanvasRenderingContext2D,
  [x, y]: [number, number],
  radius: number,
  color: string,
) {
  pen.fillStyle = color;
  pen.beginPath();
  pen.arc(x, y, radius, 0, 2 * Math.PI);
  pen.fill();
}

function drawGround(pen: CanvasRenderingContext2D, room: Room, now: number) {
  const { board, exit } = room;
  const { size } = board;
  for (let cell = 0; cell < size * size; cell += 1) {
    const [x, y] = [cell % size, Math.floor(cell / size)];
    pen.fillStyle = GRASS[(x + y) % 2];
    pen.fillRect(x, y, 1.02, 1.02);
  }
  if (exit !== null) {
    const place = at(size, exit);
    const pulse = 0.07 * Math.sin(now / 160);
    dot(pen, place, 0.62 + pulse, "#ffd479");
    dot(pen, place, 0.46, INK);
    label(pen, place, "OUT", 0.32, BONE);
  }
  for (const wall of board.walls) {
    const [x, y] = at(size, wall);
    pen.fillStyle = INK;
    pen.beginPath();
    pen.roundRect(x - 0.47, y - 0.44, 0.94, 0.92, 0.3);
    pen.fill();
    pen.fillStyle = "#b9c4b4";
    pen.beginPath();
    pen.roundRect(x - 0.4, y - 0.38, 0.8, 0.72, 0.26);
    pen.fill();
    pen.fillStyle = "#dfe6d6";
    pen.beginPath();
    pen.roundRect(x - 0.28, y - 0.3, 0.42, 0.2, 0.1);
    pen.fill();
  }
  for (const food of board.food) {
    const [x, y] = at(size, food);
    dot(pen, [x, y + 0.05], 0.36, INK);
    dot(pen, [x, y + 0.05], 0.29, BERRY);
    dot(pen, [x - 0.1, y - 0.05], 0.07, "#ffd0c4");
    pen.strokeStyle = INK;
    pen.lineWidth = 0.09;
    pen.lineCap = "round";
    pen.beginPath();
    pen.moveTo(x, y - 0.24);
    pen.quadraticCurveTo(x + 0.04, y - 0.4, x + 0.2, y - 0.42);
    pen.stroke();
  }
}

function drawSnake(pen: CanvasRenderingContext2D, game: Game, heading: Dir) {
  const { before, progress, run } = game;
  const { size, cells, body, gut } = run.room.board;
  const places = cells.map((cell, i): [number, number] => {
    const [x, y] = at(size, cell);
    const [fromX, fromY] = at(size, before[i] ?? cell);
    return [fromX + (x - fromX) * progress, fromY + (y - fromY) * progress];
  });
  const line = (width: number, color: string) => {
    pen.strokeStyle = color;
    pen.lineWidth = width;
    pen.lineCap = "round";
    pen.lineJoin = "round";
    pen.beginPath();
    places.forEach(([x, y], i) => {
      if (i) {
        // By way of the cell between, so that the body bends in its corners.
        const [cx, cy] = at(size, cells[i]);
        pen.lineTo(cx, cy);
        pen.lineTo(x, y);
      } else pen.moveTo(x, y);
    });
    pen.stroke();
  };
  line(0.88, INK);
  line(0.72, SKIN);
  line(0.34, BELLY);
  body.forEach((organ, i) => {
    if (!organ) return;
    const [x, y] = places[i];
    if (organ === "ghost") dot(pen, [x, y], 0.4, INK);
    pen.save();
    pen.translate(x - 0.36, y - 0.36);
    pen.scale(0.03, 0.03);
    pen.fillStyle = organ === "ghost" ? BONE : ORGANS[organ].color;
    pen.fill(SHAPES[organ]);
    pen.restore();
  });
  for (const { at: under, value, pieces } of gut) {
    if (!under) continue;
    const place = at(size, cells[under]);
    dot(pen, place, 0.5, INK);
    dot(pen, place, 0.42, BERRY);
    const worth = short(value * pieces);
    label(pen, place, worth, worth.length > 2 ? 0.38 : 0.52, BONE);
  }
  drawHead(pen, places[0], heading);
}

const ANGLES: Record<Dir, number> = { right: 0, down: 0.5, left: 1, up: 1.5 };

function drawHead(
  pen: CanvasRenderingContext2D,
  [x, y]: [number, number],
  heading: Dir,
) {
  pen.save();
  pen.translate(x, y);
  pen.rotate(ANGLES[heading] * Math.PI);
  pen.strokeStyle = BERRY;
  pen.lineWidth = 0.1;
  pen.beginPath();
  pen.moveTo(0.45, 0);
  pen.lineTo(0.72, 0);
  pen.stroke();
  pen.fillStyle = INK;
  pen.beginPath();
  pen.ellipse(0.06, 0, 0.58, 0.52, 0, 0, 2 * Math.PI);
  pen.fill();
  pen.fillStyle = SKIN;
  pen.beginPath();
  pen.ellipse(0.06, 0, 0.5, 0.44, 0, 0, 2 * Math.PI);
  pen.fill();
  for (const eye of [-0.25, 0.25]) {
    dot(pen, [0.14, eye], 0.19, INK);
    dot(pen, [0.15, eye], 0.14, BONE);
    dot(pen, [0.2, eye], 0.075, INK);
  }
  pen.restore();
}

function label(
  pen: CanvasRenderingContext2D,
  [x, y]: [number, number],
  text: string,
  size: number,
  color: string,
  halo?: string,
) {
  pen.font = `${size}px ${FONT}`;
  pen.textAlign = "center";
  pen.textBaseline = "middle";
  if (halo) {
    pen.strokeStyle = halo;
    pen.lineWidth = 0.2;
    pen.lineJoin = "round";
    pen.strokeText(text, x, y + 0.03);
  }
  pen.fillStyle = color;
  pen.fillText(text, x, y + 0.03);
}

function drawNotes(
  pen: CanvasRenderingContext2D,
  size: number,
  notes: readonly Note[],
  now: number,
  isCalm: boolean,
) {
  for (const { cell, text, color, size: height, born } of notes) {
    const age = (now - born) / NOTE_LASTS;
    if (age < 0 || age > 1) continue;
    const [x, y] = at(size, cell);
    pen.globalAlpha = Math.min(1, 3 * (1 - age));
    const place: [number, number] = [
      Math.min(size - 1.5, Math.max(1.5, x)),
      Math.max(0.6, y - 0.5 - (isCalm ? 0 : age)),
    ];
    label(pen, place, text, height, color, BONE);
  }
  pen.globalAlpha = 1;
}
