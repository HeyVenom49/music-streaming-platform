import type { Request, RequestHandler } from "express";

import type { PasswordResetService } from "../services/password-reset.service.js";
import type {
  ForgotPasswordBody,
  ResetPasswordBody,
} from "../validators/auth.validation.js";

const MAX_IP_LENGTH = 45;

/** Same answer whether or not the account exists. */
const ACCEPTED_MESSAGE =
  "If an account exists for that email, a reset link has been sent.";

export class PasswordResetController {
  constructor(private readonly resets: PasswordResetService) {}

  public readonly forgotPassword: RequestHandler = async (req, res) => {
    const { email } = req.body as ForgotPasswordBody;
    await this.resets.requestReset(email, this.clientIp(req));
    res
      .status(202)
      .json({ success: true, data: { message: ACCEPTED_MESSAGE } });
  };

  public readonly resetPassword: RequestHandler = async (req, res) => {
    const body = req.body as ResetPasswordBody;
    await this.resets.resetPassword({
      token: body.token,
      newPassword: body.newPassword,
    });
    res.set("Cache-Control", "no-store");
    res.status(204).end();
  };

  private clientIp(req: Request): string | null {
    return req.ip ? req.ip.slice(0, MAX_IP_LENGTH) : null;
  }
}
