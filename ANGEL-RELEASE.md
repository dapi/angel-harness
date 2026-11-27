# Angel 0.1.1 — local macOS release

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

## Plugin correction — 2026-11-27

- Codex and Claude Code now ship as CLI production dependencies built with this fork, rather than attempting to fetch unpublished `@deepseek-ai/*@0.1.0` packages from npm. Installation-carried catalog providers are switchable optional bundles; upstream registry resolution remains unchanged for genuinely external installs.
- Seven optional plugins were each enabled and disabled through the real PluginManager in disposable profiles, both before and after ASAR packaging: voice input, plugin market, auto review, LiveShare, Forge, Codex and Claude Code. All returned `applied`, with enabled inventory and no bundle error. These are activation checks, not authenticated feature/end-to-end checks.
- Unit tests: manager 178 passed; providers and package-set 122 passed; provider Loader composition 2 passed. Four real-Git manager cases hit 5-second timeouts during a parallel build; the entire manager suite passed with a 20-second timeout on retry. Desktop TypeScript and whitespace checks passed.
- Existing product telemetry reports missing `serviceVersion` during smoke startup; product analytics waits for that service. This warning did not prevent plugin activation and remains unresolved.
- v11 packaged runtime, native dependencies, offline external plugin installation/removal, Office conversion/render/recalculation and codesign verification passed. Installed copy replaced only after quitting; runtime home/settings retained.
- Installed application: `/Applications/Angel Agency.app`.
- DMG: `apps/desktop/.desktop-build/targets/mac-arm64/unsigned-artifacts/angel-0.1.0-mac-arm64-unsigned.dmg`.
- SHA256: `89a3ae7901aa0311c8c0aa984e05eacad008636ab437a7f8b1cf36812eb45d01`.
- Build evidence: `/tmp/aa-build-v11.log`; disposable-profile checks perform no authenticated Codex/Claude requests, recording, sharing, or GitHub writes. CDN/site still require publication of this artifact.

## Full optional plugin verification and primary list — v12

- Every one of the 17 non-CUA optional/catalog bundles passed enable, inventory-without-error and disable in the existing packaged runtime, then again in both prepared and packaged v12 runtimes. This includes Timeline, session search, Ralph, terminal, badge skills, session titles, voice input, reasoning translation, auto review, Inspector, LiveShare, plugin market, worktree, Forge, DeepSeek import, Claude Code and Codex.
- Computer Use bundles remain excluded from automated activation: their macOS helper and operating-system permissions need a separate check. No authenticated feature execution or paid model requests are implied by these activation results.
- Primary list: Codex, Claude Code, voice input, terminal, session search, session titles, auto review, plugin market. Forge and LiveShare join the additional list. Explicit enablement still pins an additional plugin to the primary list, preserving the existing UI contract.
- Removed session search's package-level default-list exclusion so the primary card actually appears. No profile is auto-enabled or migrated.
- UI tests: 176 passed; manager/package-set tests: 199 passed; desktop TypeScript passed. Evidence: `/tmp/aa-main-plugins-tests.log`, `/tmp/aa-v12-tests.log`, `/tmp/aa-build-v12.log`.
- v12 DMG and installed app codesign verified; installed copy replaced after cooperative quit. SHA256: `e9c6e86e2f59996fdc4143f33d103721e43180c4d03e2347bd6a0b75df3d88a9`.
- Existing telemetry warning remains as documented above.
- Published v12: https://cdn.pismenny.ru/pismenny/assets/angel-agency-0.1.0-mac-arm64-e9c6e86e2f59996f.dmg . Full anonymous download SHA256 matched, HEAD 200 and byte range 206 passed (423,898,412 bytes).
- Public product page: https://angelagency.ru/app/ ; legacy download page https://angelagency.ru/releases/ updated. Public landing links to the product page. Desktop/mobile browser checks passed without overflow or console errors.
- Site image/source `e36509c8a3df7d1c9f4b7af1aad95846dc22dd63` deployed and Ready in goga-office/angelagency; infra desired state committed/pushed as `b3cee313`. App Helm sync succeeded, but its post-sync shared stage ingress projection hit an existing `pending-upgrade` operation twice. No shared release locks were altered; this residual infrastructure issue does not block the verified public URLs.

## Authentication UI — 0.1.1, 2026-11-27

- Custom OpenAI completions/responses routes offer an explicit API key / no API key required selector during creation and editing. Keyless mode sets `apiKeyOptional: true`; the SDK sends the non-secret `Bearer unused` placeholder. Catalog providers and non-OpenAI protocols cannot opt in.
- Switching modes preserves stored credentials. An inherited named credential prevents selecting keyless mode; switching to an incompatible protocol disables the optional-key flag.
- Focused UI and provider tests: 254 passed. Artifact build and both aggregate type checks passed. Packaging runtime, native modules, offline plugin installation/removal, optional plugin activation and Office checks passed. Application ad-hoc signature and DMG checksum verified.
- Full GUI test run had 50 failures in untouched modules; the broad web E2E run failed and timed out. No successful rendered-UI or authenticated generation E2E is claimed. Existing telemetry warnings remain.
- Installed `/Applications/Angel Agency.app`, version 0.1.1; `~/.angel` retained. Previous app retained locally for rollback. Cooperative quit and SIGTERM did not stop the old process; it was force-stopped before replacement. New app launched in the background.
- DMG: `apps/desktop/.desktop-build/targets/mac-arm64/unsigned-artifacts/angel-0.1.1-mac-arm64-unsigned.dmg`.
- Rebuilt 0.1.1 adds the packaging date/time in UTC to About on macOS and to the About dialog on other platforms. The timestamp is embedded in the packaged manifest, not calculated at application launch. Desktop version tests: 5 passed; desktop compilation and both aggregate type checks passed. Reinstalled and launched in the background; ad-hoc signature and DMG checksum verified.
- SHA256 of the rebuilt DMG: `e143b86967329f166a76e2efd0b546ef719af7ead3416c0a7afa6ba5a3e8e403`.
- This is a local unsigned/notarization-free release; the public download remains 0.1.0. Native Codex login, shipped aa defaults and openai-proxy changes are not part of this release. Independent two-axis review has not been completed.

## Earlier pending gates — historical, not current build status

- DMG packaging is running; primary runtime validation and Office document round trips passed. Current log: `/tmp/aa-build-v5.log`. Earlier failures were network timeouts and unsynchronized workspace versions, now reconciled using the canonical release bump.
- Rendered UI / packaged application smoke verification; final branding and profile-isolation checks.
- Push full Git history and final branding changes to private origin.
- CDN destination and uploader authorization verification; no access-policy changes without review.
- Release checksum, CDN read-back and website deployment.

Operational logs are temporary local files `/tmp/aa-build-retry.log`, `/tmp/aa-history.log`, `/tmp/aa-test.log`, `/tmp/aa-locale-test.log`. Packaging retains detailed stage records under `apps/desktop/.desktop-build/packaging-runs/`.
