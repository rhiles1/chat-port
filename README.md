# ModelPort

A local, guest-only Angular chat workspace. **Demo · Fixed response** streams the same greeting from Java in three chunks about 400 ms apart. No model, account or API key is involved.

## Run on Windows

Use Docker Desktop with Linux containers and Compose v2. Run the following in PowerShell from this checkout. The initial build downloads dependencies and base images. Java, Node, PostgreSQL and Redis run in containers.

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

## What stays local

- Only Nginx publishes a port, on 127.0.0.1. It serves the Angular build and forwards same-origin API calls to Spring Boot. Local HTTP uses host-only HttpOnly SameSite=Strict cookies with Secure off. POST requests require matching Origin and CSRF protection.
- Conversation text and partial replies live in this browser's IndexedDB. The current tab remembers its selection. Clearing site data erases history. Exports are plain local files. Unavailable browser storage can prevent changes from surviving a reload.
- Each send passes the latest complete turns and new text to the local API. Limits are 4,000 UTF-16 units per message, 31 messages, 16,000 units total and 64 KiB of JSON. The UI flags omitted turns. Interrupted replies remain visible and never resume automatically.
- Redis holds a guest reference for 30 minutes under a hashed key. After expiry or restart, an explicit send can establish a new guest. PostgreSQL keeps only the request ID, pseudonymous guest reference, provider, status and timestamps. Deleting a chat removes local text and leaves this metadata intact.
- The `db-data` and `db-auth` volumes belong together. The first start generates a random database password shared with the API through a read-only mount. Keep both volumes when stopping. Redis is ephemeral.

## Verify

```powershell
.\verify.ps1
```

The runner builds and tests the contract fixtures, runs Maven with disposable PostgreSQL and Redis, runs Angular tests, then builds a fresh four-service project. It checks HTTP streams through Nginx, runs real Chromium sessions, compares their request IDs with PostgreSQL, inspects Redis and logs, interrupts the test API and Redis, and checks persistence across Compose down/up. It removes only its generated projects and volumes. Normal services can stay running.

Use `.\verify.ps1 -Port 18082` if the default test port 18080 is busy. Use `.\verify.ps1 -IntegrationOnly` for the integration portion. Screenshots and request timings stay under the printed `e2e/test-results/` directory and are ignored by Git.

See [the API contract](contracts/openapi.yaml), [verification notes](docs/progress.md) and [goal ledger](goals.json).
