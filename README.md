# ModelPort

ModelPort streams replies from **Gemma 3 12B** through Spring Boot and Nginx into an Angular workspace. The optional GPU profile runs Ollama on a private Docker network with cloud features disabled. The base configuration runs the deterministic Java demo. No hosted inference, account or API key is required.

Open [Inside ModelPort](http://localhost:8080/info) or select **Tech stack** in chat. Select a layer to trace a message from Angular to Ollama. **Print** includes all four layers and a measured GPU run on one sheet. The status comes from the active provider. The benchmark describes a previous run on the hardware shown.

The [public AWS demo](https://chat.robhiles.com/) runs the Java provider and streams **Hello, world!** Start as a guest or choose **Sign in**. Cloudflare Tunnel connects the site to AWS. Turnstile checks new guest sessions and email code requests. See the [privacy notice](https://chat.robhiles.com/privacy) and [deployment and recovery guide](docs/hosting.md).

## Sign-in and synced chats

Anyone can choose **Sign in with Google** or enter an email address and choose **Send code**. Enter the six-digit code in the same browser within ten minutes. Google sign-in requests an account identifier and email through OpenID Connect. Both options open the same account for an exact Gmail address. For other domains, keep using the same method to reopen your history.

Signing in creates your account on first use. Your profile name, theme, and signed-in conversations follow that account across browsers. **Sign out** closes the app session and leaves your Google session alone.

Guest history stays in the current browser. Choose **Account settings → Copy guest chats** to copy conversations from that browser on this site into your account. Originals remain on the device. Chats on localhost and chat.robhiles.com belong to separate sites. Sign-in never silently uploads guest history.

Account history refreshes on return to the app. Completed, stopped, failed and interrupted turns save when the request ends. Leaving during a stream can lose the unfinished turn. If two devices edit the same chat, save a copy or reload instead of overwriting the other version. The hosted demo supports up to 500 chats and 8 MiB of saved requests per account, with up to 500 turns and 1 MiB per chat. Deletion removes the synced chat from the active database. Existing encrypted backups age out separately.

### Test email delivery locally

By default localhost stays in guest mode. For a disposable email development environment, start a separate Compose project from PowerShell. Use synthetic addresses only. All codes in this environment are visible to anyone with access to the local inbox.

```powershell
$env:MODELPORT_PORT = '18090'
docker compose -p modelport-inbox -f compose.yaml -f compose.mailpit.yaml up -d --build --wait
Remove-Item Env:MODELPORT_PORT
```

Open [development chat](http://localhost:18090/) and [Mailpit](http://127.0.0.1:8025/). Sign in with a test address such as `reader@example.test`. Mail stays on this workstation. Stop the test project with `docker compose -p modelport-inbox -f compose.yaml -f compose.mailpit.yaml down`.

## Run on Windows

Use Docker Desktop with Linux containers and Compose v2. Run the commands in PowerShell from the repository root. The initial build downloads dependencies and container images.

### First-time Gemma setup

The local profile requires NVIDIA GPU access in Docker. Tested on an RTX 4070 Ti SUPER with 16 GB VRAM, 32 GB system RAM and 15 GiB assigned to Docker. Keep space for the runtime image and an 8.2 GB copy of the installed model. The source is [Ollama Gemma 3 12B](https://ollama.com/library/gemma3:12b) Q4_K_M under the [Gemma Terms of Use](https://ai.google.dev/gemma/terms). This checkout imports the verified Ollama 0.40.22 Windows package. Run `ollama list` first. If it is missing, review the terms and install with `ollama pull gemma3:12b`.

The one-shot importer checks the pinned manifest and all seven blob digests. It reads only model files, has no network, and can be rerun. Set `$env:MODELPORT_MODELS_DIR` if the models are outside `$HOME\.ollama\models`. A changed upstream package requires reviewing the new manifest before importing. No Windows Ollama process is required after import.

```powershell
docker compose -f compose.yaml -f ops/local.yaml --profile local run --rm --no-deps import-model
if (-not (Test-Path .env)) { Copy-Item .env.example .env }
```

The two lines in `.env.example` select the GPU profile for subsequent commands on Windows. If you have an existing `.env`, merge those settings by hand. This workstation is already configured.

### Start or restart

```powershell
docker compose up -d --build --wait
docker compose ps
```

Look for **Gemma 3 12B** in the composer. A cold start can take about a minute. Ollama keeps the model in GPU memory for 15 minutes after use. Check GPU allocation during generation with `docker compose exec ollama ollama ps`. If the model is unavailable, start the runtime and choose **Check again**. The app never falls back to a different model.

Open [localhost:8080](http://localhost:8080). Type a message and press Enter. Shift+Enter inserts a new line. Stop or Esc interrupts a reply. Retry sends a fresh request. Ctrl+K searches local conversations and Ctrl+/ shows the shortcuts. Use the menu beside the chat title to rename, export Markdown or JSON, or delete a conversation.

If the port is busy, set `$env:MODELPORT_PORT = '8081'` in that shell before startup and open [localhost:8081](http://localhost:8081). Keep using the same hostname and port to see the same browser history. Remove the override with `Remove-Item Env:MODELPORT_PORT` when finished.

To stop and preserve the database and its credentials, run

```powershell
docker compose down
```

### Switch to the demo

Stop the local stack with `docker compose down`, then run `docker compose -f compose.yaml up -d --build --wait` for the Java demo. Check its status under **Tech stack**. This selects only the four base services. Use `docker compose -f compose.yaml down` and then the regular start command above to restore Gemma. Do not use `down -v` on your normal project. It deletes the stored data, credentials and imported weights.

## What stays local

- Only Nginx publishes a port, on 127.0.0.1. It serves the Angular build and forwards same-origin API calls to Spring Boot. Local HTTP uses host-only HttpOnly SameSite=Strict cookies with Secure off. POST requests require matching Origin and CSRF protection.
- Guest conversation text and partial replies live in this browser's IndexedDB. Clearing site data erases guest history. Exports are plain local files. Signed-in history lives in PostgreSQL.
- Each send passes the latest complete turns and new text to the local API. Limits are 4,000 UTF-16 units per message, 31 messages, 16,000 units total and 64 KiB of JSON. The UI flags omitted turns. Interrupted replies remain visible and never resume automatically.
- Gemma uses 8,192 context tokens and at most 512 generated tokens. A conservative 7,000-byte UTF-8 input budget reserves space for formatting and output. Earlier chats remain accessible. Starting a new chat keeps demo turns out of Gemma's context.
- Redis holds guest sessions for 30 minutes and account sessions for 24 hours. A Redis restart ends sessions. PostgreSQL stores request IDs, owner references, provider, status and timestamps separately from synced history. Deleting a chat leaves request metadata intact.
- The `db-data` and `db-auth` volumes belong together. The first start generates a random database password shared with the API through a read-only mount. Keep both volumes when stopping. Redis is ephemeral.

## Verify

```powershell
.\verify.ps1
```

The runner builds and tests the contract fixtures, runs Maven with disposable PostgreSQL and Redis, runs Angular tests, then builds a fresh four-service project. It checks HTTP streams through Nginx, runs real Chromium sessions, compares their request IDs with PostgreSQL, inspects Redis and logs, interrupts the test API and Redis, and checks persistence across Compose down/up. Google tests use locally signed tokens and intercepted browser requests. Mailpit exercises email sign-in across browser sessions. The runner removes only its generated projects and volumes. Normal services can stay running.

Use `.\verify.ps1 -Port 18082` if the default test port 18080 is busy. Use `.\verify.ps1 -IntegrationOnly` for the integration portion. Screenshots and request timings stay under the printed `e2e/test-results/` directory and are ignored by Git.

See [the API contract](contracts/openapi.yaml), [verification notes](docs/progress.md) and [goal ledger](goals.json).

After import, run `.\verify-local.ps1` to exercise real Gemma on port 18082. It uses a disposable stack with its own database and runtime, sharing only the read-only `modelport_model-cache` volume. It exercises streaming, a context-dependent answer, Stop, an Ollama outage, recovery and restart. Allow enough GPU memory for the test runtime. If necessary stop the normal stack first and start it again afterward.
