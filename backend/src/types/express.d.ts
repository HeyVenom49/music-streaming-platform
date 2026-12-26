export interface RequestAuth {
  userId: string;
  sessionId: string;
}

declare module "express-serve-static-core" {
  interface Request {
    /** Set by the Authenticate middleware on protected routes. */
    auth?: RequestAuth;
  }

  interface Locals {
    /** Set by `ValidateRequest.query` after a successful parse. */
    query?: unknown;
  }
}
