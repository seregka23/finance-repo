# Registration, sign-in and household access

The site is public. Visitors can create an account with email and password,
sign in, or return to an existing session. Cloudflare hosts Angular, the NestJS
Worker and D1; Cloudflare Access is no longer the application login provider.
There is no team-domain, audience or OAuth client to set up.

## Deploying the change

Configure and verify Resend before rollout. Set Worker secrets `RESEND_API_KEY`
and `AUTH_EMAIL_FROM` (a sender on a verified Resend domain), then confirm
successful delivery in isolated staging first. There is no verification bypass.
Never commit these secrets.

Before rollout, privately inventory existing auth user IDs, email formats and
password algorithm labels. Compare each address with the exact validator used by
this release, after lowercasing the address:

```regex
^[a-zA-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-zA-Z0-9-]+(?:\.[a-zA-Z0-9-]+)+$
```

Check algorithm labels against `scrypt-16384-8-5-v1` and
`pbkdf2-sha256-600000-v1`, then confirm the intended Worker runtime supports
the stored algorithm. Keep this inventory private and do not include addresses,
hashes or other account data in logs or shared reports. Resolve every address
or algorithm exception before rollout, or defer rollout until a reviewed path
exists. Do not normalize stored identities or change credentials as an
unreviewed preflight fix.

For delivery testing, first use isolated staging with migrations `0015` through
`0017` applied and staging-specific Resend secrets. Verify link delivery and
the full registration, verification and recovery flows there. Then configure the
intended Worker secrets and confirm their values and verified sender readiness
before applying the migrations or deploying to that target. Resend must use a
verified sending domain with click tracking disabled, so email links remain
intact. Preflight delivery and configuration in staging; this documentation
update did not test real email delivery. Do not deploy the new code to the test
target merely to test delivery.

Before applying `0017_pending_accounts.sql`, take a recoverable D1 backup or
Time Travel bookmark and rehearse migrations `0015` through `0017` on isolated
staging with representative auth data. Migration `0017` moves eligible active
registration links into `auth_users` as pending accounts and drops
`auth_email_challenges`. Coordinate migration and Worker rollout so the new
code is ready with the schema: older Worker code still expects the dropped
table and is incompatible. Apply pending migrations to the intended D1 target
before deploying. Migrations `0015` and `0016` add verification state, transition
legacy email-code storage to purpose-bound email links, and revoke every user
session when a password hash changes; legacy challenges are ineligible.
Existing accounts without `email_verified_at` are unverified and cannot access
household APIs until verified. Financial records and old identity subjects are
not rewritten or automatically claimed.
Use the [migration guide](database/migrations.md) and verify the selected target.
For the existing default Worker, whose database is `family-finance-test`, rollout
requires the configured secrets to be available on that Worker:

```sh
npx wrangler d1 migrations apply DB --remote --env ""
npm run deploy
```

These commands change the remote database/deployment; tests never run them.
After `0015`, rolling back to an older Worker can reopen household access for
unverified accounts because that code may not enforce verification. Migration
history and schema are not reversed by rolling back Worker code. Keep compatible
auth code and delivery available, and prefer a reviewed forward fix. Do not drop
challenges, reset migration history, or clear verification state as rollback.
For local development, put test-only `RESEND_API_KEY` and `AUTH_EMAIL_FROM`
values in the local Worker secret configuration (`.dev.vars`, ignored by git),
then use `npm run db:migrate:local` and `npm run dev:cloudflare`. Use a Resend
verified test sender where real delivery is needed; never use production secrets
in local config. The plain Node starter does not provide D1 authentication; use
the local Worker for the full application.

If Cloudflare Access was enabled in the dashboard, remove its protection from
this site's public hostname/Worker so visitors can reach registration. Existing
account-wide Access policies can also apply. Removing repository Access
variables does not modify dashboard policies. Ensure the public API and Angular
assets are served from the same HTTPS origin.

The three old `ACCESS_*` variables are no longer read. Configuration is removed
from Wrangler to prevent the old setup screen. Historical issue verification
records describe the Access implementation that existed at that time; this
document supersedes those deployment instructions.

## API contract

All application routes are under `/api/v1`. Auth/session responses use
`Cache-Control: no-store`. Money and household API contracts are unchanged.

| Method/path | Request | Success |
| --- | --- | --- |
| GET `/auth/config` | None | 200 `{configured:true,signInUrl:null,signOutUrl:null}` |
| POST `/auth/register` | `{email,password}` | 202 `{pending:true}`; starts registration and sets a 15-minute pending HttpOnly cookie |
| POST `/auth/login` | `{email,password}` | 200 `{user:{email}}` and session cookie for verified account; 202 `{pending:true}` when an unverified account has the correct password |
| POST `/auth/request-recovery` | `{email}` | 204 for all valid addresses; sends recovery link when eligible |
| POST `/auth/confirm` | `{purpose,token,password?}` | 200 `{user:{email}}` and session cookie after registration or verification; 401 `INVALID_LINK` for invalid or expired tokens; 403 `PASSWORD_REQUIRED` when cookie and password are absent |
| POST `/auth/recover` | `{token,password}` | 204; replaces password and revokes sessions, without signing in |
| POST `/auth/logout` | Cookie, no required body | 204, session revoked and cookie expired |
| GET `/session` | Session cookie | 200 `{user:{email},households:[...]}` |

Email is normalized to lowercase and limited to 254 characters. Supported
addresses use a conventional ASCII local part and a dot-separated hostname.
Internationalized addresses and domains without a dot are unsupported. Passwords
must contain 12–128 characters. Angular checks confirmation but does not send it
to the server. Unknown fields and malformed credentials are rejected with
400 `INVALID_INPUT`. Failed login returns 401 `INVALID_CREDENTIALS` without
database details. Registration returns a pending response for duplicate
addresses, though timing may vary. Missing, invalid, expired or revoked or
unverified sessions return 401 `UNAUTHENTICATED`. After correct
password entry, an unverified account starts verification and receives a pending
response instead of a session.

Every state-changing request, including login, registration and logout, must
have an `Origin` exactly equal to its original Worker request URL's origin.
Browser requests supply this automatically. The Worker overwrites internal
origin/client-IP headers before forwarding to Nest, so callers cannot choose a
trusted origin by submitting those headers. HTTPS is required, except local
loopback HTTP development. Rejected origins return 403 `INVALID_ORIGIN`.
Cross-origin CORS is not enabled.

## Passwords and sessions

New passwords use native `node:crypto` scrypt with N=16,384, r=8, p=5,
`maxmem=33,554,432`, a random 16-byte salt and a 32-byte digest. This is an
[OWASP-listed scrypt parameter set](https://cheatsheetseries.owasp.org/cheatsheets/Password_Storage_Cheat_Sheet.html#scrypt),
with approximately 16 MiB of working memory. Rows record
`scrypt-16384-8-5-v1`; plaintext passwords are never persisted.

The previous `pbkdf2-sha256-600000-v1` format remains readable on runtimes that
support it. An unverified legacy account must provide its existing password and a valid
email verification link to finish verification. Deployed Cloudflare rejects PBKDF2
above 100,000 iterations even though local Workerd allows it; switching to Node PBKDF2 does not bypass the
limit. A legacy hash is never reinterpreted as scrypt or silently downgraded.
If such a legacy account exists on a restricted runtime, login returns
503 `AUTH_UNAVAILABLE`. A lost legacy password has no self-service reset path.
The affected live database had zero users when this failure was investigated; do not assume that for other environments.

Hashing failures return `AUTH_UNAVAILABLE`, distinct from D1 failures returning
`DATABASE_UNAVAILABLE`. Logs contain only a diagnostic stage and error class,
never raw errors, passwords, salts, hashes, tokens or SQL parameters.
Sessions use independent random 32-byte tokens; D1 stores only their SHA-256
hashes, user IDs and seven-day expiration timestamps. The browser receives
`finance_session` with HttpOnly, SameSite=Lax, Path=/, Max-Age and Secure on HTTPS.
Tokens and passwords are not persisted in browser storage or query strings. Auth
link tokens arrive in the URL fragment and the app strips it after reading. Only
pending household invitation tokens are retained in session storage.

Each login creates a new session. Logout deletes the current session server-side;
other sessions remain valid until their own logout/expiry. Password recovery changes
the hash and the migration trigger deletes all existing sessions. Recovery does
not sign the browser in. No session signing
secret or external identity-provider fetch is needed. Expired rows are cleaned
up in bounded batches during subsequent authentication attempts.

Registration and login share persistent throttles: ten attempts per fifteen
minutes for an email and 100 for a network address. Successful authentication
resets the email counter; the network counter includes successful requests.
Network throttling prevents varying email addresses from bypassing the limit.
The Worker uses Cloudflare's edge client-IP header, overwriting the internal
header received by Nest. Over-limit requests return 429 `RATE_LIMITED`; wait
until the window expires. This protects credential attempts, not all possible
public-endpoint abuse.

## Household identity and migration

A native account receives a stable `user:<UUID>` identity subject. Household
membership and owner/member roles are checked live in D1 for each operation,
including atomic checks before writes. New users create an empty household or
accept an invitation; signing up alone grants no access to anyone else's data.
Both members share household data; account ownership does not make it private.

Old Access identity subjects remain in the database. Registering the same email
does **not** silently claim an old identity or its household. If real old Access
households exist, migrate ownership only after verifying both identities and
reviewing a targeted data migration. No such automatic or remote migration is
part of this change.

Registration and recovery use purpose-bound email links with random 256-bit
tokens. The link token is sent in the URL fragment; the app reads it and strips
the fragment from the visible URL. Merely opening the link takes no account
action: the user must submit the confirmation or password form. Tokens are
one-use, expire after 15 minutes, and only their SHA-256 digests are stored. A
new request replaces the previous link. Signup creates a pending account in
`auth_users` immediately; it creates no session and grants no household access
until email confirmation. Repeating signup for a pending address rotates its
password and issues a fresh link in the same update, preserving that link while
restarting the account's 24-hour pending lifetime. Any independent password
change invalidates outstanding email links through a database trigger. A
pending user who logs in with the correct password gets a replacement link,
without extending that 24-hour lifetime. After 24 hours the pending account is
expired; an hourly Worker cron removes expired pending accounts. Registration
and verification links can be bound to a 15-minute pending HttpOnly browser
cookie; if it is unavailable, the user can enter the original password to
confirm on that device. The UI uses a neutral “if this email can be used”
notice. Recovery applies only to existing verified accounts; resetting a
password revokes sessions and does not sign the browser in. Recovery requests
return 204 for valid addresses, including when there is no eligible account or
delivery fails. Missing email configuration
returns 503 `AUTH_UNAVAILABLE`; registration and login link delivery failures
remain pending. Invalid or expired confirmation tokens return 401 `INVALID_LINK`,
and a required original password returns 403 `PASSWORD_REQUIRED`. There is no
verification bypass. An invitation
still requires its secret link and the matching account email. Legacy email
codes are not accepted by the email-link flow.

Legacy accounts that cannot log in because their email is lost or unreachable,
or their recorded password algorithm is unsupported, remain blocked. Lost legacy
passwords cannot use self-service recovery. Do not infer identity, auto-claim old
Access subjects, reinterpret or downgrade hashes, or bypass verification.

Escalate these cases for manual review. Establish identity with independent
proof that does not rely on control of the account email alone. Separately
review the person's historical household entitlement and document the evidence
and decision. Have an authorized operator review and audit a targeted remediation
plan before any account data or credentials are changed. Revoke existing sessions
as part of any approved credential remediation. Require the person to verify a
safe address accepted by the current validator before granting account access.
Deny recovery and access if identity or household entitlement cannot be
established. No such changes are authorized by this documentation.

## Validation

```sh
npm run verify:access
npm run verify:auth
npm run verify:navigation
npm run verify:categories
npm run verify:schema
```

The access verifier runs the actual compiled production Worker and applies all
migrations to its disposable local D1. It uses real registration/password checks
and opaque sessions, then checks household sharing, invitation races, revocation
and rollback. Its `--serve` mode adds private fixture-only shortcut routes for
other browser regressions; those routes are never shipped in the application.
The auth browser verifier uses the actual forms on desktop/mobile, including
registration confirmation, persistence, wrong-password errors and logout.

See the [UI surface brief](ui/authentication.md) and
[acceptance record](verification/native-auth.md) for implementation evidence.
