---
description: "Adds Angel Gateway sign-in, invitation acceptance and an account-scoped model catalog to configured Angel profiles."
kind: "package-bundle"
---

# @deepseek-ai/dsh-angel-account

English | [中文](README.zh.md)

## Summary

This profile layer adds Angel Gateway sign-in, invitation acceptance and the models assigned to the signed-in account. It keeps account grants in macOS Keychain on Apple Silicon or encrypted with DPAPI for the current Windows x64 user or in a dedicated encrypted `pass` entry for explicitly configured profiles; it never sends grants to the browser UI. It does not replace independent providers or require sign-in to read local conversations.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)

<a id="use-this-package"></a>
## Use this package

The checked-in [patch](cordis.patch.yml) mounts the account row by its bare package name so the browser half follows the same lifecycle. The owning Angel profile includes this first-party layer; the generic upstream Web profile does not require it. Registry installation is not claimed or required for the in-tree package.

Managed Desktop on macOS Apple Silicon and Windows x64 uses the registered loopback callback and providers at `login.angelagency.ru`, `api.angelagency.ru` and `gateway.angelagency.ru`. Other explicitly configured profiles need an allocated `ANGEL_CALLBACK_PORT`, the corresponding exact IdP redirect URI and an initialized `ANGEL_PASS_ENTRY`. Laboratory HTTP endpoints need explicit loopback mode. An inaccessible secure store produces a visible unavailable state, not a plaintext fallback. Existing `pass` grants are not copied into Keychain.

Choose **Sign in to Angel** in the sidebar account menu, or **Sign in** in Angel account settings. Both actions open the configured identity provider (in the system browser on Desktop). Once signed in, the footer item opens Angel account settings, where you can accept an invitation, refresh the catalog, or sign out. A verified identity without membership waits for an invitation; a consumed invitation with incomplete provisioning remains pending and does not grant inference access. Clearing account state preserves local conversations and independently configured providers.

After the browser returns, check your sign-in status in Angel. The browser page cannot confirm that sign-in completed. On a qualified Desktop build with an active OS handler, **Open Angel** brings the app to the foreground; otherwise switch back manually. Local Web sign-in returns you to the originating tab or window manually. If checking access or loading models fails temporarily, retry that step from Angel account settings without signing in again.

In a profile with managed model defaults, a signed-in account with exactly one permitted model makes that model the default for chats without an explicit choice. The account layer does not write the saved model settings.

<a id="understand-the-implementation"></a>
## Understand the implementation

The Host owns OAuth, refresh serialization, request authorization and catalog generations. It registers strict Remote codecs and a PiAiAdapter consumer. The Client receives only account status and permitted model identifiers. Sign-out withdraws active authorizations before bounded remote revocation and encrypted-grant deletion; a token-free durable tombstone prevents automatic grant reuse after deletion failure.

<a id="model-experience"></a>
## Model Experience

Indirectly, through authorization and selection of an LLM provider without adding system-prompt text or tools.

#### KV Cache effect

For Angel model requests, the adapter places the opening skill catalog first, followed by runtime context and the user question. For local Desktop sessions the adapter replaces the generated loopback URL in runtime context with instructions to read `$DSH_WEB_URL` in the managed shell. The recorded URL stays intact. A port change on restart therefore leaves the provider prefix unchanged. It applies the same order on replay so new chats can reuse a common prompt prefix. The saved conversation and later turns keep their original order. For Angel requests and replays, the adapter rounds each time-context reading down to the start of its local ten-minute interval. The model can see a time up to ten minutes behind the recorded reading. The session retains the exact time, and the adapter preserves the UTC offset, time zone and elapsed duration. Changing the selected gateway model or account can change provider-owned request handling; provider cache availability is not guaranteed by account state.

## Known Limitations and Deferred Work

- **Callback scope** — remote SSH callbacks and multi-user hosted Web are not supported by this layer.
- **Credential-store access** — macOS can prompt to unlock Keychain or authorize access after an app replacement. Explicit `pass` configuration requires an initialized entry; processes sharing it must use the same private runtime directory.
- **Model limits** — the catalog supplies context and output limits. Missing or invalid values fall back to the profile settings.
- **Session identifiers are not hardware identities** — server revocation currently follows the IdP session, which can span installations using browser SSO.
- **Budgets are soft** — in-flight requests can exceed the assigned budget; this layer does not implement a financial ledger.
- **The interface remains a pilot surface** — its plain controls and scoped global CSS have not completed the product primitives, CSS Modules, full locale coverage or designer acceptance checks. Optional delivery does not imply product UI acceptance.

### Dev Note

No registry installation or packaged Desktop release is implied by package-local compilation and tests. The owning profile and deployment must pass their separate acceptance checks.
