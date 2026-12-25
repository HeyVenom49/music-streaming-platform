import type { Logger } from "pino";

import type { Env } from "../../config/env.js";

export interface MailMessage {
  to: string;
  subject: string;
  text: string;
  html?: string;
}

/** A generic delivery channel (SMTP, Resend, SES, ...). Knows nothing about passwords.*/
export interface MailProvider {
  /** Resolves once the provider accepted the message; rejects on failure. */
  send(message: MailMessage): Promise<void>;
}

/**
 * Development only: logs the message instead of sending it.
 * env.ts refuses MAIL_TRANSPORT=log in production.
 */
export class LogMailProvider implements MailProvider {
  constructor(private readonly logger: Logger) {}

  public async send(message: MailMessage): Promise<void> {
    this.logger.warn(
      { to: message.to, subject: message.subject, text: message.text },
      "[dev mail] Email not sent (log transport)",
    );
  }
}

/**
 * Picks the provider from config. To add one: write a class implementing
 * MailProvider, add its name to MAIL_TRANSPORT in env.ts, add a case here.
 */
export function createMailProvider(
  env: Pick<Env, "MAIL_TRANSPORT">,
  logger: Logger,
): MailProvider {
  switch (env.MAIL_TRANSPORT) {
    case "log":
      return new LogMailProvider(logger);
    default: {
      const unsupported: never = env.MAIL_TRANSPORT;
      throw new Error(`Unsupported MAIL_TRANSPORT: ${String(unsupported)}`);
    }
  }
}
