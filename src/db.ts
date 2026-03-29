/**
 * db.ts — Metadata index backed by LMDB with two named sub-databases:
 *
 *   "objects"  key → ObjectMeta       primary records, prefix-scannable
 *   "hashes"   contentHash → key      deduplication index (hash → canonical key)
 *
 * Read path:  sync + memory-mapped (getObjectMeta, getCanonicalKey, listObjectMetas)
 * Write path: async, LMDB-batched    (upsertObject, removeObjectMeta)
 */

import { open, type RootDatabase, type Database } from 'lmdb';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';

import { config } from './config.ts';

export type ObjectMeta = {
    key: string;
    diskPath: string;
    contentType: string;
    size: number;
    etag: string; // SHA-256 hex wrapped in quotes: "\"abc123\""
    contentHash: string; // raw SHA-256 hex (used for deduplication)
    createdAt: string;
    updatedAt: string;
};

export type ListResult = {
    objects: Omit<ObjectMeta, 'diskPath'>[];
    nextCursor: string | null;
};

let env: RootDatabase<ObjectMeta, string>;
let objects: Database<ObjectMeta, string>;
let hashes: Database<string, string>; // contentHash → canonical key

export function openDb(): void {
    mkdirSync(config.storageRoot, { recursive: true });

    env = open<ObjectMeta, string>({
        path: join(config.storageRoot, '_index'),
        encoding: 'msgpack',
    });

    objects = env.openDB<ObjectMeta, string>('objects', {
        encoding: 'msgpack',
    });
    hashes = env.openDB<string, string>('hashes', { encoding: 'msgpack' });
}

// ── deduplication ─────────────────────────────────────────────────────────────

/** Returns the canonical key for a content hash, or null if not seen before. */
export function getCanonicalKey(contentHash: string): string | null {
    return hashes.get(contentHash) ?? null;
}

// ── writes ────────────────────────────────────────────────────────────────────

export async function upsertObject(meta: ObjectMeta): Promise<void> {
    const existing = objects.get(meta.key);
    const record: ObjectMeta = {
        ...meta,
        createdAt: existing?.createdAt ?? meta.createdAt,
    };

    await env.transaction(() => {
        objects.put(meta.key, record);
        // Only register the hash → canonical key mapping if not already present
        if (!hashes.get(meta.contentHash)) {
            hashes.put(meta.contentHash, meta.key);
        }
    });
}

export async function removeObjectMeta(key: string): Promise<void> {
    const meta = objects.get(key);
    if (!meta) return;

    await env.transaction(() => {
        objects.remove(key);
        // Only remove the hash index if this key IS the canonical one
        const canonicalKey = hashes.get(meta.contentHash);
        if (canonicalKey === key) {
            hashes.remove(meta.contentHash);
        }
    });
}

// ── reads ─────────────────────────────────────────────────────────────────────

export function getObjectMeta(key: string): ObjectMeta | null {
    return objects.get(key) ?? null;
}

export function listObjectMetas(
    prefix = '',
    { limit = 1000, cursor }: { limit?: number; cursor?: string } = {},
): ListResult {
    const start = cursor ?? prefix;
    const end = prefix + '\uffff';

    const range = objects.getRange({
        start,
        end,
        limit: limit + (cursor ? 1 : 0),
    });

    const result: Omit<ObjectMeta, 'diskPath'>[] = [];
    for (const { key, value } of range) {
        if (cursor && key === cursor) continue;
        if (result.length >= limit) break;
        const { diskPath: _, ...pub } = value;
        result.push(pub);
    }

    return {
        objects: result,
        nextCursor:
            result.length === limit ? result[result.length - 1].key : null,
    };
}
