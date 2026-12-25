import type { MailProvider } from "./mail-provider.js";
import { renderPasswordResetEmail } from "./password-reset-template.js";

export interface PasswordResetEmail {
  to: string;
  resetUrl: string;
  expiresAt: Date;
}

/** What the auth service needs: deliver a reset link. */
export interface PasswordResetMailer {
  sendPasswordReset(email: PasswordResetEmail): Promise<void>;
}

/** A line break in header value would let an attacker inject headers. */
export function assertSingleLine(field: string, value: string): void {
  if (/[\r\n]/.test(value)) {
    throw new Error(`Invalid ${field}: line breaks are not allowed`);
  }
}

/** Renders the reset email and hands it to whichever MailProvider is configured. */
export class ProviderPasswordResetMailer implements PasswordResetMailer {
  constructor(
    private readonly provider: MailProvider,
    /** Injectable for tests. */
    private readonly now: () => Date = () => new Date(),
  ) {}

  public async sendPasswordReset(email: PasswordResetEmail): Promise<void> {
    const { subject, text, html } = renderPasswordResetEmail({
      resetUrl: email.resetUrl,
      expiresAt: email.expiresAt,
      now: this.now(),
    });
    assertSingleLine("recipient", email.to);
    assertSingleLine("subject", subject);

    await this.provider.send({ to: email.to, subject, text, html });
  }
}
