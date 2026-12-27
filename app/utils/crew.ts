import type { LobbyState, Player } from "../types";

type Sailor = Pick<Player, "id" | "name" | "photoUrl">;

/** Everyone who has sailed on this voyage: those aboard, then those who left. */
export const crewOf = ({ players, departed }: LobbyState): Sailor[] => [
  ...players,
  ...Object.entries(departed ?? {}).map(([id, who]) => ({ id, ...who })),
];

/** A player of this voyage, aboard or not. */
export const sailor = (lobby: LobbyState, id: string | undefined) =>
  crewOf(lobby).find((p) => p.id === id);
