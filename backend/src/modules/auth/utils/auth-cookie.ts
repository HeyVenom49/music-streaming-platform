import type { CookieOptions, Request, Response } from "express";

export const REFRESH_COOKIE_NAME = "refresh_token";

/** Narrow path: the browser sends the cookie only to the auth endpoints. */
const COOKIE_PATH = "/api/v1/auth";

/** Sets, clears and reads the httpOnly refresh-token cookie. */
export class RefreshCookie {
  constructor(private readonly isProduction: boolean) {}

  public set(res: Response, token: string, expiresAt: Date): void {
    res.cookie(REFRESH_COOKIE_NAME, token, {
      ...this.baseOptions(),
      expires: expiresAt,
    });
  }

  public clear(res: Response): void {
    res.clearCookie(REFRESH_COOKIE_NAME, this.baseOptions());
  }

  /** Requires `cookie-parser` to be installed on the app. */
  public read(req: Request): string | null {
    const value: unknown = req.cookies?.[REFRESH_COOKIE_NAME];
    return typeof value === "string" && value.length > 0 ? value : null;
  }

  private baseOptions(): CookieOptions {
    return {
      httpOnly: true, // not readable by JavaScript, limits XSS damage
      secure: this.isProduction, // HTTPS only in production
      sameSite: "strict", // never sent on cross-site requests
      path: COOKIE_PATH,
    };
  }
}
