import { expect, it } from "vitest";
import { forecast } from "./forecast";

it.each([
  [[null, null], 1],
  [[null, "stomach", "doubler"], 6],
  [[null, "doubler", "stomach"], 4],
  // Two halves of 1.5, and each gains 2.
  [[null, "stomach", "splitter", "stomach"], 7],
  [[null, "hoarder", null, null, "ghost"], 3],
] as const)("foresees what food pays in %j", (body, pays) => {
  expect(forecast(body)).toBe(pays);
});
