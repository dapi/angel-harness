# Issue 17 implementation checkpoint

Implementation is in the canonical office3 checkout; not released or committed yet.

## Scope

Explicit LiteLLM enrichment for custom OpenAI routes; same credential/headers and no redirects; five-second bounded optional metadata request; `/models` remains the id allowlist; duplicate deployment intersection; unknown differs from false. Explicit complete effort lists map levels, while a boolean or individual flags never invent levels. Model normalization preserves metadata; adoption fills absent fields only in LiteLLM mode and preserves manual values.

## Verification

- Targeted discovery + models settings: 535 tests passed (16 files).
- TypeScript build of llm, llm-pi-ai, ui-settings-models passed.
- `git diff --check` passed.
- Full test:gui: 824 files passed, 10 failed; 14723 tests passed, 50 failed, 1 skipped. Failures are in untouched account-notifications, brand-official, conversation, deliverables, session-status, sidebar, subagent, trajectory suites. Some explicitly expect English while this fork defaults to Russian; others pin original upstream branding. Not yet proved against a clean baseline, and not silently fixed.
- `DSH_SNAPSHOT=replay pnpm run test:web` running, log `/tmp/angel-17-web.log`, exit file `/tmp/angel-17-web.exit`.

## Remaining acceptance

- Real Loader-composition/adoption-save-reload test and live vision/reasoning inference.
- Review exact LiteLLM effort-list compatibility; current live gateway reports null lists, so automatic vision works but reasoning levels still require manual configuration. Do not present metadata support=true as automatic reasoning dispatch.
- Full prose/pre-push checks, Agent Note, commit/push.
- No installers updated; 0.1.2 remains unchanged.

## Resume acceptance update
- Added `apps/web/tests/litellm-models.e2e.ts`: real scaffold Loader boot, local HTTP listing+model/info, browser opt-in Fetch/adopt/save, persisted patch assertions, page reload and reopened input/reasoning controls. PASS (1 browser scenario); no live-provider inference implied.
- Explicit fixture locale preference `en` is required: product defaults to Russian independently of browser locale. No product locale changes.
- Registered new e2e in Host TypeScript program and excluded it from Client program, matching neighboring models-settings scenario. Initial full build caught this split; corrected, rerun pending.
- Latest focused tests: 45 passed in 3 files (discovery/projection/model-list catalog).
- Browser dependencies installed on office3; no shared-cache cleanup requested (Playwright installer itself removed an obsolete revision).
- Live gateway image/reasoning inference, clean-baseline full GUI diagnosis, visual acceptance and final review/commit/push remain pending. No release.

- Final isolated build rerun: `DSH_GATE_CONCURRENCY=2 pnpm run build` PASS, 10 gates / 0 failed / 0 skipped, exit 0; `/tmp/angel-17-build-resume.log`. Browser scenario repeated PASS after removing unnecessary navigator override.
- LiteLLM delegate resumed remaining public rollout gates; exact Pi session `01a25b6c-3562-7787-ac00-c355784fd14d`, infra report `docs/plans/2026-12-09-litellm-upgrade.md`. Production success remains unverified by this agent.

## Live ordinary-key acceptance
- Public `/v1/responses`, `conductor-codex-sol-latest`: synthetic solid-red PNG with explicit English color prompt => HTTP 200, completed, correct Red. Initial one-word prompt without language returned no English `red` match; not counted as successful semantic assertion.
- Same endpoint/model, `reasoning: {effort: low}`, 17*19 => HTTP 200, completed, correct 323. This proves acceptance of this one manually specified level, NOT a complete advertised effort contract or Harness dispatch E2E.
- All 10 authorized public aliases still advertise null `reasoning_effort_levels`; retain conservative no-guessed-level behavior. Keys consumed from pass only in memory; no raw metadata or private model output saved.

## Documentation review
- `doc-sync` ran and failed: found owned interface/type-equiv and bilingual pairing drift, corrected both interface declarations and paired README prose; focused verify-type-equiv PASS (624 primary/624 derivative blocks), four affected bilingual pairs PASS. Existing missing Chinese apiKeyOptional config row brought into parity.
- Corpus-wide blockers remain: stale catalogs, unrelated export JSDoc, upgrade-guide doc typechecking, persistence/reference checks. Not claimed baseline-clean; no broad unrelated fixes attempted. Log `/tmp/angel-17-doc-sync.log`.
- Initial new web test was accidentally included in Client TypeScript program, causing tsc to emit untracked sibling .js/.d.ts artifacts when that compile failed. Host/Client split fixed and full build subsequently passed. These untracked generated artifacts must be inspected/removed separately before commit; existing foreign untracked files preserved.

## LiteLLM delivery verified
Public production deployment independently queried: 1.108.28 pinned manifest ae3ff30ff15764f0bcff4491f1668dc98d24cd4818fef780b2c771959df4904c, 1 ready replica. Infra HEAD matches origin/main d50f50fd. Delegate final report read; public ACL/inference/DB restore results recorded there. Private LAN unchanged (master-key migration blocker). Delegate session preserved by exact ID, completed auxiliary cmux surface closed after verification.

## Baseline comparison and final review remediation
Clean HEAD archived to ephemeral office3 directory (no branch switch, no shared-cache deletion); shared installed node_modules linked. GUI comparison: baseline 50 failed tests, 11 failed files (extra excel module fixture dependency issue); patched run failure identities added: 0, baseline-only identities: 1. Logs /tmp/angel-17-baseline-gui.log and /tmp/angel-17-current-gui.log. This establishes the original 50 failures also exist on HEAD, not a clean overall suite.
76 generated sibling compiler outputs moved to reversible ~/.local/state/angel-issue17-generated-backup, manifest retained; foreign source/untracked files preserved.
Review found hidden LiteLLM opt-in could survive protocol switching: now gating request/adoption by current supported protocol/catalog status; added regression test. All 6 model-list catalog tests PASS.
Baseline doc-sync comparison running separately (/tmp/angel-17-baseline-doc.log).

Latest reviewed patch: 46 focused tests PASS, real Loader/browser PASS again after protocol-gating fix, git diff --check PASS. Baseline doc-sync reproduces doc-typecheck upgrade-guide error, export JSDoc (3 pre-existing violations), config/client catalog drift and README pairing drift; archived directory lacks .git, so Git-dependent baseline gates are invalid comparisons. Current rerun shows owned type-equivalence fixed. Full final doc-sync log still in progress at /tmp/angel-17-doc-reviewed.log. No commit or release yet.

## Final outgoing scope
Owned generated Cordis API catalog refreshed (two discovery types). Persistence catalog/schema drift was only source line offsets: programmatic comparison stripping `sources` confirms all persisted digests/types unchanged. verify-cordis-catalog, verify-persistence-catalog and verify-persistence-changes now PASS. Latest full build 10/10 PASS in 26.79s (/tmp/angel-17-reviewed-build.log).
Remaining documentation failures are baseline: upgrade guide typecheck, config/client catalog, three JSDoc violations, and ANGEL-RELEASE.md commit reference. Owned research commit references removed. These are not a claim of green doc-sync.
Recovered normal Git hooks install: rollback hardlinks caused marker nlink=2 refusal; detached active hook files byte-for-byte using atomic replacement, preserved snapshot and hooks, reran canonical installer successfully. No hook bypass. origin/master fetched, HEAD has zero divergence before commit.
Acceptance limits: browser verifies real Loader adoption/save/reload and runtime config, not actual Harness-to-live-model dispatch. Public gateway live inference separately verified. No Windows installation/GUI acceptance, trusted signing or notarization claimed.
