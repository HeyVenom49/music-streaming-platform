import { ZxcvbnFactory, type ZxcvbnResult } from "@zxcvbn-ts/core";
import * as common from "@zxcvbn-ts/language-common";
import * as english from "@zxcvbn-ts/language-en";

/**  zxcvbn scores 0 (trivial) to 4 (very strong). 4 rejects patterns like name+year+symbols. */
const MIN_ACCEPTED_SCORE = 4;

/**
 * Estimates password strength with zxcvbn, which detects dictionary words,
 * keyboard patterns, dates and repeats. This beats "must contain a symbol"
 * rules, which accept "Password1!" and reject long passphrases.
 */
export class PasswordStrengthService {
  private readonly checker: ZxcvbnFactory;

  constructor() {
    this.checker = new ZxcvbnFactory({
      dictionary: {
        ...common.dictionary,
        ...english.dictionary,
      },
      graphs: common.adjacencyGraphs,
      translations: english.translations,
    });
  }

  /**
   * @param userInputs Values the user chose (email, username, ...).
   * A password containing them is penalised.
   */
  public check(password: string, userInputs: string[] = []): ZxcvbnResult {
    return this.checker.check(password, userInputs);
  }

  public isStrong(password: string, userInputs: string[] = []): boolean {
    return this.check(password, userInputs).score >= MIN_ACCEPTED_SCORE;
  }
}
