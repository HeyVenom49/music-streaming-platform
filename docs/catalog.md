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

All catalog endpoints share one per-IP rate limiter (`catalog-ip`) with a
60-second window and a configurable max via `RATE_LIMIT_CATALOG_MAX` (default
`120`). Exceeding the limit returns `429` `RATE_LIMITED` with a `Retry-After`
header.
