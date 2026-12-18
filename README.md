# Chatport

[Chatport](https://chat.robhiles.com/) is a streaming chat app built with Angular, Spring Boot and NGINX. Try it as a guest, or sign in to sync conversations. The same model controls work either way.

- **Demo** streams a different selection of Latin sentences on each send. You can stop, retry and save chats without a key. Demo requests stay on the Chatport stack.
- **Live** uses your own OpenAI, Anthropic or Google Gemini API key. Select **Choose model** to search by name, filter by provider and set a supported reasoning level. Choose **Add key** to connect that provider. The provider determines model access and bills your usage. Selecting a model without its key leaves the composer in Demo. A failed live request shows an error and requires a deliberate retry.

The browser keeps keys in memory for this tab. Reloading, leaving chat or changing sign-in clears them. Each live request passes the matching key and recent chat context through Chatport to the selected provider over HTTPS. Use the key dialog only. Text pasted into a message becomes part of the transcript. Review [privacy](https://chat.robhiles.com/privacy) before sharing an earlier conversation.

See the [technical résumé](https://chat.robhiles.com/info) for the application stack and AWS deployment, or the [operations guide](docs/hosting.md) for delivery and recovery. The [model catalog](backend/src/main/resources/models.json) is shared by Spring and Angular. Review reasoning options against [OpenAI](https://developers.openai.com/api/docs/models), [Anthropic](https://platform.claude.com/docs/en/build-with-claude/effort) and [Google](https://aistudio.google.com/docs/thinking) when updating it.

## Sign-in and synced chats

Anyone can choose **Sign in with Google** or enter an email address and choose **Send code**. Enter the six-digit code in the same browser within ten minutes. Google sign-in requests an account identifier and email through OpenID Connect. Both options open the same account for an exact Gmail address. For other domains, keep using the same method to reopen your history.

Signing in creates your account on first use. Your appearance preference and signed-in chats follow your account across browsers. Under **Account settings → Appearance**, choose **Light**, **Dark** or **System**. Changes apply immediately and save automatically. **Sign out** closes the app session and leaves your Google session alone.

Guest history stays in the current browser. Signing in keeps guest chats separate. Sign out to see them again. Chats on localhost and chat.robhiles.com belong to separate sites.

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

The four-service stack needs no credentials or GPU. Existing checkouts that opted into the old GPU profile should stop that stack, set `COMPOSE_FILE=compose.yaml` and remove `COMPOSE_PROFILES=local` in their ignored `.env`. Keep the named volumes to preserve data.

The [Chatport repository](https://github.com/rhiles1/chat-port) keeps the original Compose project name `modelport` so a renamed checkout reuses its existing volumes. The `MODELPORT_*` environment variables, browser storage keys and API headers also stay compatible. To run a second checkout independently, use a different Compose project name and loopback port.

### Start or restart

```powershell
docker compose up -d --build --wait
docker compose ps
```

Open [localhost:8080](http://localhost:8080). Type a message and press Enter. Shift+Enter inserts a new line. Stop or Esc interrupts a reply. Retry sends a fresh request. Ctrl+K searches local conversations and Ctrl+/ shows the shortcuts. Use the menu beside the chat title to rename, export Markdown or JSON, or delete a conversation.

If the port is busy, set `$env:MODELPORT_PORT = '8081'` in that shell before startup and open [localhost:8081](http://localhost:8081). Keep using the same hostname and port to see the same browser history. Remove the override with `Remove-Item Env:MODELPORT_PORT` when finished.

To stop and preserve the database and its credentials, run

```powershell
docker compose down
```

Keep the database volumes when upgrading. Avoid `down -v` on the normal project.

## Chat data and limits

- Only Nginx publishes a port, on 127.0.0.1. It serves the Angular build and forwards same-origin API calls to Spring Boot. Local HTTP uses host-only HttpOnly SameSite=Strict cookies with Secure off. POST requests require matching Origin and CSRF protection.
- Guest conversation text and partial replies live in this browser's IndexedDB. Clearing site data erases guest history. Exports are plain local files. Signed-in history lives in PostgreSQL.
- Each send passes the latest complete turns and new text to Spring. Limits are 4,000 UTF-16 units per message, 31 messages, 16,000 units total and 64 KiB of JSON. The UI flags omitted turns. Interrupted replies remain visible and never resume automatically.
- A live request runs for at most 120 seconds and requests up to 4,096 output tokens. Stop signals the provider connection to close. The provider can still bill work already performed. Chatport never supplies a fallback key.
- Redis holds guest sessions for 30 minutes and account sessions for 24 hours. A Redis restart ends sessions. PostgreSQL stores request IDs, owner references, provider, status and timestamps separately from synced history. Deleting a chat leaves request metadata intact.
- The `db-data` and `db-auth` volumes belong together. The first start generates a random database password shared with the API through a read-only mount. Keep both volumes when stopping. Redis is ephemeral.

## Update the technical résumé

The [PDF](frontend/public/Chatport-Technical-Resume.pdf) is a dated snapshot shared by the AWS demo and the local stack. Edit [the source](docs/build_resume.py) and its edition date when the stack changes. On Windows with Segoe UI and Georgia installed, run these commands from the project root in a Python environment.

```powershell
python -m pip install reportlab==4.4.10
python docs/build_resume.py
```

Check both pages and commit the source and PDF together. Docker builds copy the file as a static asset. The browser tests check inline display, byte ranges and chat draft preservation at `/info`.

## Verify

```powershell
.\verify.ps1
```

The runner builds and tests the contract fixtures, runs Maven with disposable PostgreSQL and Redis, runs Angular tests, then builds a fresh four-service project. It checks HTTP streams through Nginx, runs real Chromium sessions, compares their request IDs with PostgreSQL, inspects Redis and logs, interrupts the test API and Redis, and checks persistence across Compose down/up. Google tests use locally signed tokens and intercepted browser requests. Mailpit exercises email sign-in across browser sessions. The runner removes only its generated projects and volumes. Normal services can stay running.

Use `.\verify.ps1 -Port 18082` if the default test port 18080 is busy. Use `.\verify.ps1 -IntegrationOnly` for the integration portion. Screenshots and request timings stay under the printed `e2e/test-results/` directory and are ignored by Git.

See [the API contract](contracts/openapi.yaml), [verification notes](docs/progress.md) and [goal ledger](goals.json).

For isolated development only, [the optional GPU profile](ops/local.yaml) has its own model importer and `verify-local.ps1` script. It requires the pinned weights and NVIDIA Docker support. The default project and AWS deployment run independently of this profile.
