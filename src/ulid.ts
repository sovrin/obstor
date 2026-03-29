/**
 * ulid.ts — Zero-dependency ULID generation.
 *
 * A ULID is a 26-character, URL-safe, lexicographically sortable identifier:
 *   - 10 chars: millisecond timestamp  (time-ordered)
 *   - 16 chars: cryptographic random
 *
 * Format: ttttttttttrrrrrrrrrrrrrrrrr
 * Alphabet: Crockford Base32 (no I, L, O, U to avoid ambiguity)
 */

const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
const ALPHABET_LEN = ALPHABET.length; // 32

function encodeTime(ms: number): string {
    let str = '';
    for (let i = 9; i >= 0; i--) {
        str = ALPHABET[ms % ALPHABET_LEN] + str;
        ms = Math.floor(ms / ALPHABET_LEN);
    }
    return str;
}

function encodeRandom(): string {
    // 16 chars × 5 bits = 80 bits of randomness
    // We need ceil(80/8) = 10 random bytes, then map to 16 base32 chars
    const bytes = crypto.getRandomValues(new Uint8Array(10));
    let bits = 0n;
    for (const b of bytes) bits = (bits << 8n) | BigInt(b);

    let str = '';
    for (let i = 0; i < 16; i++) {
        str = ALPHABET[Number(bits % 32n)] + str;
        bits >>= 5n;
    }
    return str;
}

export function ulid(): string {
    return encodeTime(Date.now()) + encodeRandom();
}
