# ClandevAgent 1.0.7 release readiness

The Drop Doc engineering report records the updated 1.0.7 candidate, its signed APK and its current verification status. The checklist below records the earlier candidate. [Drop Doc engineering report](DROP-DOC-ENGINEERING-REPORT.md)

**Candidate for device testing.** Production remains on 1.0.6. The candidate is built locally from the reviewed worktree. Staging deployment, physical Android sign-off, and production approval are separate release gates.

## Candidate and current production

| Item | Current production | Release candidate |
| --- | --- | --- |
| Android | 1.0.6, version code 7, source tag commit `351107e` | 1.0.7, version code 8, package `id.clandev.agent`, ARM64 and 32-bit ARM |
| Android artifact | [Published v1.0.6](https://github.com/clandestinedev/ClandevAgent/releases/tag/v1.0.6) | [ClandevAgent-1.0.7-arm.apk](../tmp/release-107/ClandevAgent-1.0.7-arm.apk) and [SHA-256](../tmp/release-107/ClandevAgent-1.0.7-arm.apk.sha256) |
| Worker | `clandevagent-api`, version `509984e5-7e33-45b2-911f-bff8d45ef911` at 100% | Locally bundled and validated with Wrangler dry-run |
| Download site | `clandev`, version `7a88b2e3-0404-437d-996f-18b9d89eedaf` at 100% | The current website redirect remains on the signed 1.0.6 release. |
| Data | D1 accounts and sessions, SQLite-backed user Durable Objects | Same production bindings, classes and migration tag. Existing rows remain compatible. |

Read-only production checks confirmed that the GitHub latest release and `/clandevagent.apk` agree on 1.0.6. The API health endpoint returned Workers, D1, and Durable Objects with its email and inference bindings configured. The remote D1 migration check returned no pending migrations. The API and website IDs above are rollback baselines observed during preparation. Re-read both immediately before an approved deployment. [Public API health](https://agent-api.clandev.id/api/v1/health) · [Public APK redirect](https://clandev.id/clandevagent.apk)

## What changes

The candidate carries the previously live-verified Code Agent implementation. JSON planning still falls back to text. Provider rate-limit recovery, truncated-output handling, workspace validation, review, application, rollback, and preview remain covered by the existing tests. The only new runtime path added for readiness is an allowlisted Workers AI vision model selector. Mobile displays the actual vision model when an auxiliary route is active. [Prior implementation evidence](PROVIDER-INTEGRATION-REPORT.md)

API changes since 1.0.6 are additive. Model records can include `execution`. Assistant responses can include `vision_route` and `fallback_route`. Attachment uploads accept an optional `upload_id` that the candidate uses to make retries idempotent. Existing sessions, message fields, signed attachment URLs, projects, and changesets retain their existing interfaces. New upload receipts, image observations, and quota counters use the existing Durable Object storage. The D1 SQL, production Durable Object migration tag `v1`, and FastAPI Alembic revisions are unchanged. FastAPI is an independently tested local backend in this release and the production Worker continues to serve the application API.

| Production setting | Release treatment |
| --- | --- |
| `DEFAULT_AI_BASE_URL` and `DEFAULT_AI_MODEL_ID` | Keep the verified TokenRouter endpoint and free DeepSeek model. |
| `DEFAULT_AI_AGENT_MODE` | Leave unset to preserve JSON planning with the verified text fallback. |
| `FREE_VISION_DAILY_IMAGES` and `FREE_VISION_MODEL` | Leave both unset for production. The image execution profile stays `unavailable` for Clandev Free. |
| `WORKSPACE_KEY` | Retain the current secret. It protects existing account and attachment material and user configuration. |
| `RESEND_API_KEY`, `DEFAULT_AI_API_KEY`, `TAVILY_API_KEY` | The active version lists all three names. Preserve their existing production values. Use separately scoped credentials in staging. |
| `DB`, `ACCOUNTS`, `WORKSPACES`, `AI`, `AUTH_LIMIT`, `API` | Keep production bindings unchanged. The separate staging configuration omits the production VPC service and scheduled trigger. |

## Vision account actions

### Recommended staging model on the existing Cloudflare account

`@cf/mistralai/mistral-small-3.1-24b-instruct` appears in the authenticated catalog for the account hosting `clandevagent-api`, ID `77bbfb14f35fc1c24f9031bb1ff28d84`. The account subscription inventory showed Cloudflare Free and R2 Paid, with no Workers Paid subscription. The inference check used the existing Workers AI entitlement. The R2 subscription is separate. Cloudflare documents a shared 10,000-Neuron daily Free allowance that resets at 00:00 UTC. Overages require Workers Paid, so the staging allowance still needs an operator check before use. Mistral publishes the model under Apache 2.0. [Workers AI model](https://developers.cloudflare.com/workers-ai/models/mistral-small-3.1-24b-instruct/) · [Mistral model license summary](https://mistral.ai/news/mistral-small-3-1/) · [Workers AI pricing](https://developers.cloudflare.com/workers-ai/platform/pricing/)

The candidate’s optional Mistral adapter forwarded the synthetic PNG unchanged and received HTTP 200 from Workers AI. It read the printed reference code and identified a red square and a blue circle. Initial chat and regeneration used a text fixture. The follow-up replayed the HTTP 429 previously observed from TokenRouter. Cloudflare’s Llama text fallback returned HTTP 200 and the correct reference code in one call. The Worker reused its cached observations, sent only text to the fallback, and omitted private observations from the chat API response. The live text transport requested a non-streaming provider response. The isolated Worker also rejected a signed-out request. [Isolated test log](../tmp/release-107/evidence/vision-fallback-429.log)

Before using the alternate in a hosted staging environment, the owner selects that Cloudflare account, opens **Workers AI** for daily usage and **Manage Account → Billing → Subscriptions** for the plan, and confirms allowance for the device test. Set the two vision variables only in the staging overlay described below. Keep the existing text model and Code Agent strategy unchanged. The candidate rejects unlisted auxiliary model IDs. [Cloudflare billing dashboard guide](https://developers.cloudflare.com/billing/understand/how-billing-works/)

### Meta Llama Vision

The earlier HTTP 403 with code `5016` was a license gate on **the same Cloudflare account**, for `@cf/meta/llama-3.2-11b-vision-instruct`. The account owner can open **Workers AI**, find the exact model, review the Meta license and acceptable-use policy linked by Cloudflare, and complete the account-scoped acknowledgement if authorized. Where the dashboard does not present that action, Cloudflare documents sending `{"prompt":"agree"}` to the account’s exact model endpoint using the owner’s authorized Workers AI credential. This action accepts terms. A public Playground response does not establish account acceptance or eligibility. This release preparation leaves that acknowledgement to the owner. [Workers AI dashboard for the production account](https://dash.cloudflare.com/77bbfb14f35fc1c24f9031bb1ff28d84/ai/workers-ai) · [Model and both policy links](https://developers.cloudflare.com/workers-ai/models/llama-3.2-11b-vision-instruct/) · [Cloudflare's account-scoped procedure](https://developers.cloudflare.com/workers-ai/guides/tutorials/llama-vision-tutorial/#1-agree-to-metas-license)

### TokenRouter

Both free model IDs appeared in the authenticated key’s catalog. The active `deepseek/deepseek-v4.1-flash-1214-free` is listed as Text. The attempted `nvidia/nemotron-3-nano-omni-30b-a3b-reasoning:free` is also currently listed as Text by TokenRouter, and the previous image probe returned HTTP 403 with `insufficient_user_quota`. Catalog access and zero input and output prices do not establish image support or request entitlement. The catalog check used the local configured key. Production exposes the secret name and model setting, so the production key’s account identity remains to be confirmed in TokenRouter. The owner can check **Dashboard → Usage Logs** for the failed request, **API Keys** for model restrictions on the in-use key, and **Billing / balance** for quota status. If TokenRouter still documents Text for that ID, obtain written confirmation or choose an explicitly image-capable model with approved quota before any retest. TokenRouter does not establish a minimum top-up for this failed request in the evidence available. [DeepSeek catalog](https://www.tokenrouter.com/models/deepseek/deepseek-v4.1-flash-1214-free/) · [NVIDIA catalog](https://www.tokenrouter.com/models/nvidia/nemotron-3-nano-omni-30b-a3b-reasoning:free/) · [TokenRouter account and throughput terms](https://www.tokenrouter.com/docs/terms-of-use/)

## Stage on isolated resources

The checked-in [staging template](cloudflare/wrangler.staging.example.jsonc) has a placeholder database ID and rate-limit namespace. It keeps both public preview routes disabled and includes a staging custom domain, independent account and workspace objects, an AI binding, and no production VPC service or cron. The template compiled with dry-run. These are operator commands for an approved staging deployment. The release preparation did not create or deploy remote staging resources.

1. Reserve `agent-api-staging.clandev.id` for staging. Set an IP restriction on that hostname in Cloudflare before exposing it and use the approved tester network. The Android client uses the HTTP API directly, so a browser-only login wall is unsuitable for the device checklist. Use synthetic users, projects and attachments.
2. Prepare a separate D1 database and a separately scoped Resend sender and key, TokenRouter key and app workspace key. Create the ID only in the approved staging account. Start from the example and record the deployed staging Worker version.
3. Substitute the approved staging database ID, unused numeric rate-limit namespace ID, and verified sender in the copied configuration. Both vision variables are initially absent. Run a dry-run before applying the one initial migration to the **new staging database**.

```bash
cd deploy/cloudflare
./node_modules/.bin/wrangler d1 create clandevagent-staging
# Set STAGE_D1_ID, STAGE_RATE_LIMIT_ID, and STAGE_EMAIL_FROM from the approved staging setup.
jq --arg db "${STAGE_D1_ID:?}" --arg rate "${STAGE_RATE_LIMIT_ID:?}" --arg from "${STAGE_EMAIL_FROM:?}" '
  .d1_databases[0].database_id = $db |
  .ratelimits[0].namespace_id = $rate |
  .vars.EMAIL_FROM = $from
' wrangler.staging.example.jsonc > .env.staging.wrangler.jsonc

jq -e --slurpfile prod wrangler.jsonc '
  .name == "clandevagent-api-staging" and
  .routes[0].pattern == "agent-api-staging.clandev.id" and
  (.d1_databases[0].database_id | test("^[0-9a-f-]{36}$")) and
  .d1_databases[0].database_id != "00000000-0000-0000-0000-000000000000" and
  .d1_databases[0].database_id != $prod[0].d1_databases[0].database_id and
  (.ratelimits[0].namespace_id | test("^[1-9][0-9]*$")) and
  .ratelimits[0].namespace_id != $prod[0].ratelimits[0].namespace_id
' .env.staging.wrangler.jsonc >/dev/null
./node_modules/.bin/wrangler deploy --config .env.staging.wrangler.jsonc --dry-run
./node_modules/.bin/wrangler d1 migrations apply DB --remote --config .env.staging.wrangler.jsonc
./node_modules/.bin/wrangler deploy --config .env.staging.wrangler.jsonc
./node_modules/.bin/wrangler secret put WORKSPACE_KEY --config .env.staging.wrangler.jsonc
./node_modules/.bin/wrangler secret put RESEND_API_KEY --config .env.staging.wrangler.jsonc
./node_modules/.bin/wrangler secret put DEFAULT_AI_API_KEY --config .env.staging.wrangler.jsonc
./node_modules/.bin/wrangler deployments status --config .env.staging.wrangler.jsonc
curl -fsS https://agent-api-staging.clandev.id/api/v1/health
```

For an approved vision session in staging, make a second copy of the staging overlay with the two variables below. `FREE_VISION_DAILY_IMAGES` is a UTC-day **image count** shared by that Worker, rather than a provider billing cap. The per-account-user limit is six images per UTC day, with at most three JPEG/PNG images per request and 4 MiB combined. Use `1` for the dedicated quota test and an operator-approved value for multi-device QA. Return to the off-by-default staging overlay when vision testing ends. [Wrangler environments and bindings](https://developers.cloudflare.com/workers/wrangler/configuration/) · [Cloudflare free usage limits and reset](https://developers.cloudflare.com/workers-ai/platform/pricing/)

```bash
jq '.vars += {
  FREE_VISION_MODEL: "@cf/mistralai/mistral-small-3.1-24b-instruct",
  FREE_VISION_DAILY_IMAGES: "1"
}' .env.staging.wrangler.jsonc > .env.staging.vision.wrangler.jsonc
./node_modules/.bin/wrangler deploy --config .env.staging.vision.wrangler.jsonc --dry-run
# After staging authorization and confirmed account allowance.
./node_modules/.bin/wrangler deploy --config .env.staging.vision.wrangler.jsonc
```

### Staging Android binary

The downloadable candidate embeds `https://agent-api.clandev.id/api/v1` and is suitable for post-rollout smoke on an approved test account. Prepare a separate signed APK from a disposable source checkout for pre-rollout staging. In that checkout only, change the Android package to `id.clandev.agent.staging`, the scheme to `clandevagent-staging`, the display name to **ClandevAgent Staging**, and replace the one production release API literal in `apps/mobile/src/lib/api.ts` with `https://agent-api-staging.clandev.id/api/v1`. The staging package keeps its Android app data separate from the release app. `EXPO_PUBLIC_API_URL` applies to development and cannot switch a compiled release. Run `npm ci`, `npx expo prebuild --platform android --no-install`, and the ARM Gradle build with staging signing credentials. Confirm the staging package, version, approved staging certificate, and staging URL in the binary. The checked-in APK verifier is for the production package and endpoint. Keep the staging artifact distinguishable by name and package.

### Staging acceptance

- Baseline with vision off. Register and sign in with an approved staging email, send and regenerate text, attach a document, check Drop Doc, and verify Free advertises image mode `unavailable`.
- On the approved vision run, upload the synthetic QA screenshot, ask for its reference code and shapes, and confirm the returned result against the image. Ask a follow-up with no new image. Regenerate once and compare the vision-call count or quota before and after. A cached observation should be reused. Send an image-only message in a clean run.
- With the staging daily count set to one, upload a different synthetic image after the first inference and confirm `vision_quota_exceeded`. Use a second authenticated test account to verify attachment isolation and account-wide quota behavior. Confirm unauthenticated requests receive 401, invalid MIME headers are rejected, oversized images are rejected, and copied diagnostics contain no image data or credentials. Run retry-on-provider-error against the local fault fixture to avoid deliberately disrupting Cloudflare.
- Re-run the original flower task, `coba buatin sample html dengan animasi bunga mekar.` Confirm real plan logs, diff review, apply, preview and replay, and undo. Open an existing 1.0.6 synthetic project and verify edits and exports survive reopening.

## Physical Android checklist

**Manual status: pending.** Run on a physical ARM64 phone, preferably with a second device for 32-bit ARM or a different Android version. Record device model, OS, APK checksum, backend hostname, and each result.

| Check | Expected on the device |
| --- | --- |
| Install or update | Verify checksum. On an approved test device with 1.0.6 installed, Android offers **Update** for the production-targeted 1.0.7 APK and keeps app data. For staging use its separate package. |
| First-run registration and login | Enter both password fields, use the visibility control, and open the keyboard. The focused field and submit button remain usable. Verify OTP and session restore without recording real credentials. |
| Native camera capture and permissions | With an authorized staging vision model, deny camera permission first and check that the app remains usable. Grant it from Settings, reopen the camera, retake once, and attach the final photo. With Free vision disabled, the UI explains that images are unavailable for that route. |
| Gallery, previews, and removal | Select a synthetic screenshot, expand its thumbnail, return to the composer, and remove or replace it. Confirm it is absent from the message after removal. |
| Upload interruption | In staging, interrupt a synthetic upload once and retry. The progress UI recovers and the message shows one attachment. |
| Chat and Markdown | Stream a reply with a table, checklist, code fence, and long text. Verify scroll, composer and keyboard behavior during streaming. |
| Project creation and editing | Create a web starter, open a file, edit and save, then reopen it and verify persistence. |
| Code Agent and live preview | Run the flower request above. Check activity, open the diff, apply after review, and confirm bloom and replay in the embedded preview. |
| Rollback and ZIP export | Undo an applied change and verify the file and preview reflect the prior state. Export a ZIP, open it locally, and confirm the expected saved files are present. |

Where ADB is available on an approved device, use `adb install -r /absolute/path/to/ClandevAgent-1.0.7-arm.apk`. A successful install and a signed build answer different verification questions. No device was connected during release preparation.

## Production deployment and publication

Proceed after staging sign-off, physical-device sign-off, and explicit approved production change. Use a reviewed commit and the exact signed candidate checksum. Capture the current API and website Worker version IDs again. The verified databases are already migrated, so the rollout has no production migration command. Keep `FREE_VISION_MODEL` and `FREE_VISION_DAILY_IMAGES` absent and preserve the existing secret values. Use exact configuration paths and compare their bindings before deployment.

```bash
cd deploy/cloudflare
./node_modules/.bin/wrangler deployments status --name clandevagent-api
./node_modules/.bin/wrangler deployments status --name clandev
./node_modules/.bin/wrangler d1 migrations list DB --remote --config wrangler.jsonc
./node_modules/.bin/wrangler deploy --config wrangler.jsonc --dry-run

# Run only after production approval.
./node_modules/.bin/wrangler deploy --config wrangler.jsonc
curl -fsS https://agent-api.clandev.id/api/v1/health
./node_modules/.bin/wrangler deployments status --name clandevagent-api
```

Before publishing the APK, use the approved synthetic production account to verify login, a streamed text response, Code Agent review and preview, and the disabled Free vision profile. Monitor upstream status, 429 recovery, and protected server logs. Confirm that an old 1.0.6 client can still sign in and read a workspace. Review the candidate’s release notes and checksum. Once the approved release commit is published to GitHub, create a draft first:

```bash
gh release create v1.0.7 \
  tmp/release-107/ClandevAgent-1.0.7-arm.apk \
  tmp/release-107/ClandevAgent-1.0.7-arm.apk.sha256 \
  --repo clandestinedev/ClandevAgent --draft --target "${RELEASE_SHA:?}" \
  --title 'ClandevAgent 1.0.7 for Android' --notes-file deploy/RELEASE-NOTES-1.0.7.md
```

Compare the uploaded digests with the local files. Publish only after the approval and smoke gates. [GitHub release documentation](https://docs.github.com/en/repositories/releasing-projects-on-github/managing-releases-in-a-repository)

```bash
gh release view v1.0.7 --repo clandestinedev/ClandevAgent --json assets,targetCommitish,isDraft
gh release edit v1.0.7 --repo clandestinedev/ClandevAgent --draft=false --latest
```

After GitHub serves and verifies the APK, update the separate `clandev` website source. In its `next.config.ts`, advance the `/clandevagent.apk` target to the exact published asset. In `components/site-pages.tsx`, update the Android version, the actual APK size, and the release notes link. Check the Indonesian and English product pages. Run the website deployment only under the approved release change, then download through the public redirect and compare with the signed candidate checksum. [Cloudflare deployment commands](https://developers.cloudflare.com/workers/wrangler/commands/workers/)

```bash
# Run from the separate clandev website checkout after the two source updates.
npm run typecheck
npx --no-install opennextjs-cloudflare build
npx --no-install opennextjs-cloudflare deploy
curl -fSL https://clandev.id/clandevagent.apk -o /tmp/ClandevAgent-1.0.7-public.apk
sha256sum /tmp/ClandevAgent-1.0.7-public.apk
```

## Rollback

1. Pause APK publication and the download-site change if they are still pending. Record the active failing version and preserve diagnostic metadata.
2. With rollback authorization, point the API Worker at the last healthy version captured in preflight. The baseline observed in this preparation is shown below. Verify health and use the authorized test account to check sessions, chats, and project files. Leave D1 and Durable Object data in place. For a future deployment that enables production vision, establish a rollback version that already excludes private image observations from the chat API response before enabling that feature.
3. If the site redirect was updated, roll back the separate `clandev` Worker to its recorded prior version and verify the public APK URL and checksum. Set 1.0.6 as latest on GitHub if 1.0.7 was already published and the app release is being withdrawn. Keep release artifacts for diagnosis.

```bash
cd deploy/cloudflare
./node_modules/.bin/wrangler rollback 509984e5-7e33-45b2-911f-bff8d45ef911 --name clandevagent-api
curl -fsS https://agent-api.clandev.id/api/v1/health
./node_modules/.bin/wrangler deployments status --name clandevagent-api
# Only if the public download was changed.
./node_modules/.bin/wrangler rollback 7a88b2e3-0404-437d-996f-18b9d89eedaf --name clandev
# Only if the Android release was already published and must be withdrawn from Latest.
gh release edit v1.0.6 --repo clandestinedev/ClandevAgent --latest
```

Android devices that already installed version code 8 cannot normally update back to version code 7. If a client rollback is necessary, build the last known-good client with the same package and signing certificate and a fresh version code above 8. This preserves the normal update path and app data. [Cloudflare rollback behavior](https://developers.cloudflare.com/workers/configuration/versions-and-deployments/rollbacks/) · [Android version-code rules](https://developer.android.com/studio/publish/versioning)

## Verification record

| Check | Result |
| --- | --- |
| Production health, GitHub and download redirect | Read-only checks passed. All still point to 1.0.6. |
| D1/Alembic and Durable Object migrations | Remote D1 reports no pending migrations. No migration files or production storage bindings changed. |
| Worker automated regressions | 31 passed. Two opt-in integration cases were excluded from the default run and exercised separately. |
| FastAPI on fresh isolated PostgreSQL | 58 passed after applying all Alembic migrations. |
| Mobile type check, render tests and Expo web export | Passed on the 1.0.7 candidate. |
| Isolated live vision adapter | Mistral returned HTTP 200 on the existing Free account, read the screenshot reference, and identified both shapes and colors. Follow-up context and the lack of additional vision calls on cached retry were verified in the local Worker. |
| Isolated quota and failure handling | Miniflare covers allowance enforcement, observation reuse and text fallback after an upstream HTTP 429. |
| Upgrade and rollback compatibility | Rebuilt v1.0.6 and the candidate on the same isolated local D1 and Durable Object stores, then switched back and forward. The same session, existing chats, new messages and attachments, project files, and changesets survived. The flower changes applied, passed checks, and were undone. |
| Android signed ARM build | Verified the 33,527,716-byte APK, package `id.clandev.agent`, version code 8, both ARM ABIs, v1/v2/v3 APK signatures, and the published 1.0.6 signing certificate. The copied candidate passed its [SHA-256 check](../tmp/release-107/ClandevAgent-1.0.7-arm.apk.sha256). |
| Physical device QA | Pending. |
| Staging and production deployment | Awaiting staging setup and explicit production approval. |
