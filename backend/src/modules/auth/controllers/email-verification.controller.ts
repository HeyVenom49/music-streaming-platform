import type { Request, RequestHandler } from "express";

import { UnauthorizedError } from "../errors/auth.errors.js";
import type { EmailVerificationService } from "../services/email-verification.service.js";
import type { VerifyEmailBody } from "../validators/auth.validation.js";

export class EmailVerificationController {
  constructor(private readonly verification: EmailVerificationService) {}

  public readonly verifyEmail: RequestHandler = async (req, res) => {
    const { token } = req.body as VerifyEmailBody;
    await this.verification.verify(token);
    res.status(204).end();
  };

  /** Same 204 whether a new link was sent or the email was already verified. */
  public readonly resendVerification: RequestHandler = async (req, res) => {
    await this.verification.resend(this.requireUserId(req));
    res.status(204).end();
  };

  private requireUserId(req: Request): string {
    if (!req.auth) throw new UnauthorizedError();
    return req.auth.userId;
  }
}
