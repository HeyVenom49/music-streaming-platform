import type { Logger } from "pino";

export interface PasswordResetEmail {
  to: string;
  resetUrl: string;
  expiresAt: Date;
}

/** Delivery channel for reset links; swap the implementation for a real provider. */
export interface PasswordResetMailer {
  sendPasswordReset(email: PasswordResetEmail): Promise<void>;
}

/**
 * Development only: writes the link to the log instead of sending it.
 * env.ts refuses MAIL_TRANSPORT=log in production.
 */
export class LogPasswordResetMailer implements PasswordResetMailer {
  constructor(private readonly logger: Logger) {}

  public async sendPasswordReset(email: PasswordResetEmail): Promise<void> {
    this.logger.warn(
      {
        to: email.to,
        resetUrl: email.resetUrl,
        expiresAt: email.expiresAt.toISOString(),
      },
      "[dev mail] Password reset link",
    );
  }
}
