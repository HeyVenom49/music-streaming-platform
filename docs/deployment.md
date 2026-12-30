# Deployment guide

How to build, migrate and run the backend. For auth behaviour, rate limits and
logging, see [auth-operations.md](auth-operations.md). For the public catalog
endpoints, see [catalog.md](catalog.md). For admin source audio upload and processing, see
[audio.md](audio.md).

## Current blocker for production

`MAIL_TRANSPORT` only supports `log`, and the app **refuses to start in
production with it** (reset and verification links would be written to the
logs). A real mail provider (SMTP, Resend, SES) must be added before the
first production deploy.
The mail layer is ready for it: see
[Adding a mail provider](#9-adding-a-mail-provider).

## 1. Prerequisites

| Tool       | Version                  | Notes                                |
| ---------- | ------------------------ | ------------------------------------ |
| Node.js    | 24 (`.nvmrc`, `engines`) | `engine-strict` rejects other majors |
| PostgreSQL | 17                       |                                      |
| Redis      | 7                        | Required in production (rate limits) |
| Docker     | any recent version       | For the image and local FFmpeg       |

## 2. Local development

```bash
docker compose up -d          # Postgres + Redis
cp backend/.env.example backend/.env   # then edit the values
npm ci
npm run db:migrate -w backend # drizzle-kit, development only
npm run dev:backend
```

Local audio processing needs a running Docker daemon because
`.env.example` sets `AUDIO_FFMPEG_RUNNER=docker`.

## 3. Quality gates (same as CI)

```bash
npm run format:check
npm run lint -w backend
npm run typecheck -w backend
npm run typecheck:tests -w backend
npm test -w backend           # needs TEST_DATABASE_URL and TEST_REDIS_URL
```

## 4. Build the image

Build from the **repository root** (the lockfile and workspaces live there):

```bash
docker build -f backend/Dockerfile -t sonara-api:<tag> .
```

The image runs as the non-root `node` user, contains no `.env` and no dev
tools, installs native `ffmpeg`/`ffprobe`, and has a built-in healthcheck on
`GET /health/live`. Production must keep `AUDIO_FFMPEG_RUNNER=binary`.

## 5. Migrate the database (before every deploy)

Run migrations as a **one-off command**, never on app start. Several instances
starting together would race.

```bash
docker run --rm -e DATABASE_URL=<url> sonara-api:<tag> npm run db:migrate:prod
```

- Needs only `DATABASE_URL`.
- Safe to run more than once: applied migrations are skipped.
- A Postgres advisory lock makes two concurrent runs wait for each other.
- Exits `1` on any failure, so a pipeline stops. The connection string is never
  printed.
- Deploy order: migrate first, then roll out the new image. Write migrations so
  the previous app version still works against the new schema.

## 6. Run

```bash
docker run -d -p 4000:4000 --env-file <your-env-file> sonara-api:<tag>
```

The image sets `NODE_ENV=production`. The app validates its configuration at
start and **exits with a list of every problem** if it is invalid.

### Required in production

| Variable               | Rule                                                     |
| ---------------------- | -------------------------------------------------------- |
| `DATABASE_URL`         | PostgreSQL connection string                             |
| `JWT_ACCESS_SECRET`    | Random, 32+ characters, not a placeholder                |
| `REDIS_URL`            | Required, so rate limits are shared across instances     |
| `APP_URL`              | Must start with `https://`                               |
| `CORS_ALLOWED_ORIGINS` | Your real frontend origin(s)                             |
| `TRUST_PROXY`          | Number of reverse proxies in front (see auth-operations) |
| `MAIL_TRANSPORT`       | Not `log` (see the blocker above)                        |

Everything else has a default. See `backend/.env.example` for every variable.
Never bake secrets into the image or commit them; inject them at run time.

## 7. Health and shutdown

- `GET /health/live` returns `200` when the process is running. It does not
  touch the database, so a database blip does not restart the container.
  The Docker `HEALTHCHECK` uses this route.
- `GET /health` and `GET /health/ready` return `200` when the app can reach
  PostgreSQL, and `503` otherwise. Use these for load-balancer readiness.
- On `SIGTERM` the server stops accepting requests, finishes in-flight ones,
  stops the auth cleanup, audio reconciliation, and audio processing jobs,
  and closes the connection pools. Stopping the processing job waits for the
  current transcode. `AUDIO_FFMPEG_TIMEOUT_SECONDS` bounds that wait together
  with the existing 10s shutdown force-exit. If force-exit wins, stale
  recovery on the next start returns the asset to `uploaded`.

## 8. Scaling checklist

- Total DB connections = instances x `DB_POOL_MAX` (keep below PostgreSQL
  `max_connections`).
- Password hashing is CPU and memory heavy. Frequent `503 SERVICE_UNAVAILABLE`
  means adding instances, not a longer queue (auth-operations, section 7).
- Redis outage: each instance falls back to its own in-memory limits (see
  auth-operations, section 2).
- Audio files live under `AUDIO_STORAGE_DIR`. Multiple instances must mount
  the same volume there. The reconciliation job
  (`AUDIO_RECONCILE_INTERVAL_MINUTES`, default `15`) compares that disk to
  PostgreSQL; a per-instance local disk with a shared database is
  unsupported. Grace defaults: `AUDIO_RECONCILE_GRACE_MINUTES=15`,
  `AUDIO_RECONCILE_TEMP_GRACE_MINUTES=60`.
- Local development uses `AUDIO_FFMPEG_RUNNER=docker` (see
  `backend/.env.example`). The Docker daemon must be running; the host does
  not need FFmpeg. CI installs native FFmpeg before tests. The processing
  job (`AUDIO_PROCESS_INTERVAL_SECONDS`, default `10`, `0` disables it)
  claims uploaded assets and writes one MP3 variant.

## 9. Adding a mail provider

Email goes through two layers (code in `backend/src/shared/mail/`):

```
PasswordResetService -> PasswordResetMailer -> MailProvider -> (SMTP / Resend / SES)
```

`ProviderPasswordResetMailer` builds the subject, text and escaped HTML and
refuses line breaks in headers. A `MailProvider` only delivers a ready message.
To add a real provider:

1. **Write the class.** In `mail-provider.ts` (or its own file), implement
   `MailProvider`: `send(message)` resolves when the provider accepted the
   message and rejects when it did not. Do not log the message body or the
   recipient.
2. **Register the name.** Add it to the `MAIL_TRANSPORT` enum in
   `config/env.ts`, plus any settings it needs (API key, sender address). Make
   those required when the provider is selected, and add them to
   `.env.example`.
3. **Add one `case`** in `createMailProvider`. The `never` check there makes
   the compiler point at it if you forget.
4. **Test it.** Add the provider to the `MailProvider contract` list in
   `tests/unit/mail.test.ts`, using a fake HTTP or SMTP endpoint, never a real
   one.

Sending is fire-and-forget: a failure is logged (`Failed to send password reset
email`) and the user still gets the same `202` response. If delivery must be
reliable, add a retry queue in front of the provider.
