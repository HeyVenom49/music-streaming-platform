import type { RequestHandler, Request, Response } from "express";

import type { RefreshCookie } from "../utils/auth-cookie.js";
import type { AuthService } from "../services/auth.service.js";
import type { LoginBody, RegisterBody } from "../validators/auth.validation.js";
import type { AuthResult, SessionMetadata } from "../types/auth.types.js";
import type { RequestAuth } from "../../../types/express.js";
import {
  InvalidSessionError,
  RefreshTokenReusedError,
  UnauthorizedError,
} from "../errors/auth.errors.js";

/** Column limits from the user_sessions table. */
const MAX_IP_LENGTH = 45;
const MAX_USER_AGENT_LENGTH = 500;
const MAX_DEVICE_NAME_LENGTH = 150;

/**
 * HTTP adapter for AuthService. Bodies are already validated by the routes.
 * Express 5 forwards rejected promises to the error handler, so handlers
 * do not need try/catch.
 */
export class AuthController {
  constructor(
    private readonly auth: AuthService,
    private readonly cookie: RefreshCookie,
  ) {}

  public readonly register: RequestHandler = async (req, res) => {
    const body = req.body as RegisterBody;
    const result = await this.auth.register({ ...body, ...this.metadata(req) });
    this.sendAuthResult(res, result, 201);
  };

  public readonly login: RequestHandler = async (req, res) => {
    const body = req.body as LoginBody;
    const result = await this.auth.login({ ...body, ...this.metadata(req) });
    this.sendAuthResult(res, result, 200);
  };

  public readonly refresh: RequestHandler = async (req, res) => {
    const token = this.cookie.read(req);
    if (!token) {
      throw new InvalidSessionError();
    }

    try {
      const result = await this.auth.refresh(token);
      this.sendAuthResult(res, result, 200);
    } catch (error) {
      // The cookie is useless now; remove it so the client stops retrying.
      if (
        error instanceof InvalidSessionError ||
        error instanceof RefreshTokenReusedError
      ) {
        this.cookie.clear(res);
      }
      throw error;
    }
  };

  public readonly logout: RequestHandler = async (req, res) => {
    const { sessionId } = this.requireAuth(req);
    await this.auth.logout(sessionId);
    this.cookie.clear(res);
    res.status(204).end();
  };

  public readonly logoutAll: RequestHandler = async (req, res) => {
    const { userId } = this.requireAuth(req);
    await this.auth.logoutAll(userId);
    this.cookie.clear(res);
    res.status(204).end();
  };

  public readonly me: RequestHandler = async (req, res) => {
    const { userId } = this.requireAuth(req);
    const user = await this.auth.getUser(userId);
    res.status(200).json({ success: true, data: { user } });
  };

  public readonly listSessions: RequestHandler = async (req, res) => {
    const { userId, sessionId } = this.requireAuth(req);
    const sessions = await this.auth.listSessions(userId, sessionId);
    res.status(200).json({ success: true, data: { sessions } });
  };

  /** Params are validated as a UUID by the route. */
  public readonly revokeSession: RequestHandler = async (req, res) => {
    const auth = this.requireAuth(req);
    const targetId = String(req.params.sessionId);

    await this.auth.revokeSession(auth.userId, targetId);

    // Revoking the current session is a logout: drop the cookie too.
    if (targetId === auth.sessionId) {
      this.cookie.clear(res);
    }
    res.status(204).end();
  };

  private sendAuthResult(res: Response, result: AuthResult, status: number) {
    this.cookie.set(res, result.refreshToken, result.refreshTokenExpiresAt);
    // Token responses must never be stored by browsers or proxies.
    res.set("Cache-Control", "no-store");
    res.status(status).json({
      success: true,
      data: {
        user: result.user,
        accessToken: result.accessToken,
        accessTokenExpiresAt: result.accessTokenExpiresAt.toISOString(),
      },
    });
  }

  private metadata(req: Request): SessionMetadata {
    return {
      ipAddress: this.truncate(req.ip, MAX_IP_LENGTH),
      userAgent: this.truncate(req.get("user-agent"), MAX_USER_AGENT_LENGTH),
      deviceName: this.truncate(
        req.get("x-device-name")?.trim(),
        MAX_DEVICE_NAME_LENGTH,
      ),
    };
  }

  private truncate(value: string | undefined, max: number): string | null {
    return value ? value.slice(0, max) : null;
  }

  /** Guards against a route accidentally mounted without Authenticate. */
  private requireAuth(req: Request): RequestAuth {
    if (!req.auth) {
      throw new UnauthorizedError();
    }
    return req.auth;
  }
}
