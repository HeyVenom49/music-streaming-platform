import { describe, expect, it } from "vitest";

import { PasswordStrengthService } from "../../src/modules/auth/services/password-strength.service.js";

describe("PasswordStrengthService policy", () => {
  const strength = new PasswordStrengthService();
  const userInputs = ["jane.doe@example.com", "janedoe", "Jane Doe"];

  it.each([
    ["a common password with digits", "Password1234!"],
    ["a keyboard walk", "qwertyuiop12"],
    ["a repeated character", "aaaaaaaaaaaa1"],
    ["the user's own name and a year", "Jane1990!!!!!"],
    ["the user's username and a year", "janedoe2026!!"],
    ["a season, a year and symbols", "Summer2026!!!"],
  ])("rejects %s", (_label, password) => {
    expect(strength.isStrong(password, userInputs)).toBe(false);
  });

  it.each([
    ["a long passphrase", "correct horse battery staple"],
    ["words joined with symbols", "Tr0ub4dor&3-lunar-orbit-77"],
    ["unrelated words and a year", "Mumbai-Cricket-Chai-2026"],
    ["a random password", "xK9#mQ2$vL7@pR4!"],
  ])("accepts %s", (_label, password) => {
    expect(strength.isStrong(password, userInputs)).toBe(true);
  });

  it("penalises a password built from the user's own details", () => {
    const withDetails = strength.check("janedoe-purple-river", userInputs);
    const without = strength.check("janedoe-purple-river");

    expect(withDetails.score).toBeLessThanOrEqual(without.score);
  });
});
