import { renderEmailVerificationEmail } from "./email-verification-template.js";
import type { MailProvider } from "./mail-provider.js";
import { assertSingleLine } from "./password-reset-mailer.js";

export interface EmailVerificationEmail {
  to: string;
  verifyUrl: string;
  expiresAt: Date;
}

/** What the auth module needs: deliver a verification link. */
export interface EmailVerificationMailer {
  sendEmailVerification(email: EmailVerificationEmail): Promise<void>;
}

/** Renders the verification email and hands it to the configured MailProvider. */
export class ProviderEmailVerificationMailer implements EmailVerificationMailer {
  constructor(
    private readonly provider: MailProvider,
    /** Injectable for tests. */
    private readonly now: () => Date = () => new Date(),
  ) {}

  public async sendEmailVerification(
    email: EmailVerificationEmail,
  ): Promise<void> {
    const { subject, text, html } = renderEmailVerificationEmail({
      verifyUrl: email.verifyUrl,
      expiresAt: email.expiresAt,
      now: this.now(),
    });
    assertSingleLine("recipient", email.to);
    assertSingleLine("subject", subject);

    await this.provider.send({ to: email.to, subject, text, html });
  }
}
