/**
 * signed.ts — HMAC-SHA-256 signed URLs.
 *
 * The signed payload is:  METHOD:key:expires
 * Query params added:     ?X-Expires=<unix>&X-Signature=<hex>
 *
 * Uses the Web Crypto API (built into Deno) — no external deps.
 */

import { config } from './config.ts';

async function hmac(message: string): Promise<string> {
    const key = await crypto.subtle.importKey(
        'raw',
        new TextEncoder().encode(config.secret),
        { name: 'HMAC', hash: 'SHA-256' },
        false,
        ['sign'],
    );
    const sig = await crypto.subtle.sign(
        'HMAC',
        key,
        new TextEncoder().encode(message),
    );
    return Array.from(new Uint8Array(sig))
        .map((b) => b.toString(16).padStart(2, '0'))
        .join('');
}

export async function generateSignedUrl(
    baseUrl: string,
    key: string,
    ttl = config.signedUrlTtlSecs,
): Promise<string> {
    const expires = Math.floor(Date.now() / 1000) + ttl;
    const payload = `${key}:${expires}`;
    const signature = await hmac(payload);

    const url = new URL(baseUrl);
    url.searchParams.set('X-Expires', String(expires));
    url.searchParams.set('X-Signature', signature);

    return url.toString();
}

export async function verifySignedRequest(
    key: string,
    method: string,
    params: URLSearchParams,
): Promise<boolean> {
    const expires = params.get('X-Expires');
    const signature = params.get('X-Signature');
    if (!expires || !signature) return false;

    if (parseInt(expires) < Math.floor(Date.now() / 1000)) return false;

    const payload = `${method.toUpperCase()}:${key}:${expires}`;
    const expected = await hmac(payload);

    // Constant-time comparison
    if (expected.length !== signature.length) return false;
    let diff = 0;
    for (let i = 0; i < expected.length; i++) {
        diff |= expected.charCodeAt(i) ^ signature.charCodeAt(i);
    }

    return diff === 0;
}
