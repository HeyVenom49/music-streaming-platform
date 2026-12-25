# Auth operations guide

Operational notes for deploying and consuming the auth API
(`/api/v1/auth/*`). Defaults below match `backend/.env.example`.

## 1. `TRUST_PROXY` (must match your deployment)

Rate limits key on `req.ip`. Express derives that from the socket, or from
`X-Forwarded-For` when `TRUST_PROXY` says how many proxy hops to trust.

| Deployment                                                          | `TRUST_PROXY` |
| ------------------------------------------------------------------- | ------------- |
| Local dev, no proxy                                                 | `0`           |
| Behind one reverse proxy or load balancer (nginx, ALB, Render, Fly) | `1`           |
| CDN, then load balancer                                             | `2`           |

The value is the number of trusted hops, not a boolean.

Wrong values fail in opposite directions:

- **Too low** (behind a proxy, set to `0`): every user appears to come from
  the proxy's IP. They share one per-IP bucket, so one busy client can block
  everyone with `429`.
- **Too high** (more hops than you actually have): clients can send their own
  `X-Forwarded-For` header and pick any IP. That bypasses the per-IP limits.

How to check: call `POST /api/v1/auth/login` with a wrong password from two
different networks and confirm the server log shows different client IPs.
The startup log prints the active `trustProxy` value.

## 2. Rate limiting

| Endpoint                | Per IP (window) | Per account (window) |
| ----------------------- | --------------- | -------------------- |
| `POST /login`           | 10 (15 min)     | 5 failures (15 min)  |
| `POST /register`        | 5 (60 min)      | none                 |
| `POST /refresh`         | 60 (15 min)     | none                 |
| `POST /forgot-password` | 5 (15 min)      | 3 (60 min)           |
| `POST /reset-password`  | 10 (15 min)     | none                 |
| `POST /verify-email`    | 10 (15 min)     | none                 |

Signed-in routes (`/me`, `/sessions`, `DELETE /sessions/:id`, `/logout`,
`/logout-all`, `/resend-verification`) share one allowance **per user**, not
per IP: 120 requests per minute (`RATE_LIMIT_AUTHENTICATED_MAX`). Requests
with an invalid token are rejected before this limit and do not use it up.
`POST /resend-verification` also has its own per-user cap of 3 per hour
(`RATE_LIMIT_RESEND_VERIFICATION_MAX`).

Every response under `/api/v1/auth` carries `Cache-Control: no-store`.

Maximums are configurable through `RATE_LIMIT_*`. Windows are fixed in code.
A blocked request gets `429`, code `RATE_LIMITED`, and a `Retry-After`
header (seconds).

Storage:

- With `REDIS_URL` set, counters are shared by all instances.
  Redis is required in production.
- If Redis goes down, each instance falls back to its own in-memory counters.
  Limits still apply, but per instance, so the effective limit is
  multiplied by the number of instances.
- If the fallback also fails, requests are allowed and the error is logged
  (fail open: availability over blocking).

## 3. Known limitations

1. **Account lockout can be abused.** The per-account login limiter counts
   failed attempts per email. An attacker who knows a victim's email can lock
   them out of login for up to 15 minutes by failing on purpose. We accept
   this to stop password guessing. The counter resets on a successful login
   before the limit is hit, and on a completed password reset, so a
   locked-out user can always recover by resetting their password.
2. **Per-IP limits count every attempt, not only failures.** Several users
   behind one shared IP (office, campus NAT) share one bucket.
3. **IPv6 clients can rotate addresses inside their /64** and so dodge a
   per-IP limit. The per-account limit still applies to logins.
4. **Forgot-password timing.** The response body and status (`202`) are
   identical whether or not the email exists. An unknown email answers a few
   milliseconds faster because it skips the database writes. The email send
   is not awaited, so mail latency does not leak.
5. **Unverified accounts can use the API.** `emailVerified` is returned on
   register, login and `/me`, but no route is gated on it yet. Verification
   proves control of the inbox; it is not an access check.

## 4. Password reset contract (for the frontend)

1. `POST /api/v1/auth/forgot-password` with `{ "email": "..." }` returns
   `202` always.
2. The user receives a link: `<APP_URL>/reset-password#token=<token>`.
   The token is in the URL **fragment**, so it never reaches server logs or
   `Referer` headers.
3. The frontend page reads the token from `location.hash`, immediately clears
   it from the URL (`history.replaceState`), then sends
   `POST /api/v1/auth/reset-password` with
   `{ "token": "...", "newPassword": "..." }`.
4. Results: `204` success, `400 INVALID_RESET_TOKEN` (invalid, expired or
   used; the user must request a new link), `400 PASSWORD_POLICY_VIOLATION`
   (weak password; the token stays valid, so the user can retry),
   `400 VALIDATION_ERROR` (malformed body), `429 RATE_LIMITED`.
5. A successful reset revokes **all** of the user's sessions and refresh
   tokens, so the user must log in again on every device.
6. Tokens expire after `PASSWORD_RESET_TTL_MINUTES` (default 30) and are
   single use. Requesting a new link invalidates older ones.
7. A completed reset also marks the email verified, because it proves the
   user controls the inbox.

## 5. Email verification contract (for the frontend)

1. Register sends a link: `<APP_URL>/verify-email#token=<token>`. The token
   is in the URL **fragment**, like the reset link.
2. The frontend page reads the token from `location.hash`, clears it
   (`history.replaceState`), then sends `POST /api/v1/auth/verify-email`
   with `{ "token": "..." }`.
3. Results: `204` success, `400 INVALID_VERIFICATION_TOKEN` (unknown, expired
   or already used; one message for every cause), `400 VALIDATION_ERROR`,
   `429 RATE_LIMITED`.
4. `POST /api/v1/auth/resend-verification` needs a Bearer token and returns
   `204` both when a new link was sent and when the email was already
   verified. A new link invalidates older ones.
5. Links expire after `EMAIL_VERIFICATION_TTL_HOURS` (default 24) and are
   single use. Only the SHA-256 of a token is stored.
6. Accounts that existed before this feature shipped were marked verified by
   the migration. New accounts start unverified. During a migrate-first
   deploy, the previous app version can still register users against the new
   schema; those users are unverified, which is harmless while nothing is
   gated on verification.
7. Register does not fail if the verification email cannot be sent. The user
   can ask for a resend.

## 6. Production checklist

- `NODE_ENV=production` refuses to start without `REDIS_URL`, with
  `MAIL_TRANSPORT=log`, with a non-https `APP_URL`, or with placeholder
  secrets.
- `MAIL_TRANSPORT=log` only prints reset and verification links to the log
  (dev only). A real provider (SMTP, Resend, SES) must be implemented behind
  the mail provider interface before launch. Until then, verification mail
  cannot be delivered in production.
- Set `TRUST_PROXY` to your hop count (section 1).
- Set `CORS_ALLOWED_ORIGINS` to your real frontend origin(s).

## 7. Database safety limits

| Variable                  | Default | Purpose                                                                                                                                   |
| ------------------------- | ------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| `DB_POOL_MAX`             | 10      | Connections per app instance. Total connections = instances x this value; keep it below PostgreSQL's `max_connections`.                   |
| `DB_STATEMENT_TIMEOUT_MS` | 10000   | PostgreSQL cancels any statement running longer (lock waits included). The same value ends a session that sits idle inside a transaction. |

A cancelled statement surfaces as a `500` and an error log line. If you see
them in normal operation, find the slow query instead of raising the limit.
Migrations (`drizzle-kit`) use their own connection and are not affected.

## 8. Password hashing capacity

| Variable                    | Default | Purpose                                                                                                          |
| --------------------------- | ------- | ---------------------------------------------------------------------------------------------------------------- |
| `PASSWORD_HASH_CONCURRENCY` | 2       | Simultaneous argon2 hashes (about 19 MiB each). Keep it below `UV_THREADPOOL_SIZE` (default 4).                  |
| `PASSWORD_HASH_MAX_QUEUE`   | 50      | Calls allowed to wait for a free slot. Beyond this, auth endpoints answer `503 SERVICE_UNAVAILABLE` immediately. |

A `503` means the server is busy and the client may retry shortly. If you see
them regularly, add instances rather than raising the queue: a longer queue only
makes every request slower.

## 9. Security events (logs)

Failures that matter for alerting are logged at `warn` level with a stable
`event` field. Every line also carries the request id (`req.id`), and every
event carries the client `ip`. Emails, passwords, tokens and query strings are
never logged.

| `event`                            | When                                                 | Extra fields                |
| ---------------------------------- | ---------------------------------------------------- | --------------------------- |
| `auth.login_failed`                | Wrong password or unknown email (same line for both) | none                        |
| `auth.account_locked`              | Login blocked by the per-account limit               | `path`, `retryAfterSeconds` |
| `auth.rate_limited`                | Any per-IP limit hit                                 | `path`, `retryAfterSeconds` |
| `auth.reset_token_rejected`        | Reset token unknown, expired or already used         | none                        |
| `auth.verification_token_rejected` | Verification token unknown, expired or already used  | none                        |

Refresh-token reuse is logged by the auth service ("Refresh token reuse
detected; session revoked").

Suggested alerts:

- Many `auth.login_failed` from one `ip` in a few minutes: credential stuffing.
- Any `auth.account_locked`: someone is guessing one account (or locking a
  victim out on purpose, see section 3).
- A spike in `auth.reset_token_rejected` or
  `auth.verification_token_rejected`: token guessing.

`MAIL_TRANSPORT=log` (development only) prints the recipient and the reset or
verification link to the log. Production refuses it.
