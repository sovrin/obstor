export const config = {
    port: parseInt(Deno.env.get('PORT') ?? '3000'),
    internalPort: parseInt(Deno.env.get('INTERNAL_PORT') ?? '3001'),
    storageRoot: Deno.env.get('STORAGE_ROOT') ?? './data',
    secret: Deno.env.get('SECRET') ?? 'change-me-in-production',
    internalSecret: Deno.env.get('INTERNAL_SECRET') ?? '',
    signedUrlTtlSecs: parseInt(Deno.env.get('SIGNED_TTL') ?? '3600'),
};
