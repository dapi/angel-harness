# Angel 0.1.1 — local macOS release

Private derivative of DeepSeek Harness. Upstream history and MIT license are retained; `upstream` points to the original repository.

## Air installation and cleanup

The agent installing or testing Angel on dapi-air owns cleanup on success, failure and cancellation. Run the disposable part on Air with `python3 ~/code/aa/scripts/angel-air-qa.py /absolute/path/to/check.sh`. The command starts in a fresh `$ANGEL_QA_DIR` with its own process group and TMPDIR. Stage only disposable copies there. Mount a single image with `hdiutil attach -readonly -nobrowse -mountpoint "$ANGEL_QA_DIR/volume" "$ANGEL_QA_DIR/release.dmg"`. Keep test helpers in the group. Explicitly stop any separate test app or private agent by verified identity before returning. The runner stops remaining group members, detaches the image and removes the run directory. Inspect any retained path before retrying.

Keep rollback and evidence outside the disposable directory. Verify the installed signature, expected build and launch before retiring the previous copy. On failure restore the previous working app. After success remove superseded QA apps, disk images, ZIPs, confirmed obsolete updater caches and clean release worktrees owned by the run. Do not accumulate copies in Trash. Preserve active updates, release originals, user sessions, keys, logs and uncommitted changes. Never kill by name or purge a shared directory.

Before reporting completion check owned processes, `hdiutil info`, open files and disk usage. Report remaining paths and reasons. Repeat this check for interrupted prior runs before starting a new install.

## Internal macOS pilot signing

Use an increasing build number in a versioned release checkout. The desktop package version must be the intended release base. Run from the repository root on the signing Mac after installing dependencies.

```sh
# Only in the disposable release checkout. Keep the canonical checkout unchanged.
node scripts/sync-angel-version.ts 0.1.7
node scripts/verify-version-sync.ts
build=608
version="$(node -p "require('./apps/desktop/package.json').version")-test.pilot.$build"
desktop="$PWD/apps/desktop/.desktop-build/targets/mac-arm64"
node_modules/.bin/pnpm --filter @deepseek-ai/dsh-desktop run package:mac:arm64:unsigned --dir --build-version "$version"
node_modules/.bin/pnpm --dir apps/desktop run package:mac:arm64:pilot \
  "$desktop/unsigned-artifacts/mac-arm64/Angel Harness.app" \
  "$desktop/pilot-$build" "$build"
```

The version script updates every released manifest and the exact Angel Account engines.dsh requirement. Signing checks the account inside app.asar against the embedded runtime and pilot version. Before publishing, launch the signed ZIP on Air and verify that Angel Account restores the session and reloads models. Restore the previous build for the live update test.

The unsigned packaging step prepares an ad-hoc app. Only the signer writes the update configuration and seals it into the signed app. The output includes a DMG for the first installation, a ZIP for updates and pilot.json with both digests of the ZIP. Publish only after verifying signatures. The pilot uses the stable-mac.yml protocol at a dedicated pilot URL and has its own download cache. Ordinary ad-hoc builds and the public release channel remain separate.

Builds through 602 need one manual upgrade. Later pilots check on launch and periodically, download in the background and request approval from the server on normal quit. A revoked release cannot be installed through this channel. The download URL is accessible without login, so never package private material.

The signer reads the encrypted PKCS#12 and its password from one private pass entry on the build host. Only the public certificate fingerprints are pinned in the script. Keep the key off test machines. Serialize packaging jobs on the same macOS account because the temporary signing keychain changes the user search list during signing.

### Authentik Keychain access on Apple Silicon pilots

Starting with pilot 605 the private Host pipe forwards reads, writes and deletes for the Authentik grant to Electron main. Main loads the packaged Node-API bridge and connects to the embedded `ru.angelagency.angel.keychain` XPC service. Each side checks the peer identifier and pinned pilot signing certificate. The service accepts only the running GUI app and uses the fixed service `com.angelagency.harness.oauth.v1` and account `angel/oauth/gateway-desktop-authentik`. Do not expose this interface to renderers, command line tools or network clients. Failure to reach the helper must not cause direct Keychain access. Other credential stores retain their existing behavior.

The signing Mac needs Apple Command Line Tools and Node headers alongside the installed Node runtime. The signer caches the signed XPC service in `~/Library/Application Support/Angel Pilot Signing/Keychain/<source digest>/`. Keep that signed bundle across builds and transfer the verified artifact to a replacement signer before packaging. The bridge is rebuilt for each release. Never run a recursive re-sign over the finished app. Compare the helper SHA-256 printed by the signer to the previous release and verify its CDHash independently. The signer rejects a different signed helper binary. If the cache is lost, recover the entire XPC bundle from a verified prior pilot. Change the pinned digest only for an intentional migration with a new approval. This identity does not provide Apple notarization or qualify builds for the public update channel.

For the first migration, verify the app, XPC identifier, certificate and helper digest before granting Angel Keychain access to the existing OAuth item. No token export or new login is required. For the next automatic update, verify the installed app version changes, the helper bytes and CDHash stay identical, and the account restores and reloads its model catalog without a Keychain prompt. Do not change the item ACL to allow arbitrary applications. Launch the app through Finder or `open` in the user session. Running the executable directly in an SSH session can make the login Keychain unavailable.

### Transient network failures

After a failed Angel feed check, Desktop retries after about one minute and doubles the delay on consecutive failures up to the configured cap. Successful checks restore the regular interval (one day by default). The default jitter is 20%.

Before installation Desktop requires a fresh affirmative admission for the exact channel, platform, architecture and version. Each attempt has a three-second deadline. Transport failures and HTTP 408, 500, 502, 503 or 504 allow two more attempts after 250 and 750 ms. Revocation, mismatched coordinates, malformed JSON and redirects stop the check. Without approval the installer stays blocked. A previous approval cannot authorize another attempt.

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
- Canonical release bump synchronized the dsh workspace family to 0.1.0.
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
