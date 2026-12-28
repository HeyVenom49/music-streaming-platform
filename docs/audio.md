# Admin source audio upload

Admin endpoints under `/api/v1/admin` for attaching one source audio file to
an existing track. Transcoding, variants, and public playback are not in this
slice. Catalog CRUD is documented in [catalog.md](catalog.md).

Every route requires `Authorization: Bearer <accessToken>` and a live `admin`
role check. Responses set `Cache-Control: no-store`. These routes share the
per-admin catalog rate limit (`RATE_LIMIT_ADMIN_CATALOG_MAX`).

## Endpoints

| Method   | Path                                      | Status | Description                                      |
| -------- | ----------------------------------------- | ------ | ------------------------------------------------ |
| `POST`   | `/api/v1/admin/tracks/:id/audio`          | `201`  | Upload one source file as multipart field `file` |
| `GET`    | `/api/v1/admin/tracks/:id/audio`          | `200`  | List that track's audio assets, newest first     |
| `DELETE` | `/api/v1/admin/tracks/:id/audio/:assetId` | `204`  | Delete one asset and its stored file             |

`:id` and `:assetId` are UUIDs. A malformed id returns `400`.

## Upload

Send `Content-Type: multipart/form-data` with exactly one file field named
`file`. The server streams the file to disk and ignores the client
`Content-Type` and original path.

Allowed source types, detected from magic bytes:

- WAV (`RIFF` .... `WAVE`)
- FLAC (`fLaC`)
- MP3 (`ID3`, or an MPEG frame sync)

The largest accepted file is 100 MiB (`AUDIO_UPLOAD_MAX_BYTES`, default
`104857600`). A larger file returns `413` `PAYLOAD_TOO_LARGE`.

`sourceFileName` is the sanitized original basename only (max 255 characters).
The stored path uses UUIDs, never the client filename. API responses never
include `storageKey` or a filesystem path.

A successful upload returns `201` with `status: "uploaded"` and
`isActive: false`. Track `status` is unchanged.

### Re-upload

If the track already has an asset in `uploaded`, `processing`, or `ready`,
`POST` returns `409` `CONFLICT` with message
`"Track already has an audio asset"`. A `failed` asset does not block a new
upload.

To replace a file, `DELETE` the existing asset, then upload again. There is
no silent overwrite.

`DELETE /api/v1/admin/tracks/:id` still returns `409` while the track has
audio assets (`"Track cannot be deleted while it still has audio assets"`).
Delete the assets first.

## List and delete

`GET` returns `{ "success": true, "data": [ ... ] }` with the same object
shape as the upload response, ordered by `createdAt` descending then `id`
descending. A track with no assets returns `data: []`. A missing track
returns `404` `"Track not found"`.

`DELETE` returns `204` with an empty body. A missing track, missing asset, or
asset that belongs to a different track returns `404`. Deleting an asset
whose status is `processing` returns `409` `"Audio asset is processing"`.

## Storage

Source files are stored on local disk under `AUDIO_STORAGE_DIR` (default
`var/audio`, relative to the backend working directory). Permanent keys are
`originals/<trackId>/<assetId>`. Temp files go in `<AUDIO_STORAGE_DIR>/tmp/`
and are removed after success or failure.

`backend/var/` is gitignored. Mount a volume at that path in production so
uploads survive container replacement. Object storage is a later slice.

## Auth errors

Same as other admin routes:

- No or invalid session → `401` `INVALID_SESSION`
- Listener or demoted admin → `403` `FORBIDDEN`
- Rate limit → `429` `RATE_LIMITED` with `Retry-After`
