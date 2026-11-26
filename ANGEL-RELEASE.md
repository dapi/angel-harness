# Angel 0.1.0 — release work in progress

Private derivative of DeepSeek Harness. Upstream history and MIT license are retained; `upstream` points to the original repository.

## Intended release

- macOS Apple Silicon, ad-hoc signed application / unsigned DMG, without Apple notarization.
- Angel name and AngelAgency mark; Russian default, explicit language choices preserved.
- Separate default runtime home `~/.angel` and application ID `ru.angelagency.angel`.
- No upstream automatic or mandatory updates (local unsigned packaging mode).
- Download delivery through CDN and `https://angelagency.ru/releases/` only after artifact verification.

## Verified so far

- Node 24.22.3 installed; locked dependencies installed with pnpm 11.28.5.
- Packaging build: 10 gates passed on retry, zero failed.
- Locale, desktop locale-cache and icon tests: 633 passed.
- Sidebar tests: 46 passed.
- Desktop locale tests: 17 passed.
- Full upstream Git history restored: repository is no longer shallow (28,972 upstream commits).
- Canonical release bump synchronized the dsh workspace family to 0.1.0 (commit `28470a2eb5`).
- Desktop and brand package TypeScript compilation passed.
- `git diff --check` passed.

## Pending gates — NOT a published release

- DMG packaging is running; primary runtime validation and Office document round trips passed. Current log: `/tmp/aa-build-v5.log`. Earlier failures were network timeouts and unsynchronized workspace versions, now reconciled using the canonical release bump.
- Rendered UI / packaged application smoke verification; final branding and profile-isolation checks.
- Push full Git history and final branding changes to private origin.
- CDN destination and uploader authorization verification; no access-policy changes without review.
- Release checksum, CDN read-back and website deployment.

Operational logs are temporary local files `/tmp/aa-build-retry.log`, `/tmp/aa-history.log`, `/tmp/aa-test.log`, `/tmp/aa-locale-test.log`. Packaging retains detailed stage records under `apps/desktop/.desktop-build/packaging-runs/`.
