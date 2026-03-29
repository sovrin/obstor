/**
 * storage.ts — blob store on the local filesystem + LMDB metadata index.
 *
 * PUT flow:
 *   1. Collect stream + compute SHA-256 content hash
 *   2. Check hash index — if known, return the canonical object (no write)
 *   3. Otherwise write blob to disk and upsert metadata + hash index
 *
 * GET flow (hot path):
 *   1. getObjectMeta() — sync, memory-mapped
 *   2. readFileSync()  — blob from disk
 *
 * Blobs: <storageRoot>/blobs/<2>/<2>/<sha256-of-key>
 */

import { mkdirSync, writeFileSync, readFileSync, unlinkSync } from 'node:fs';
import { join, dirname } from 'node:path';

import { config } from './config.ts';
import {
    upsertObject,
    getObjectMeta,
    getCanonicalKey,
    removeObjectMeta,
    listObjectMetas,
    type ObjectMeta,
    type ListResult,
} from './db.ts';

// ── helpers ───────────────────────────────────────────────────────────────────

export function sanitise(key: string): string {
    return key.replace(/\.\.[/\\]/g, '').replace(/^[/\\]+/, '');
}

async function keyToDiskPath(key: string): Promise<string> {
    const buf = await crypto.subtle.digest(
        'SHA-256',
        new TextEncoder().encode(key),
    );
    const hex = Array.from(new Uint8Array(buf))
        .map((b) => b.toString(16).padStart(2, '0'))
        .join('');
    return join(
        config.storageRoot,
        'blobs',
        hex.slice(0, 2),
        hex.slice(2, 4),
        hex,
    );
}

async function sha256hex(data: Uint8Array): Promise<string> {
    const buf = await crypto.subtle.digest('SHA-256', data);
    return Array.from(new Uint8Array(buf))
        .map((b) => b.toString(16).padStart(2, '0'))
        .join('');
}

async function collect(body: ReadableStream<Uint8Array>): Promise<Uint8Array> {
    const chunks: Uint8Array[] = [];
    for await (const chunk of body) chunks.push(chunk);
    const out = new Uint8Array(chunks.reduce((a, c) => a + c.length, 0));
    let offset = 0;
    for (const chunk of chunks) {
        out.set(chunk, offset);
        offset += chunk.length;
    }
    return out;
}

// ── public API ────────────────────────────────────────────────────────────────

export type PutResult = {
    key: string;
    size: number;
    etag: string;
    duplicate: boolean; // true when the content already existed
};

export async function putObject(
    key: string,
    body: ReadableStream<Uint8Array>,
    contentType = 'application/octet-stream',
): Promise<PutResult> {
    key = sanitise(key);
    const data = await collect(body);
    const contentHash = await sha256hex(data);
    const etag = `"${contentHash}"`;

    // ── deduplication check ──────────────────────────────────────────────────
    const canonicalKey = getCanonicalKey(contentHash);
    if (canonicalKey !== null) {
        const existing = getObjectMeta(canonicalKey)!;
        return {
            key: canonicalKey,
            size: existing.size,
            etag: existing.etag,
            duplicate: true,
        };
    }

    // ── new object ───────────────────────────────────────────────────────────
    const diskPath = await keyToDiskPath(key);
    mkdirSync(dirname(diskPath), { recursive: true });
    writeFileSync(diskPath, data);

    const now = new Date().toISOString();
    await upsertObject({
        key,
        diskPath,
        contentType,
        size: data.byteLength,
        etag,
        contentHash,
        createdAt: now,
        updatedAt: now,
    });

    return { key, size: data.byteLength, etag, duplicate: false };
}

export function getObject(
    key: string,
): { data: Uint8Array; meta: Omit<ObjectMeta, 'diskPath'> } | null {
    key = sanitise(key);
    const meta = getObjectMeta(key);
    if (!meta) return null;

    let data: Uint8Array;
    try {
        data = readFileSync(meta.diskPath);
    } catch {
        return null;
    }

    const { diskPath: _, ...pub } = meta;
    return { data, meta: pub };
}

export async function deleteObject(key: string): Promise<boolean> {
    key = sanitise(key);
    const meta = getObjectMeta(key);
    if (!meta) return false;
    try {
        unlinkSync(meta.diskPath);
    } catch {
        /* already gone */
    }
    await removeObjectMeta(key);
    return true;
}

export function listObjects(
    prefix = '',
    opts: { limit?: number; cursor?: string } = {},
): ListResult {
    return listObjectMetas(prefix, opts);
}
