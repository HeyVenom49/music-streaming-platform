# Catalog API

Public read-only endpoints under `/api/v1` for browsing artists, albums,
published tracks, and genres. No Bearer token or cookie is required.

All successful responses return status `200`, `Cache-Control: public, max-age=60`,
and `{ "success": true, "data": ... }`.

## Endpoints

| Method | Path                   | Returns                                |
| ------ | ---------------------- | -------------------------------------- |
| `GET`  | `/api/v1/artists`      | Page of artists                        |
| `GET`  | `/api/v1/artists/:id`  | One artist                             |
| `GET`  | `/api/v1/albums`       | Page of albums                         |
| `GET`  | `/api/v1/albums/:id`   | One album with its published tracks    |
| `GET`  | `/api/v1/tracks`       | Page of published tracks               |
| `GET`  | `/api/v1/tracks/:id`   | One published track                    |
| `GET`  | `/api/v1/genres`       | Every genre, ordered by name then id   |
| `GET`  | `/api/v1/genres/:slug` | One genre (exact, case-sensitive slug) |

Path `:id` parameters must be UUIDs. Genre `:slug` parameters are 1–120
characters. Malformed parameters or queries return `400` `VALIDATION_ERROR`.

## Visibility rules

- Only tracks with status `published` are visible.
- `draft`, `processing`, and `unavailable` tracks return `404` `NOT_FOUND` with
  message `Track not found`—identical to a missing id—and are omitted from track
  lists and album details.
- Artists and albums have no publish status; a row is returned whenever it
  exists, even if it has no published tracks yet.
- Timestamps, track `status`, and audio assets are never returned.

## Pagination and filters

List endpoints (`/artists`, `/albums`, `/tracks`) accept:

- `limit`: integer, default `20`, range `1`–`50`
- `offset`: integer, default `0`, range `0`–`10000`

Unknown query keys, non-integers, or repeated keys return `400`.

Page envelope:

```json
{
  "success": true,
  "data": {
    "items": [],
    "limit": 20,
    "offset": 0,
    "hasMore": false
  }
}
```

Sort order (with `id` ascending as tie-breaker):

- Artists: `name` ascending, then `id`
- Albums: `title` ascending, then `id`
- Tracks: `title` ascending, then `id`
- Album detail `tracks`: `discNumber` ascending, `trackNumber` ascending with
  nulls last, `title` ascending, then `id`

Optional exact-match filters (an unknown valid value returns an empty page):

- `GET /api/v1/albums?artistId=<uuid>` — albums where this artist is the primary
  artist (featured appearances excluded).
- `GET /api/v1/tracks?albumId=<uuid>` — published tracks on that album.
- `GET /api/v1/tracks?artistId=<uuid>` — published tracks linked to that artist
  in either `primary` or `featured` role.
- `GET /api/v1/tracks?genre=<slug>` — published tracks linked to that genre.

`/api/v1/tracks` accepts at most one of `albumId`, `artistId`, and `genre`;
sending more than one returns `400`.

## Resource shapes

- **Artist:** `{ id, name, bio, imageUrl }`
- **Album:** `{ id, title, description, coverImageUrl, albumType, releaseDate, primaryArtist: { id, name } }`
  (`GET /albums/:id` adds `tracks: Track[]`)
- **Track:** `{ id, title, durationMs, discNumber, trackNumber, isExplicit, album: { id, title } | null, artists: [{ id, name, role }], genres: [{ id, name, slug }] }`
  (artists ordered `primary` first, then `featured` by name and id; genres by name and id)
- **Genre:** `{ id, name, slug, description }`

## Rate limiting

- **Public reads:** all `/api/v1` catalog read endpoints share one per-IP rate
  limiter (`catalog-ip`) with a 60-second window and a configurable max via
  `RATE_LIMIT_CATALOG_MAX` (default `120`).
- **Admin endpoints:** all `/api/v1/admin/*` endpoints share one per-admin rate
  limiter (`admin-catalog-user`) with a 60-second window and a configurable max
  via `RATE_LIMIT_ADMIN_CATALOG_MAX` (default `120`). It runs after
  authentication and role checks so unauthenticated `401` and listener `403`
  responses never spend quota.

Exceeding either limit returns `429` `RATE_LIMITED` with a `Retry-After` header.

## Admin API (`/api/v1/admin`)

### Roles and access control

Every user has a `role` column (`listener` or `admin`), returned on auth
responses (`/api/v1/auth/register`, `/login`, `/me`). Self-registration always
assigns `listener` and rejects any client-supplied `role` field.

To promote an initial admin account directly in PostgreSQL:

```sql
UPDATE users SET role = 'admin' WHERE email = 'admin@example.com';
```

Every `/api/v1/admin/*` route requires `Authorization: Bearer <accessToken>`
and performs a live role check against PostgreSQL:

- Missing or invalid token/session → `401` `INVALID_SESSION`
- Authenticated `listener` (or recently demoted admin) → `403` `FORBIDDEN`
  immediately, without waiting for access-token expiry

All `/api/v1/admin/*` responses set `Cache-Control: no-store` and cap JSON
request bodies at `64kb`.

### Admin endpoints

| Method   | Path                              | Status | Description                                                               |
| -------- | --------------------------------- | ------ | ------------------------------------------------------------------------- |
| `POST`   | `/api/v1/admin/artists`           | `201`  | Create artist                                                             |
| `PATCH`  | `/api/v1/admin/artists/:id`       | `200`  | Update artist                                                             |
| `DELETE` | `/api/v1/admin/artists/:id`       | `204`  | Delete artist (blocked if referenced by albums or tracks)                 |
| `POST`   | `/api/v1/admin/albums`            | `201`  | Create album                                                              |
| `PATCH`  | `/api/v1/admin/albums/:id`        | `200`  | Update album                                                              |
| `DELETE` | `/api/v1/admin/albums/:id`        | `204`  | Delete album (blocked if it still has tracks)                             |
| `GET`    | `/api/v1/admin/tracks`            | `200`  | Page of tracks across all statuses (optional `?status=` + public filters) |
| `GET`    | `/api/v1/admin/tracks/:id`        | `200`  | One track of any status, including `status`                               |
| `POST`   | `/api/v1/admin/tracks`            | `201`  | Create track (always starts `draft`, links artists & genres atomically)   |
| `PATCH`  | `/api/v1/admin/tracks/:id`        | `200`  | Update track metadata and/or replace `artists` / `genres` atomically      |
| `PATCH`  | `/api/v1/admin/tracks/:id/status` | `200`  | Transition track `status`                                                 |
| `DELETE` | `/api/v1/admin/tracks/:id`        | `204`  | Delete track (blocked if it still has audio assets)                       |
| `POST`   | `/api/v1/admin/genres`            | `201`  | Create genre (`slug` lowercase kebab-case)                                |
| `PATCH`  | `/api/v1/admin/genres/:id`        | `200`  | Update genre                                                              |
| `DELETE` | `/api/v1/admin/genres/:id`        | `204`  | Delete genre (cascades `track_genres` links)                              |

All `PATCH` endpoints reject empty `{}` bodies and unknown keys with `400`
`VALIDATION_ERROR`. URL fields (`imageUrl`, `coverImageUrl`) allow `http:` and
`https:` only. `releaseDate` must be a real `YYYY-MM-DD` calendar date.

### Track status transitions

Tracks are always created in `draft` status and transition via
`PATCH /api/v1/admin/tracks/:id/status`:

- `draft` → `processing`, `published`, `unavailable`
- `processing` → `published`, `draft`, `unavailable`
- `published` → `unavailable`, `draft`
- `unavailable` → `draft`, `published`

Setting a track to its current status is an idempotent `200` no-op. Disallowed
transitions (such as `published → processing` or `unavailable → processing`)
return `409` `CONFLICT`. A transition to `published` from any other status
succeeds only when the track has an audio asset with `isActive: true` and
`status: "ready"`. Otherwise the response is `409` `"Track has no ready audio
asset"`. Publishing a track makes it immediately visible on public
`/api/v1/tracks` and `/api/v1/albums/:id`; moving it out of `published` hides
it again immediately. Existing published tracks that have no ready asset stay
published until an admin changes status or tries to publish again.

### Conflict (`409 CONFLICT`) responses

- Duplicate genre `slug` on create or update
- Duplicate `(albumId, discNumber, trackNumber)` on track create or update
- Disallowed track status transition
- Publishing a track that has no active ready audio asset
  (`"Track has no ready audio asset"`)
- Deleting the active ready audio asset of a published track
  (`"Unpublish the track before deleting its audio"`)
- Deleting an artist referenced by albums or tracks, an album that still has
  tracks, or a track that still has audio assets
