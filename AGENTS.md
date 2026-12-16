# ModelPort · local demo only

Read contracts/openapi.yaml and the fixtures first. Keep the reply solely in Java's DemoChatProvider (fixtures and test assertions excepted). Never connect a model or publish an image. Bind web to loopback. Keep transcripts in IndexedDB only. Never log bodies, cookies, full IPs or credentials.

Master owns the contract, root docs, verification/, verify.ps1, Git, reviews, integration and normal stack. Work concurrently on short-lived branches using disjoint paths. Only master stages, commits, pushes or starts the normal stack in a shared checkout. Java owns backend/, Angular owns frontend/, infrastructure owns ops/, compose.yaml and e2e/. Coordinate changes to shared interfaces through master. Use separate Compose project names, volumes and loopback ports for tests. Preserve unrelated resources.

Update goals.json and docs/progress.md at handoffs. Review staged paths and content, check secrets and git diff --cached --check. Use Conventional Commits and private rhiles1/modelport only. Report actual commands, failures, evidence and remaining work. Reopen goals if regressions appear.
