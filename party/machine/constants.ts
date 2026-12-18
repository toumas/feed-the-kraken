/**
 * Game Machine Constants
 *
 * Shared constants used across the XState machine implementation.
 */

/** Minimum number of players required to start a game */
export const MIN_PLAYERS = 5;

/** Duration of quiz rounds in milliseconds (30 seconds) */
export const QUIZ_DURATION_MS = 30 * 1000;

let quizDurationMs = QUIZ_DURATION_MS;

/** The quiz duration this server uses; QUIZ_DURATION_MS unless configured. */
export const quizDuration = () => quizDurationMs;

/**
 * Overrides the quiz duration for this server, for end-to-end runs that
 * cannot wait 30 seconds per ritual. Anything but a positive number is
 * ignored, so a missing setting keeps the real duration.
 */
export function setQuizDuration(ms: number) {
  if (Number.isFinite(ms) && ms > 0) quizDurationMs = ms;
}

/** A bot's player ID starts with this; no phone ever holds a bot's seat. */
export const BOT_ID_PREFIX = "bot-";

export const isBot = (playerId: string) => playerId.startsWith(BOT_ID_PREFIX);

/** Default number of questions per player in quizzes */
export const QUESTIONS_PER_PLAYER = 3;
