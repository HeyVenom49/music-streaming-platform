# Admin source audio

Admin endpoints under `/api/v1/admin` for attaching one source audio file to
an existing track, and the in-process worker that turns that file into one
playable MP3 variant. Public playback URLs are not in this slice. Catalog
CRUD is documented in [catalog.md](catalog.md).

Every route requires `Authorization: Bearer <accessToken>` and a live `admin`
role check. Responses set `Cache-Control: no-store`. These routes share the
per-admin catalog rate limit (`RATE_LIMIT_ADMIN_CATALOG_MAX`).

## Endpoints

| Method   | Path                                      | Status | Description                                      |
| -------- | ----------------------------------------- | ------ | ------------------------------------------------ |
| `POST`   | `/api/v1/admin/tracks/:id/audio`          | `201`  | Upload one source file as multipart field `file` |
| `GET`    | `/api/v1/admin/tracks/:id/audio`          | `200`  | List that track's audio assets, newest first     |
| `DELETE` | `/api/v1/admin/tracks/:id/audio/:assetId` | `204`  | Delete one asset and its stored files            |

`:id` and `:assetId` are UUIDs. A malformed id returns `400`.

## Upload

Send `Content-Type: multipart/form-data` with exactly one file field named
`file`. The server streams the file to disk and ignores the client
`Content-Type` and original path.

Allowed source types, detected from magic bytes. This is an initial filter,
not decode validation. Duration, codec, and whether the file actually
decodes are checked later by the processing worker.

- WAV (`RIFF` .... `WAVE`)
- FLAC (`fLaC`)
- MP3 (`ID3`, or an MPEG frame sync)

The largest accepted file is 100 MiB (`AUDIO_UPLOAD_MAX_BYTES`, default
`104857600`). A larger file returns `413` `PAYLOAD_TOO_LARGE`.

`sourceFileName` is the sanitized original basename only (max 255 characters).
The stored path uses UUIDs, never the client filename. API responses never
include `storageKey` or a filesystem path.

The server saves the file to `originals/<trackId>/<assetId>`, then inserts
the `audio_assets` row. If the insert fails, that stored file is deleted.
A crash after the save and before the insert can leave an unused file; it
does not leave a blocking row, so a new upload for the track can still
succeed.

A successful upload returns `201` with `status: "uploaded"` and
`isActive: false`. Track `status` is unchanged. Processing is asynchronous.
`PATCH /api/v1/admin/tracks/:id/status` to `published` succeeds only when the
track has an asset with `isActive: true` and `status: "ready"`. Otherwise it
returns `409` `"Track has no ready audio asset"`. Setting an already
published track to `published` stays a no-op and does not re-check audio.

### Re-upload

If the track already has an asset in `uploaded`, `processing`, or `ready`,
`POST` returns `409` `CONFLICT` with message
`"Track already has an audio asset"`. A `failed` asset does not block a new
upload.

To replace a file, `DELETE` the existing asset, then upload again. There is
no silent overwrite. Unpublish the track first if the asset you need to
delete is the active ready file.

`DELETE /api/v1/admin/tracks/:id` still returns `409` while the track has
audio assets (`"Track cannot be deleted while it still has audio assets"`).
Delete the assets first.

## List and delete

`GET` returns `{ "success": true, "data": [ ... ] }` with the same object
shape as the upload response, ordered by `createdAt` descending then `id`
descending. A track with no assets returns `data: []`. A missing track
returns `404` `"Track not found"`. After the worker runs, list `status` may
be `processing`, `ready`, or `failed`.

`DELETE` returns `204` with an empty body and removes the original file plus
any variant files for that asset. A missing track, missing asset, or asset
that belongs to a different track returns `404`. Deleting an asset whose
status is `processing` returns `409` `"Audio asset is processing"`. Deleting
the active ready asset of a `published` track returns `409`
`"Unpublish the track before deleting its audio"`.

## Processing

A background job (`AUDIO_PROCESS_INTERVAL_SECONDS`, default `10`, `0`
disables it) claims one `uploaded` asset, probes it, writes one MP3 variant,
and marks the asset ready. Track `status` is not changed by the worker.

Status flow: `uploaded` → `processing` → `ready` or `failed`.

On success:

- asset `status` is `ready` and `isActive` is `true`
- one `audio_variants` row is stored as `ready`
- `tracks.durationMs` is set from the original file probe, rounded to the
  nearest millisecond, minimum `1`

On a missing original, an undecodable file, no audio stream, duration not in
`1..86400000` ms, or a variant that does not probe as audio with duration
`> 0`, the asset becomes `failed` and `isActive` stays `false`. The original
file is kept so an admin can inspect list metadata, then delete and upload
again.

The variant is 192 kbps MP3 (`audio/mpeg`) at `variants/<assetId>/mp3-192`.
Channels are `2` when the source has 2 or more channels, otherwise `1`.
`sampleRateHz` comes from probing the variant.

A `processing` asset whose `updatedAt` is older than
`AUDIO_PROCESS_STALE_MINUTES` (default `15`) is returned to `uploaded` so the
worker can try again. Partial variant files from that attempt are removed.

If the configured FFmpeg runner cannot execute (`binary`: missing
`ffmpeg`/`ffprobe`; `docker`: Docker unavailable), the job logs
`"Audio processing skipped; ffmpeg or ffprobe is unavailable"` and leaves
assets `uploaded`. Upload HTTP still works.

### FFmpeg runner

| Variable                         | Default                         | Role                                    |
| -------------------------------- | ------------------------------- | --------------------------------------- |
| `AUDIO_FFMPEG_RUNNER`            | `binary`                        | `binary` or `docker`                    |
| `AUDIO_FFMPEG_IMAGE`             | `jrottenberg/ffmpeg:7.1-alpine` | Used when the runner is `docker`        |
| `FFMPEG_PATH`                    | `ffmpeg`                        | Host binary when the runner is `binary` |
| `FFPROBE_PATH`                   | `ffprobe`                       | Host binary when the runner is `binary` |
| `AUDIO_FFMPEG_TIMEOUT_SECONDS`   | `600`                           | Kill a hung probe or transcode          |
| `AUDIO_PROCESS_INTERVAL_SECONDS` | `10`                            | Poll interval; `0` disables the job     |
| `AUDIO_PROCESS_STALE_MINUTES`    | `15`                            | Recover a stuck `processing` row        |

Local `.env.example` sets `AUDIO_FFMPEG_RUNNER=docker` so the host does not
need FFmpeg installed. Production and CI use `binary` and native tools.

## Storage

Files are stored on local disk under `AUDIO_STORAGE_DIR` (default
`var/audio`, relative to the backend working directory). Permanent keys are
`originals/<trackId>/<assetId>` and `variants/<assetId>/mp3-192`. Temp files
go in `<AUDIO_STORAGE_DIR>/tmp/` and are removed after success or failure.

`backend/var/` is gitignored. Mount a volume at that path in production so
uploads survive container replacement. If more than one API instance runs,
`AUDIO_STORAGE_DIR` must be that shared volume: the reconciliation job
compares the disk to PostgreSQL. Object storage is a later slice.

A background job (`AUDIO_RECONCILE_INTERVAL_MINUTES`, default `15`, `0`
disables it) removes leftovers after a grace period:

- `uploaded` rows older than `AUDIO_RECONCILE_GRACE_MINUTES` (default `15`)
  whose permanent file is missing
- permanent files under `originals/` or `variants/` with no matching row,
  older than the same grace period
- temp files older than `AUDIO_RECONCILE_TEMP_GRACE_MINUTES` (default `60`)

The job does not change HTTP responses. It does not delete `processing`,
`ready`, or `failed` rows.

## Auth errors

Same as other admin routes:

- No or invalid session → `401` `INVALID_SESSION`
- Listener or demoted admin → `403` `FORBIDDEN`
- Rate limit → `429` `RATE_LIMITED` with `Retry-After`
