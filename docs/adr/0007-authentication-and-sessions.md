<div align="center">

# 0007. Authentication and server sessions

Status: accepted

</div>

## Context

Until the login milestone the API treated every request as one built-in development user. That cannot be hosted or hold real data: nothing separates one person from another. The numbering skips 0006, which ADR 0005 reserves for the M8 messaging comparison.

## Decision

- **Who signs in.** A person signs up with an email and a password of 12 to 128 characters. The email is trimmed, lowercased and unique. Sign-up also signs the person in.
- **Passwords.** Hashed with Argon2id, built into Node (`crypto.argon2`), at the OWASP minimum of 19 MiB memory, 2 passes and 1 thread, with a random 16-byte salt. The stored string carries its algorithm, settings and salt, so the settings can be raised later without resetting anyone. Comparison is constant time ([OWASP Password Storage](https://cheatsheetseries.owasp.org/cheatsheets/Password_Storage_Cheat_Sheet.html)).
- **Sessions.** A server-side record per sign-in. The token is 32 random bytes; only its SHA-256 is stored, so a copied database cannot be used to sign in. A session ends 30 days after last use or 90 days after it began, and on sign-out ([OWASP Session Management](https://cheatsheetseries.owasp.org/cheatsheets/Session_Management_Cheat_Sheet.html)). The last-used time is rewritten at most once a day.
- **Protected by default.** A route needs a session unless it is marked `public` (health, sign up, sign in). The check runs after the path matches, so unknown paths still answer 404 and wrong methods 405. `getCurrentUser` throws if nobody was signed in, and no handler changed.
- **Sign-in does not reveal which emails exist.** An unknown email and a wrong password give the same answer and the same delay, because a throwaway hash is checked for unknown emails.
- **Rate limits.** Every sign-in and sign-up try is written to `login_attempts` (a hash of the email, and the address) before any password is checked, then counted. Writing first means a burst of simultaneous requests cannot all pass the count before any is recorded. 5 tries per email in 2 minutes and 20 per address in 5 minutes block everything, correct passwords included, with `Retry-After`. A blocked try is removed again, so a lock cannot be extended by hammering, and a successful sign-in is removed, so only failures count. A sign-up keeps its row whatever happens, so one address cannot create accounts without limit. The address comes from `X-Forwarded-For` only as many entries from the right as `TRUSTED_PROXY_HOPS` says (default 0, ignore the header) ([MDN](https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/X-Forwarded-For)).
- **Browsers.** CORS only for origins in `ALLOWED_ORIGINS` (default none), with the preflight answered before the session check ([MDN CORS](https://developer.mozilla.org/en-US/docs/Web/HTTP/Guides/CORS)).
- **The Python service.** Requires `Authorization: Bearer <ML_SHARED_SECRET>`, compared in constant time, and will not start without a secret of at least 32 characters. A 401 from it is retried by the worker, not given up on, because a wrong secret is fixed in settings.
- **The development user.** Kept for tests and local work. It has no email and cannot sign in. Seeding it is refused when `NODE_ENV=production`.
- **The phone.** The token is kept in `expo-secure-store` on Android and iOS and in memory on web. A 401 on a request that carried a token signs the app out, and sign-out empties the query cache so the next person cannot see the last person's data. Routes are guarded with Expo Router's `Stack.Protected` ([Expo Router authentication](https://docs.expo.dev/router/advanced/authentication/)).

The numbers (30 and 90 days, 5 and 20 tries, 2 and 5 minutes, the Argon2 settings) are placeholders to tighten when the app is hosted.

## Alternatives considered

- **Signed tokens (JWT).** The server needs no lookup, but a stolen token stays valid until it expires unless a revocation list brings the lookup back. With one API, a lookup per request costs little and lets sign-out take effect at once.
- **A hosted login service or "Sign in with Google".** Less password code, but a vendor, a bill or a developer account, and internet access during local work. Rejected for now; it could replace the sign-up and sign-in routes later without changing the session check.
- **scrypt, bcrypt or PBKDF2.** Valid OWASP fallbacks. Argon2id is the first choice and is built into Node, so it needs no package.
- **Sessions that last until sign-out, or rotating refresh tokens.** What many apps do. Payment apps such as Google Pay, PhonePe and Paytm feel permanently signed in, but their safety comes from a binding to one phone and SIM, a PIN checked by the bank for every payment, and an optional app lock; their session lengths are not published. RFC 9700 section 2.2.2 says long-lived tokens held by a mobile app must be sender-constrained or rotated ([RFC 9700](https://www.rfc-editor.org/rfc/rfc9700.html)). Without an app lock and a way to end every session, a long login would be weaker than those apps, so 30 and 90 days stay until both exist.
- **A path list of public routes, checked before the router.** Simple, but a new route is protected only if nobody adds it to the list wrongly, and unknown paths answer 401 instead of 404.
- **Blocking only wrong passwords while the limit is tripped.** A real owner gets in during an attack, but an attacker could use the one correct guess as confirmation.

## Consequences

- A second real user cannot reach the first one's data: tests cover every module through the API and, for the four queries a service check could hide, the repository itself. Deleting the user condition from 16 queries in turn was caught each time except one equivalent case (the suggestion claim).
- The old tests send a token for the development user through `apiFetch` in `src/testing`.
- Logging in costs about 80 ms of hashing, and an unknown email costs the same on purpose.
- A new account leaves one row behind, so for 2 minutes after sign-up that email has one try fewer than the limit says.
- Sign-up says "already registered", which reveals that an email has an account. The usual fix needs email sending, which does not exist yet.
- Expired sessions and old login attempts stay in their tables until a cleanup job exists, chosen with the hosting platform.
- Open items before real data or hosting are in the roadmap, section 8: TLS, the app lock, sign-out of every device, email verification and password reset, a phone run, and tuning the placeholders.
