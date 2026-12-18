# Chatport handoff

Verified on Windows with Docker Desktop, 2026-12-16. See the [README](../README.md) for commands and the [goal ledger](../goals.json) for revisions. Timing measurements below are from real HTTP traffic and rendered text.

## G0

The checkout is isolated at `C:\Users\user\repos\modelport`. Git and GitHub checks found no prior project, remote or matching repository. `gh api user --jq .login` returned rhiles1. Retained the configured Git author. Started Docker Desktop with `docker desktop start --detach`. Linux x86_64 engine 28.0.4, Compose v2.34.0 and 311 GiB free. Ports 8080 and 18080 were clear.

Both fixtures passed `docker build -t modelport-contracts contracts` at 21134d4. Swagger Parser validated OpenAPI 3.1 and four routes. Created rhiles1/modelport with `gh repo create rhiles1/modelport --private --source=. --remote=origin`, verified private ownership and HTTPS origin, then pushed main. The Java, Angular and infrastructure workers used disjoint paths on feature/local-demo. Master reviewed and committed changes in [private PR #1](https://github.com/rhiles1/chat-port/pull/1).

## G1

The Docker Maven suite ran eight tests with real PostgreSQL and Redis. It covered playback, stop, transport disconnect, guest expiry, ownership, malformed input, duplicate IDs, metadata and stale recovery. Review fixed a double release on concurrent cancellation of a failed registration, an attempted JSON error after SSE headers, and blank Unicode input. Repeated disconnect checks produced a canceled row without the earlier Spring conversion warning.

## G2

The Docker production build and 18 Angular tests passed. Tests cover split UTF-8, combined frames, interrupted streams, local history, exports, context limits, UI and error recovery. Cross-review led to lone-CR parsing, asynchronous IndexedDB readiness and focus fixes. Desktop light/dark views, mobile drawer and narrow layouts were inspected. With storage denied, the UI showed a warning and still accepted messages.

## G3

`docker compose config -q` and the test overlay validated. `docker compose up -d --build --wait` started all four services. `docker compose ps` and `docker inspect` showed one host binding, 127.0.0.1:8080 to web:8080. The API reported UP at its internal /actuator/health, pg_isready accepted connections and redis-cli returned PONG. Redis is ephemeral, without a password, on the internal storage network only. The PostgreSQL password is generated in the paired volume.

## G4

`.\verify.ps1` runs against disposable projects. Direct stream 79e259bd-b5b9-4831-ac1a-b4c0794d2b41 started at 18 ms, delivered deltas at 414, 815 and 1215 ms and finished at 1221 ms. A second stream canceled at 422 ms after just one delta. Origin, CSRF, payload, duplicate and cross-guest rejection checks passed.

Four Chromium scenarios covered two messages, incremental display, copy, Stop and subsequent send, reload and retry, mobile navigation, search, rename, JSON and Markdown downloads, deletion and clearing history. A DOM observer recorded the first two full replies through Nginx.

| Request UUID | First delta (epoch ms) | Second | Third |
| --- | ---: | ---: | ---: |
| 00fadc22-4dcf-4315-ab78-d4be18f6d5f8 | 1797426686557 | 1797426686956 | 1797426687357 |
| 7f6253d0-5e36-4d71-96fd-ca30060c60b1 | 1797426688332 | 1797426688733 | 1797426689133 |

The initial recovery check could match an earlier reply. It now waits for the exact turn and checks the outage response. Redis restart produced a new guest reference. API downtime produced HTTP 503, no silent replay and successful recovery on the next manual send. The guest reference survived the API restart. PostgreSQL contained exactly the 14 observed IDs and terminal states across a normal down/up. Redis session values and expiries passed inspection. The privacy checks found no test text or cookies in server metadata or logs.

## G5

Cross-review findings are addressed above. Windows Chrome 158 at [localhost:8080](http://localhost:8080) showed the first chunk at 437 and 415 ms, finishing at 1253 and 1232 ms from each request. Reload and reopening preserved both replies. PostgreSQL recorded both request IDs as completed by demo (1cec12d2-bd22-44ea-839d-952451e0573f and eb1ecfcf-9110-465b-a9ac-bbcbd5d6f311). No external browser requests or page errors were observed. Repeated the README stop and start commands and confirmed both records persisted.

The ledger refers to the tested source and verification runner at fbc1613. The handoff commit changes documentation and ledger only. Verify the final integration SHA and private status with `git rev-parse HEAD`, `git status -sb` and `gh repo view rhiles1/chat-port --json visibility,defaultBranchRef`.

## L0

Before changes, Docker Compose reported four healthy services and the Windows Chrome smoke test rendered the demo in two turns at localhost:8080. Existing PostgreSQL records and the browser origin are preserved. The machine has a Ryzen 7 9700X, about 32 GB RAM, 288 GiB free and an RTX 4070 Ti SUPER (16 GB). Docker Desktop reported 16 CPUs and 15.2 GiB RAM. The GPU test exposed /dev/dxg. Ollama lists Gemma 3 12B, Q4_K_M, 8.2 GB, native 131072 context, Gemma Terms of Use. Reuse those files. Keep inference local and the original demo for regression testing.

## L1

The Java provider uses the private Ollama chat API. Flyway V2 keeps earlier rows and allows the new provider tag. The Docker Maven suite passed 14 tests, including the transport fixture for cancellation, malformed data, UTF-8, output limits and upstream failure. Fixture results are separate from the live inference evidence below.

## L2

The production build and 21 Angular tests passed. The composer shows the selected model and exposes a manual availability check. The client enforces the byte budget and shows when past turns are omitted. Cold startup was long enough to warrant a waiting notice. Browser checks included the desktop and mobile layouts.

## L3

The Windows checkout selects the local Compose profile through the ignored .env. The isolated importer verified all seven local Gemma blobs and published both manifest layouts. Ollama originally failed to list a read-only volume missing the manifests-v2 directory. Reimport and restart verified the fix. Docker inspection confirmed a read-only cache, no published model port and an internal inference network shared only by the API and Ollama. The 8,192-token runtime used 8.4 GB and reported 100% GPU on the RTX 4070 Ti SUPER.

## L4

The updated demo passed .\verify.ps1 including four Chromium scenarios, direct HTTP checks, Redis and API recovery and all 14 metadata records across restart. The live .\verify-local.ps1 run used an isolated five-service stack on port 18082. The model described a juniper tree, answered Tokyo to a second question and recalled Juniper-482 without the code appearing in the follow-up. Chromium observed 53 updates over 5.56 seconds for the first reply. Its first text took 85.1 seconds while other tests were running. The next two replies began at 413 and 360 ms. The fourth request stopped mid-generation and PostgreSQL confirmed cancellation. During an actual Ollama outage bootstrap kept the model tag with availability false. An explicit check restored readiness, the next prompt returned 42, and all five IDs and outcomes survived down/up.

Review tightened the recovery assertion, corrected cancellation timing and bounded the test waits. The application and test revision is 3c6f2c0. The handoff commit updates only the ledger and documentation.

Windows Chrome at http://localhost:8080 on the normal stack recorded 60.17 seconds to first text on a cold load and 56 visible updates over 2.73 seconds. The next two replies started at 330 and 366 ms. The follow-up recalled the original codename after the unrelated question. Stop succeeded, then a new send returned 42. All five request IDs matched PostgreSQL and the seven earlier demo records remained intact. The Windows profile uses docker compose up -d --build --wait and docker compose down. See the README for full setup, demo selection and tests.

## P1

The engineering overview at /info uses the active provider's bootstrap status and labels the L4 timings as historical measurements. Windows Chrome on the normal stack showed Gemma 3 12B ready. Desktop and mobile checks covered light and dark themes, layer selection, chat navigation and an unsent draft preserved in its original tab. Chrome produced one Letter page with all four layer descriptions. Only the web service needed rebuilding with `docker compose up -d --build --no-deps --wait web`.

At a1c4c61, .\verify.ps1 passed 14 Java tests, 21 Angular tests and five Chromium scenarios on the isolated demo stack. The new scenario loads /info through the chat link, reloads the route directly, selects every layer, checks print visibility and 320 px layout, then returns to chat without a POST.

## H1

[PR 4](https://github.com/rhiles1/chat-port/pull/4) merged at 741873d after [Linux verification](https://github.com/rhiles1/chat-port/actions/runs/49837304904). PowerShell verification passed 20 Java tests, 33 Angular tests and five Chromium scenarios locally. Earlier failures exposed test storage shared across cases, a cancellation race and shell expansion in Redis inspection. The final run exercises all three fixes.

The hosted overlay served /info and demo bootstrap locally, set Secure cookies and rejected both an unexpected host and missing or invalid Turnstile verification. A network-isolated test ran the release script with stub AWS and Docker commands and a local HTTP fixture. Failure on the second activation reactivated the first revision and preserved the current symlink. This was a simulation. Terraform reported no drift. Anonymous HTTPS requests to chat, /info and bootstrap redirected to Cloudflare Access. The Vercel résumé returned 200 after the apex redirect.

The [main release run](https://github.com/rhiles1/chat-port/actions/runs/49838488041) records deployment status independently. See [operations](hosting.md) for rollback, backup checks and limitations.

## H2

The first main release passed both jobs and activated 741873d on EC2. SSM reported four healthy containers. The origin returned 403 for an unrelated host and for guest creation without valid Turnstile verification. A signed-in Chrome session at chat.robhiles.com showed Cloudflare verification, a partial greeting and the completed Java reply. The overview showed Demo ready. PostgreSQL recorded one completed demo request. An on-demand AES256-encrypted backup restored into an isolated PostgreSQL 17 container with one request and two successful migrations. The test container and downloaded dump were removed.

ECR flagged Alpine packages in the first release. At 32f97b5 the patched API and minimal Nginx image passed another local kind run with events at 38, 424, 824, 1225 and 1231 ms. Inspect the scan for each new image digest after release.

## K1

At d5165d5, `./deploy/kind-check.ps1` passed with kind 0.33.0, Helm 4.3.3 and kubectl 1.37.0. The four containers were ready with zero restarts. The loopback stream produced five events at 44, 428, 828, 1230 and 1247 ms. PostgreSQL recorded completion and Redis held one guest. The runner removed its cluster and kubeconfig. Docker Desktop required a kubelet setting for cgroup v1 and a single-platform image archive. Both are scoped to the disposable test.

## A1

At 1ac718f, isolated runs passed 33 Java tests, 46 Angular tests and six Chromium scenarios. The account scenario delivers codes to Mailpit, signs in two independent users and reopens a saved profile and conversations in a fresh browser context. Guest import requires a separate action and preserves the original browser copy. The HTTP tests cover cross-account requests, simultaneous edits, stale deletion, CSRF, body limits, large conversations and invalid turns. A nested Nginx location initially failed configuration validation. Both profiles now use a nested regex and allow the larger body only on the save route.

The AWS sender and recipient identities were verified in us-east-2. IAM Access Analyzer returned zero findings on the runtime policy. The first mail socket setup required an existing host identity, so Ansible now creates a dedicated group matching the API container GID. The mail socket, tunnel and backup timer were active after reapplying. The deployment keeps Cloudflare Access restricted to the approved address. See [operations](hosting.md) for SES sandbox restrictions, sign-out behavior and backup scope.

## A2

[Run 49850582910](https://github.com/rhiles1/chat-port/actions/runs/49850582910) deployed b8627de. The two ECR digest scans returned no findings. In Chrome the verified Cloudflare identity opened a new account without copying local history. A new chat survived a reload. Signing out returned to the original guest history. The account API returned 401 at the origin without an app session. An isolated restore from the encrypted backup matched the live account, chat, turn, request and migration counts.

The first SES code attempts were denied on the verified recipient resource. Include both the sender domain and the exact verified recipient identity in the role policy and constrain both with the FromAddress and Recipients conditions. Access Analyzer returned no findings, and IAM simulation denied an unrelated recipient and a different sender. The hosted sender then succeeded and SES recorded a send. The full email-code entry and replay tests ran against Mailpit and in the isolated Java suite.

## A3

At 54d09c0, `./verify.ps1 -Port 18086` passed 39 Java tests, 58 Angular tests and 18 Chromium scenarios. The suite used signed Google fixtures and isolated Mailpit accounts. It checked subject-based account linking, incorrect issuers and audiences, state consumption, session rotation, sign-in cancellation, required Turnstile actions and separate guest and account history.

The hosted Compose overlay with synthetic credentials passed `python verification/hosted.py --fixture-port 18179`. The probe checked the pages, login options, callback, PKCE, cancellation, replay rejection and private history through Nginx. A simulated deployment with Google disabled restored the preceding release. AWS IAM Access Analyzer reported zero findings on the updated runtime policy. Ansible installed both Google configuration files for the API UID with mode 0400. See [the hosting guide](hosting.md) for live checks and rollback.

## A4

The chat uses a compact sidebar, a single greeting and a shorter composer. Email and Google share one sign-in dialog. Account and guest storage details remain in the privacy notice. Chromium checks cover the desktop and mobile workspace, a failed send, a fresh verification token on retry and the code-entry screen. Mailpit exercises actual codes for separate local accounts.

In us-east-2, SES granted production access. The runtime role permits only the verified sign-in sender and no longer reads the former recipient setting. Terraform changed three resources in place. IAM Access Analyzer returned zero findings. Ansible updated two tasks without failures. The production mail socket rejected invalid input and SES accepted a delivery to the [AWS mailbox simulator](https://docs.aws.amazon.com/ses/latest/dg/send-an-email-from-console.html).

Tests cover first-time sign-in, cooldowns, independent browsers, bounded delivery, sender errors, simultaneous Google and email sign-in, deletion and account isolation. The V6 rehearsal preserved all three synthetic account IDs and moved only the non-Gmail Google contact. See [the hosting guide](hosting.md) for the V6 rollback limits.

[Run 49875700999](https://github.com/rhiles1/chat-port/actions/runs/49875700999) deployed f478d83. The hosted email form reached code entry for the AWS simulator. SES reported one send and one delivery in the verification window. Guest chat streamed its expected response. The existing account and both saved conversations survived the migration.

## A5

At 167c31b, Account settings keeps the signed-in address, Appearance and Sign out. The profile editor and guest import flow are removed. Theme selection previews immediately, saves without a submit button and preserves any existing display name. Failed writes restore the last saved preference. A change of account discards any queued choice.

All 63 Angular tests and the production build passed. An isolated Chromium check at widths of 320, 375 and 1366 pixels used a delayed account response. The dialog fit at all three sizes, rapid changes sent only the first and final choices, and the final choice persisted after closing and reloading. The Mailpit browser test checks persistence with a second browser and verifies that guest history stays separate.

## P2

At 5778b4c, NGINX serves the [technical résumé](../frontend/public/Chatport-Technical-Resume.pdf) directly at `/info` and `/info/`. Page one covers the Angular and Spring Boot application, HTTP streaming, storage and sign-in. Page two covers the deployed EC2 instance, Cloudflare Tunnel, NGINX, containers, CI/CD, monitoring and PostgreSQL recovery. The [source](build_resume.py) and the [rebuild instructions](../README.md#update-the-technical-résumé) are in the repository.

Two builds produced identical bytes. Poppler rendered both pages for review. Text extraction confirmed the stack, page bounds, links and bookmarks. The local web server returned the full file, HEAD metadata and 206 byte ranges. Chromium opened the PDF from chat and the mobile privacy notice, preserving an unsent draft without posting a request.

A separate hosted Compose fixture passed the PDF, bootstrap and sign-in checks. The activation check passed against that fixture and the preceding HTML release on the live host. The deployment script supports both formats so reverting the release also restores its previous overview.

## B1

At ce27ff4, guests and members can stream randomized Latin text or bring a provider key. The four-service project defaults to Demo. The picker searches 25 text models, offers per-model reasoning levels and shows which sends will use a key. Keys stay in tab memory between requests. A change of key or live destination starts a fresh conversation. Reopening an unrelated chat requires a choice before sharing recent turns with a provider.

NGINX forwards the key only on the exact stream POST. Spring checks a fixed catalog, sends each key in the selected provider’s native header and translates visible text into the existing SSE format. The database migration permits three more provider families in request metadata. The code limits concurrency, closes canceled upstream requests and never retries a generation automatically.

`./verify.ps1 -Port 18086` passed 60 Java tests, 78 Angular tests, 33 guest and public Chromium tests and two Mailpit account tests. The suite includes cancellation, cross-tab sign-out, older-chat consent, quota errors, exports, PostgreSQL and Redis recovery. The hosted Compose fixture and `./deploy/kind-check.ps1` also passed.

A separate internal Docker network routed the three provider hostnames to an HTTPS test server with a disposable trust store. All 113 model and reasoning combinations (including the model without an effort setting) reached the expected server. All three rejected-key cases returned safe error codes. Chromium streamed through the packaged web and API containers at widths of 320, 390 and 1440 pixels. Synthetic keys and hidden reasoning were absent from the inspected logs, database and browser storage. These tests used simulated upstreams. No live credentials or billable inference were used.

## Chatport

[Chatport](https://github.com/rhiles1/chat-port) uses a new wordmark and speech bubble icon. The product name appears in the chat and privacy pages, Markdown exports, sign-in templates and the [technical résumé](../frontend/public/Chatport-Technical-Resume.pdf). Both PDF pages were rendered and checked. The old PDF URL redirects to `/info`. The host installs the email template separately from the web and API release.

The Compose default remains `modelport` after a folder rename. `docker compose config` resolves the existing `modelport_db-data` volume, and a separate `-p` name selects a separate volume. Browser storage, cookies, HTTP headers and live resource names remain unchanged.
