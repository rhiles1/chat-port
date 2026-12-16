# Operating the private demo

[Chat](https://chat.robhiles.com/) and [the engineering overview](https://chat.robhiles.com/info) share one Cloudflare Access application. Sign in with the approved email and the one-time code. On the first send, complete Turnstile if prompted. The Java demo streams **Hello, world!**. Local Ollama and the Windows chat history stay on the workstation.

## Request path

1. Cloudflare handles HTTPS and checks the email policy for the entire hostname, including the API. Access sessions last eight hours. Modify the exact-email allowlist on the ModelPort application to invite someone. Keep the default deny policy and the apex and www Vercel records intact.
2. The outbound `modelport-chat` tunnel connects to Nginx at `127.0.0.1:8080` on one EC2 t3.small in us-east-2. The security group has no inbound rules. Use AWS Systems Manager for administration.
3. Nginx serves Angular and proxies the stream to Spring. The API checks Host, Origin and CSRF. On guest creation it sends the Turnstile token to Siteverify and checks success, hostname and the guest action. The widget site key is public. Verification failures block new guests.
4. Guest transcripts live in IndexedDB. Spring Security authenticates account sessions using a hashed lookup key in Redis. PostgreSQL stores profile data, request metadata and signed-in conversations. Every read and write uses the authenticated owner. A second account ID check prevents stale tabs from saving under the wrong identity.

## Passwordless access

The perimeter stays in place for guests and signed-in users. A ModelPort sign-in is optional. Spring verifies the Access token signature, issuer, audience, expiry and approved email for the one-click shortcut. The email code path uses Amazon SES in us-east-2. Both paths sign in to the same normalized email. The application rotates CSRF at login and logout. Signing out of ModelPort alone leaves Cloudflare Access active. For shared devices also sign out of Access and clear any local guest data.

An email code is bound to the requesting browser. A pending code expires after ten minutes, five incorrect guesses or an API restart. Redis stores an HMAC proof. Issuance has a one-minute cooldown and limits per address, browser and deployment. The API acknowledges well-formed requests without disclosing address eligibility. A systemd socket restricted to the API group passes the code to a one-shot sender on the host. It accepts a single address and a fixed template. The instance role permits SES SendEmail from `signin@auth.robhiles.com` only to the configured recipient. Containers have no AWS keys.

The private rollout uses the SES sandbox. Verify the recipient and the `auth.robhiles.com` domain in us-east-2. Its DKIM records are DNS-only CNAMEs. Keep the single Access allowlist address, Terraform `TF_VAR_mail_recipient` and the `MODELPORT_MAIL_RECIPIENT` value in the encrypted SSM parameter `/modelport/accounts` aligned. That parameter is a three-line environment file. Its other keys are `MODELPORT_ACCESS_ISSUER` (the HTTPS team domain without a trailing slash) and `MODELPORT_ACCESS_AUDIENCE` (the app AUD tag). After a change, reapply Terraform, rerun Ansible and recreate the API. Check `systemctl is-active modelport-mail.socket` and the SES delivery metrics. Never send sign-in codes through a debug endpoint or print them in logs.

The default local stack has no trusted email delivery. The Mailpit exercise in the README uses separate containers and fake accounts. Never enable the local inbox on an Internet-facing deployment.

## Delivery and recovery

The [workflow](../.github/workflows/delivery.yml) runs `./verify.ps1` on pull requests and main. A successful main push or manual run on main can assume ModelPortDelivery through GitHub OIDC. No static AWS keys are required. Treat changes to workflows, build contexts and release files as privileged. Review them before merging.

* GitHub variables `MODELPORT_ROLE`, `MODELPORT_BUCKET` and `MODELPORT_INSTANCE` identify the target. [publish.sh](../deploy/publish.sh) builds SHA-tagged images in private ECR and uploads a five-file bundle with image digests to S3.
* The ModelPortDeploy SSM document invokes [release.sh](../deploy/release.sh) with a 40-character revision. It checks the bundle, loopback port and demo selection before activating Compose. Health checks, /info and bootstrap must pass before /opt/modelport/current changes. Switching can briefly interrupt streams.
* If activation fails the script tries to reactivate the previous revision. On the first release it removes failed containers and keeps named volumes. Inspect the SSM command status and `docker ps -a` before retrying. Never print environment files, cookies or secret values.
* For manual rollback, select a previously verified SHA with a retained S3 bundle and both ECR digests. Check database compatibility and take a backup first. Run ModelPortDeploy against the modelport-demo instance with Revision set to that SHA. Verify the symlink, container health and a signed-in chat. Revert the faulty change in Git before the next release. The rollback does not undo schema migrations.
* Each ECR repository retains 12 images. Monitor host free space and remove only images no longer needed for rollback. There is one server and no automatic failover.

## Infrastructure and credentials

[Terraform](../deploy/terraform) manages the instance, roles, network rules, private artifact bucket, ECR, release document, alarms and budget. The GitHub OIDC provider, private versioned state bucket, Parameter Store entries, Cloudflare configuration and GitHub variables were bootstrapped separately. Keep state and saved plans outside Git.

Use the modelport AWS profile in us-east-2. Initialize Terraform with the existing backend bucket `modelport-state-<project ID>-us-east-2` and the checked-in lock file. Set TF_VAR_ami to the deployed Amazon Linux 2023 x86_64 AMI and TF_VAR_subject to the repository's immutable GitHub OIDC subject prefix plus `:ref:refs/heads/main`. Confirm the prefix with `gh api repos/rhiles1/modelport/actions/oidc/customization/sub`. Review the plan, especially replacement and IAM changes, before applying. The instance has destroy protection in Terraform.

[Ansible](../deploy/host.yml) runs locally on EC2 at bootstrap. For rotation, update the corresponding Cloudflare credential and encrypted SSM SecureString (`/modelport/tunnel-token` or `/modelport/turnstile-secret`). Keep the matching public key in `/modelport/turnstile-sitekey`. In /opt/modelport on the host, download the current admin/host.yml from the private artifact bucket and run `ansible-playbook -i localhost, -c local host.yml`. Recreate the API container to pick up a replaced secret bind mount. Verify a new session before closing the maintenance window.

## Backups and monitoring

The systemd timer runs at 05:00 UTC. Run `systemctl start modelport-backup.service` to take a backup on demand. Check the unit result and the latest encrypted S3 object under backups/. Dumps expire after 14 days with a further one-day lifecycle for noncurrent versions. Redis, local chat text and database passwords are excluded.

Backups include personal email addresses and account conversations. Treat them as private data. For a restore drill, download a dump with an authorized operator profile into a private directory. Use a fresh isolated PostgreSQL 17 database and `pg_restore --no-owner --no-acl --exit-on-error -U modelport -d modelport` with the dump on stdin. Check counts in app_users, conversations, conversation_turns and chat_requests without printing contents. Dispose of the test database and dump. For actual recovery stop writers first, preserve the original volumes and verify the restored database before switching over.

Check CloudWatch for ModelPort-StatusCheckFailed and ModelPort-CPUUtilization. The $30 monthly AWS budget tracks the whole project. It does not cap charges. There are no email notifications configured for the budget or alarms. Check backup age, disk use and tunnel health separately.

## Local Kubernetes exercise

Use PowerShell 7.2+, Docker Desktop with Linux amd64 containers, kind, kubectl and Helm. Place tools on PATH or in .local/k8s. Use a Docker version supporting platform-specific image export.

```powershell
docker build -t modelport-test-api:ci backend
docker build -t modelport-test-web:ci frontend
docker pull postgres:17.9-alpine
docker pull redis:8.6.2-alpine
./deploy/kind-check.ps1
```

The runner creates a disposable kind cluster with its own kubeconfig, installs the Helm chart into a restricted namespace, and forwards the web service on loopback. It checks the stream, SQL metadata and Redis session before cleanup. The stores share the API pod and use ephemeral storage. The hosted demo uses Docker Compose. No EKS cluster is required.
