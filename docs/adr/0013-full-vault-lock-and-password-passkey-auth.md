# ADR-0013: Full Vault Lock Gate, Argon2id Password Login & Cryptographic WebAuthn Passkeys

- **Status:** Accepted (Amends [ADR-0002](0002-three-zone-security-model.md) and [ADR-0011](0011-subdomain-edge-and-auth.md))
- **Date:** 2026-12-06
- **Deciders:** Aditya Himawan

## Context
[ADR-0002](0002-three-zone-security-model.md) and [ADR-0011](0011-subdomain-edge-and-auth.md) originally envisioned a dual-mode subdomain serving an unauthenticated Public Garden alongside an authenticated Owner Portal, with OAuth as secondary auth fallback.

During the v2 `/grill-with-docs` review for production deployment at `https://notes.adityahimaone.space`, the owner tightened the threat model:
1. **Zero Public Exposure by Default:** The live portal on `https://notes.adityahimaone.space` must behave as a strictly private, single-owner personal vault behind a **Full Vault Lock Gate**. Unauthenticated visitors must not see notes, tree hierarchy, graph metadata, canvases, search results, sync devices, SSE streams, or OpenGraph title/description snippets.
2. **Self-Contained Zero-External-Dependency Auth:** Rather than relying on third-party OAuth providers (GitHub/Google) or dev-only bootstrap tokens, authentication must be 100% self-contained inside `braind` using **Argon2id password authentication** paired with **real cryptographic multi-device WebAuthn Passkeys** (`webauthn-rs`).
3. **Seamless Biometric Upgrade Path:** Password login must remain available as a reliable fallback (for recovery or borrowed browsers), while prompting the owner on first login for 1-click enrollment of hardware/platform biometric Passkeys (Touch ID, Face ID, Windows Hello, Android Biometric).

## Decision

### 1. Full Vault Lock Gate (`https://notes.adityahimaone.space`)
All unauthenticated traffic to the public web plane hits a strict **Full Vault Lock Gate**:
- **UI Presentation:** Unauthenticated requests to `/` (and SPA client routes) render **only** the dithered **Lock Screen** (`brain-web`). No sidebar, no tree counts, no graph nodes, and no note previews are rendered or fetched.
- **Content & Telemetry APIs (`401 Unauthorized`):** Every content and operational endpoint enforces owner session authentication before executing any SQLite query:
  - `GET /api/notes`, `GET /api/notes/:slug`, `GET /api/tree`, `GET /api/graph`, `GET /api/canvases`, `GET /api/canvases/:slug`, `GET /api/search`, `GET /api/events`, `GET /api/devices`, and `GET /api/assets/*` MUST return `401 Unauthorized` with `{"error":"authentication_required"}` when unauthenticated.
- **Owner Studio Stealth (`404 Not Found`):** All `/api/studio/*` endpoints continue to return `404 Not Found` when unauthenticated so studio routes cannot be enumerated.
- **Health Endpoint Minimization:** `GET /api/health` returns only `{ "status", "version", "locked": true }` when unauthenticated—omitting note counts, vault paths, or private telemetry.
- **Zero-Leak SSR (`/n/:slug`):** When unauthenticated, `GET /n/:slug` serves bare `index.html` **without** injecting any note `<title>`, OpenGraph `<meta>` tags, or `<article id="ssr-note">` markup, allowing the React Lock Screen to mount with zero metadata leakage. When authenticated, `braind` injects note HTML normally and attaches `Cache-Control: private, no-store, max-age=0` and `Vary: Cookie`.
- **Three-Zone Model Preserved Internally:** `vault-only` remains hard-blocked from indexing, sync, Jev, MCP, and Web. The `zone: public` (`publish: true`) frontmatter attribute is retained in the domain model and SQLite schema for future selective sharing, but the **Full Vault Lock Gate** supersedes unauthenticated serving on the public web plane.

### 2. Argon2id Password Authentication (Fallback & Bootstrap)
- **Config & CLI:** `BrainConfig` adds `owner_password_hash` (env override `BRAIN_OWNER_PASSWORD_HASH`), storing a standard Argon2id PHC hash string generated via `braind hash-password [--password <pw>]`.
- **Rate-Limited Login (`POST /api/auth/login`):**
  - Accepts `{ "password": "<plaintext>" }`, verifies against `owner_password_hash` using constant-time Argon2id verification, and applies per-IP token-bucket/cooldown rate limiting (returning `429 {"error":"rate_limited","retry_after_secs":N}` when throttled, or `401 {"error":"invalid_password"}` on mismatch).
  - On success, issues an HMAC-SHA256 signed `HttpOnly; Secure; SameSite=Lax` session cookie with `Cache-Control: private, no-store, max-age=0`, returning `AuthMeResponse` (`{ authenticated: true, is_owner: true, email?, auth_method, has_passkeys, passkey_count, password_enabled }`).
- **First-Login Passkey Enrollment Prompt:** When `passkey_count == 0` after password login, `brain-web` presents a dismissible 1-click **"Add Biometric Passkey"** banner/modal so the owner can enroll Touch ID / Face ID / Windows Hello / Android Biometric immediately, while keeping Password Login active as fallback.
- **Dev Token Compatibility:** `POST /api/auth/dev-login` remains active only when `owner_dev_token` is explicitly configured (primarily for local development and automated test suites) and is left unset in production.

### 3. Real Cryptographic WebAuthn Passkeys (`webauthn-rs`)
- **Relying Party Binding:** Configured via `webauthn_rp_id` (defaulting to the host of `public_origin`, e.g., `notes.adityahimaone.space`; env `BRAIN_WEBAUTHN_RP_ID`) and `webauthn_rp_origin` (defaulting to `public_origin`, e.g., `https://notes.adityahimaone.space`; env `BRAIN_WEBAUTHN_RP_ORIGIN`).
- **Multi-Device Credential Storage:** Persisted in SQLite `webauthn_credentials` (`id`, `label`, `passkey_json`, `created_at`, `last_used_at`), supporting multiple concurrent authenticators per owner (e.g., MacBook Pro Touch ID, Windows Hello, Android Biometric, iPhone Face ID) with individual labels and instant revocation.
- **Cryptographic Challenge Lifecycle (5-Minute Ephemeral TTL):**
  - `POST /api/auth/passkey/register/start` (owner-authenticated, `{ label? }`) → generates real FIDO2 `CreationChallengeResponse` via `webauthn.start_passkey_registration(...)`, stores ephemeral `PasskeyRegistration` state in memory (5 min TTL), and returns `{ challenge_id, publicKey }`.
  - `POST /api/auth/passkey/register/finish` (owner-authenticated, `{ challenge_id, label?, credential }`) → verifies cryptographic attestation via `webauthn.finish_passkey_registration(...)`, persists the serialized `Passkey` in `webauthn_credentials`, and returns `{ ok: true, passkey: { id, credential_id, label, created_at, last_used_at }, passkey_count }`.
  - `POST /api/auth/passkey/login/start` (unauthenticated) → loads all registered owner `Passkey`s, generates real `RequestChallengeResponse` via `webauthn.start_passkey_authentication(...)`, stores ephemeral `PasskeyAuthentication` state (5 min TTL), and returns `{ challenge_id, publicKey }` (or `400 {"error":"no_passkeys_registered"}` if none exist).
  - `POST /api/auth/passkey/login/finish` (unauthenticated, `{ challenge_id, credential }`) → verifies assertion signature via `webauthn.finish_passkey_authentication(...)`, updates counter & `last_used_at` in SQLite, sets the signed `HttpOnly; Secure; SameSite=Lax` session cookie, and returns `AuthMeResponse`.
  - `GET /api/auth/passkeys` & `DELETE /api/auth/passkeys/:id` (owner-authenticated) → list `{ passkeys: [...] }` and revoke `{ ok: true, deleted_id, passkey_count }` enrolled passkeys.
  - `GET /api/auth/me` → returns `{ authenticated, is_owner, email?, auth_method?, has_passkeys, passkey_count, password_enabled }` so the Lock Screen and Security panel stay strictly synchronized.

## Consequences

### Positive
- **Zero-Leak Privacy Posture:** Unauthenticated scanners, bots, and link unfurlers see only the Lock Screen—zero note titles, slugs, graph edges, tree counts, or OpenGraph snippets ever leave `braind`.
- **Phishing-Resistant Daily UX:** Real FIDO2 WebAuthn bound to `notes.adityahimaone.space` unlocks the vault with a single biometric tap across macOS, Windows, Android, and iOS.
- **Zero External Auth Outages:** Replacing OAuth fallback with Argon2id password login removes third-party IdP dependencies while keeping a safe recovery mechanism if a hardware authenticator is lost.

### Trade-offs
- **Public Garden Paused by Default:** Notes marked `publish: true` are no longer served publicly on `notes.adityahimaone.space` while the Full Vault Lock Gate is active; re-enabling a selective public garden in the future requires an explicit opt-in route or separate public origin.
- **In-Memory Challenge State:** Ephemeral 5-minute WebAuthn challenges live in `braind` process memory (acceptable for a single-process VPS hub; a restart mid-ceremony simply asks the user to retry).
