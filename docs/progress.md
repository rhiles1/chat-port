# Local demo handoff

## G0 · Foundation

Fresh checkout under C:\Users\user\repos\modelport. Git init on main, no prior remote or matching GitHub repo (gh api returned 404). gh api user confirmed rhiles1. Using existing configured Git identity. Docker Desktop started using docker desktop start --detach. docker info confirmed Linux x86_64 engine 28.0.4, Compose v2.34.0, 311 GiB host space free, no ModelPort networks or volumes. Get-NetTCPConnection and docker ps showed 8080 and 18080 available. Leave existing services alone.

Run docker build -t modelport-contracts contracts to check the example events. The three path owners in AGENTS.md share feature/local-demo after the baseline. Integration uses a separate Compose project on 18080 before final verification on 8080.
