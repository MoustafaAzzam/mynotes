# ADR-0002: JWT verification with Supabase asymmetric signing keys (JWKS)

- **Status**: Accepted (2026-12-02)
- **Context**: Art. IV.4 requires verification of signature, issuer, audience, expiry and
  claims, with key rotation support. The API must never trust a client-supplied user id
  (Art. III.4).
- **Decision**:
  - Use Supabase asymmetric signing keys (ES256). PyJWT `PyJWKClient` fetches
    `/auth/v1/.well-known/jwks.json`, caches it for 10 minutes, and refetches once on an unknown
    `kid`.
  - Verify: `alg ∈ {ES256, RS256}`, `iss = {SUPABASE_URL}/auth/v1`, `aud = authenticated`,
    `exp` (30 s leeway), `sub` present, `role = authenticated`.
  - The identity is `sub`. Users with a pending account deletion are rejected.
- **Consequences**:
  - (+) No shared JWT secret in the API; rotation works.
  - (−) The hosted project must be migrated to asymmetric keys, and local dev needs a generated
    signing key.
- **Alternatives rejected**:
  - The HS256 shared secret.
  - Calling `/auth/v1/user` on every request: adds latency and a hard runtime dependency.
