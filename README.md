# objstore

Minimal Deno object storage service backed by the local filesystem.

- **Blobs** — stored on disk, sharded by SHA-256 of key
- **Metadata** — LMDB (memory-mapped reads, async writes, native prefix iteration)
- **Deduplication** — content-hash index; identical content returns the canonical key instantly, no disk write
- **Auth** — external Bearer token, internal Bearer token, or HMAC-SHA-256 signed URLs
- **Auto-keys** — `PUT /objects/` assigns a ULID (time-sortable, URL-safe)
- **No framework** — `Deno.serve` only, zero npm dependencies in application code

## Requirements

Deno 2.x

## Run

```bash
SECRET=mysecret \
INTERNAL_SECRET=svc-token \
STORAGE_ROOT=./data \
deno task start
```

Dev mode (restarts on file change):

```bash
deno task dev
```

## Environment variables

| Variable          | Default                   | Description                                         |
| ----------------- | ------------------------- | --------------------------------------------------- |
| `PORT`            | `3000`                    | HTTP port                                           |
| `STORAGE_ROOT`    | `./data`                  | Root directory for blobs and LMDB index             |
| `SECRET`          | `change-me-in-production` | Master secret for external clients                  |
| `INTERNAL_SECRET` | _(empty — disabled)_      | Secret for internal services (bypasses signed URLs) |
| `SIGNED_TTL`      | `3600`                    | Default signed URL TTL in seconds                   |

## Authentication

Every request must be authenticated by one of three mechanisms:

| Mechanism       | Header                                        | Who uses it                             |
| --------------- | --------------------------------------------- | --------------------------------------- |
| External secret | `Authorization: Bearer <SECRET>`              | External clients, admin tooling         |
| Internal secret | `Authorization: Bearer <INTERNAL_SECRET>`     | Internal services (sidecars, workers)   |
| Signed URL      | `?X-Expires=...&X-Signature=...` query params | Time-limited public or delegated access |

Only the external or internal secret can mint new signed URLs — a signed URL cannot be used to generate another signed URL.

## API

### `PUT /objects/` — upload with auto-generated key

Assigns a [ULID](https://github.com/ulid/spec) as the key (lexicographically sortable by creation time).

```bash
curl -X PUT http://localhost:3000/objects/ \
  -H "Authorization: Bearer mysecret" \
  -H "Content-Type: image/png" \
  --data-binary @photo.png
```

```json
{
    "key": "01JQWXYZ...",
    "size": 204800,
    "etag": "\"a3f2...\"",
    "duplicate": false
}
```

### `PUT /objects/:key` — upload with explicit key

```bash
curl -X PUT http://localhost:3000/objects/reports/q3.pdf \
  -H "Authorization: Bearer mysecret" \
  -H "Content-Type: application/pdf" \
  --data-binary @q3.pdf
```

```json
{
    "key": "reports/q3.pdf",
    "size": 51200,
    "etag": "\"9c3b...\"",
    "duplicate": false
}
```

**Deduplication:** if the uploaded content is identical to any previously stored object (regardless of key), the server skips the write and returns the canonical (first-seen) key with `"duplicate": true` and HTTP 200. A new upload returns HTTP 201.

```bash
# Upload the same file again — no disk write, canonical key returned
curl -X PUT http://localhost:3000/objects/ \
  -H "Authorization: Bearer mysecret" \
  --data-binary @photo.png
```

```json
{
    "key": "01JQWXYZ...",
    "size": 204800,
    "etag": "\"a3f2...\"",
    "duplicate": true
}
```

### `GET /objects/:key` — download object

```bash
curl http://localhost:3000/objects/reports/q3.pdf \
  -H "Authorization: Bearer mysecret" \
  -o q3.pdf
```

Supports conditional GET via `If-None-Match` — returns `304 Not Modified` when the ETag matches.

```bash
curl http://localhost:3000/objects/reports/q3.pdf \
  -H "Authorization: Bearer mysecret" \
  -H 'If-None-Match: "9c3b..."'
# → HTTP 304
```

Internal services use their own secret directly — no signed URL required:

```bash
curl http://localhost:3000/objects/reports/q3.pdf \
  -H "Authorization: Bearer svc-token"
```

### `DELETE /objects/:key` — delete object

```bash
curl -X DELETE http://localhost:3000/objects/reports/q3.pdf \
  -H "Authorization: Bearer mysecret"
```

```json
{ "deleted": "reports/q3.pdf" }
```

### `GET /objects?prefix=&limit=&cursor=` — list objects

```bash
# List all objects
curl "http://localhost:3000/objects" \
  -H "Authorization: Bearer mysecret"

# Filter by prefix
curl "http://localhost:3000/objects?prefix=reports/" \
  -H "Authorization: Bearer mysecret"

# Paginate
curl "http://localhost:3000/objects?limit=100" \
  -H "Authorization: Bearer mysecret"
```

```json
{
    "objects": [
        {
            "key": "reports/q3.pdf",
            "contentType": "application/pdf",
            "size": 51200,
            "etag": "\"9c3b...\"",
            "contentHash": "9c3b...",
            "createdAt": "2026-01-15T10:00:00.000Z",
            "updatedAt": "2026-01-15T10:00:00.000Z"
        }
    ],
    "nextCursor": null
}
```

Pass `cursor=<nextCursor>` to fetch the next page. `nextCursor` is `null` when there are no more results.

### `POST /sign/:key?ttl=60` — generate signed URL

Requires external or internal secret. Signed URLs can be handed to third parties for time-limited, unauthenticated access.

```bash
curl -X POST "http://localhost:3000/sign/reports/q3.pdf?ttl=300" \
  -H "Authorization: Bearer mysecret"
```

```json
{
    "url": "http://localhost:3000/objects/reports/q3.pdf?X-Expires=1774800000&X-Signature=...",
    "expiresIn": 300
}
```

```bash
# Use the signed URL directly — no Authorization header needed
curl "http://localhost:3000/objects/reports/q3.pdf?X-Expires=...&X-Signature=..."
```

## Data layout

```
data/
  _index/           LMDB environment
    objects         sub-db: key → ObjectMeta (msgpack)
    hashes          sub-db: contentHash → canonical key (deduplication index)
  blobs/
    ab/
      cd/
        abcd<sha256-of-key>   blob file (no extension)
```

## Architecture

```
src/
  config.ts   environment variables
  ulid.ts     zero-dependency ULID generation (time-sortable auto-keys)
  db.ts       LMDB metadata index — two sub-dbs, atomic transactions
  storage.ts  blob I/O + deduplication logic + db glue
  signed.ts   HMAC-SHA-256 signed URL generation and verification
  server.ts   Deno.serve HTTP router — no framework
```
