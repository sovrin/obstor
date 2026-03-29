/**
 * server.ts — HTTP API using Deno.serve.
 *
 * Routes:
 *   PUT    /objects/          auto-key upload (ULID generated)
 *   PUT    /objects/<key>     explicit-key upload
 *   GET    /objects/<key>     download object
 *   DELETE /objects/<key>     delete object
 *   GET    /objects?prefix=&limit=&cursor=   list (paginated)
 *   POST   /sign/<key>?method=&ttl=          generate signed URL
 *
 * Auth (any one of):
 *   - Authorization: Bearer <SECRET>           external clients
 *   - Authorization: Bearer <INTERNAL_SECRET>  internal services (skips signed URL requirement)
 *   - Valid signed URL query params            time-limited public access
 */

import { config } from './config.ts';
import { openDb } from './db.ts';
import { generateSignedUrl, verifySignedRequest } from './signed.ts';
import { deleteObject, getObject, listObjects, putObject } from './storage.ts';
import { ulid } from './ulid.ts';

// ── auth ──────────────────────────────────────────────────────────────────────

type AuthResult = 'external' | 'internal' | 'signed' | null;

async function authenticate(req: Request, key: string): Promise<AuthResult> {
    const bearer = req.headers.get('authorization')?.replace(/^Bearer\s+/, '');

    if (bearer && bearer === config.secret) return 'external';

    if (bearer && config.internalSecret && bearer === config.internalSecret) {
        return 'internal';
    }

    if (
        await verifySignedRequest(
            key,
            req.method,
            new URL(req.url).searchParams,
        )
    )
        return 'signed';

    return null;
}

function json(data: unknown, status = 200): Response {
    return new Response(JSON.stringify(data), {
        status,
        headers: { 'Content-Type': 'application/json' },
    });
}

function unauthorised(): Response {
    return json({ error: 'Unauthorised' }, 401);
}

// ── router ────────────────────────────────────────────────────────────────────

async function handle(req: Request): Promise<Response> {
    const url = new URL(req.url);
    const { pathname } = url;

    // ── PUT /objects/  (auto-key, ULID) ───────────────────────────────────────
    if (req.method === 'PUT' && pathname === '/objects/') {
        if (!(await authenticate(req, ''))) return unauthorised();
        if (!req.body) return json({ error: 'Empty body' }, 400);

        const key = ulid();
        const result = await putObject(
            key,
            req.body,
            req.headers.get('content-type') ?? undefined,
        );
        const status = result.duplicate ? 200 : 201;
        return json(result, status);
    }

    // ── PUT /objects/<key>  (explicit key) ────────────────────────────────────
    if (req.method === 'PUT' && pathname.startsWith('/objects/')) {
        const key = pathname.slice('/objects/'.length);
        if (!(await authenticate(req, key))) return unauthorised();
        if (!req.body) return json({ error: 'Empty body' }, 400);

        const result = await putObject(
            key,
            req.body,
            req.headers.get('content-type') ?? undefined,
        );
        const status = result.duplicate ? 200 : 201;
        return json(result, status);
    }

    // ── GET /objects  (list) ──────────────────────────────────────────────────
    if (req.method === 'GET' && pathname === '/objects') {
        if (!(await authenticate(req, ''))) return unauthorised();

        const prefix = url.searchParams.get('prefix') ?? '';
        const limit = Math.min(
            parseInt(url.searchParams.get('limit') ?? '1000'),
            1000,
        );
        const cursor = url.searchParams.get('cursor') ?? undefined;
        return json(listObjects(prefix, { limit, cursor }));
    }

    // ── GET /objects/<key> ────────────────────────────────────────────────────
    if (req.method === 'GET' && pathname.startsWith('/objects/')) {
        const key = pathname.slice('/objects/'.length);
        if (!(await authenticate(req, key))) return unauthorised();

        const obj = getObject(key);
        if (!obj) return json({ error: 'Not found' }, 404);

        if (req.headers.get('if-none-match') === obj.meta.etag) {
            return new Response(null, { status: 304 });
        }

        return new Response(obj.data, {
            headers: {
                'Content-Type': obj.meta.contentType,
                'Content-Length': String(obj.meta.size),
                ETag: obj.meta.etag,
            },
        });
    }

    // ── DELETE /objects/<key> ─────────────────────────────────────────────────
    if (req.method === 'DELETE' && pathname.startsWith('/objects/')) {
        const key = pathname.slice('/objects/'.length);
        if (!(await authenticate(req, key))) return unauthorised();

        const deleted = await deleteObject(key);
        if (!deleted) return json({ error: 'Not found' }, 404);
        return json({ deleted: key });
    }

    // ── POST /sign/<key> ─────────────────────────────────────────────────────
    if (req.method === 'POST' && pathname.startsWith('/sign/')) {
        const key = pathname.slice('/sign/'.length);
        const auth = await authenticate(req, key);
        // Only external or internal secrets can mint signed URLs — not signed URLs themselves
        if (auth !== 'external' && auth !== 'internal') return unauthorised();

        const ttl = parseInt(
            url.searchParams.get('ttl') ?? String(config.signedUrlTtlSecs),
        );
        const base = `${url.protocol}//${url.host}/objects/${key}`;
        const signed = await generateSignedUrl(base, key, ttl);
        return json({ url: signed, expiresIn: ttl });
    }

    return json({ error: 'Not found' }, 404);
}

// ── boot ──────────────────────────────────────────────────────────────────────

openDb();

Deno.serve({ port: config.port }, (req) =>
    handle(req).catch((err) => {
        console.error(err);
        return new Response(
            JSON.stringify({ error: 'Internal server error' }),
            {
                status: 500,
                headers: { 'Content-Type': 'application/json' },
            },
        );
    }),
);

console.log(`objstore listening on :${config.port}`);
console.log(`storage root: ${config.storageRoot}`);
