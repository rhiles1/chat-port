# Operating the public demo

[Chat](https://chat.robhiles.com/), [the technical résumé (PDF)](https://chat.robhiles.com/info) and [the privacy notice](https://chat.robhiles.com/privacy) are open to visitors. Guests can chat without an account. On the first send, complete Turnstile if prompted. With no matching key, Java streams randomized Lorem ipsum. Both guests and account holders can add their own provider keys in the chat tab.

## Request path

1. Cloudflare handles HTTPS and proxies only the chat hostname to the ModelPort tunnel. ModelPort no longer uses Cloudflare Access assertions. Keep the apex and www Vercel records intact.
2. The outbound `modelport-chat` tunnel connects to Nginx at `127.0.0.1:8080` on one EC2 t3.small in us-east-2. The security group has no inbound rules. Use AWS Systems Manager for administration.
3. Nginx serves Angular, limits API and sign-in traffic and proxies the stream to Spring. The API checks Host, Origin and CSRF. Each new guest session and each email send needs a fresh Turnstile token. The server checks Siteverify success, hostname and the matching action (`guest` or `email`). The widget site key is public.
4. Guest transcripts live in IndexedDB. Spring Security authenticates account sessions using a hashed lookup key in Redis. PostgreSQL stores profile data, request metadata and signed-in conversations. Every read and write uses the authenticated owner. A second account ID check prevents stale tabs from saving under the wrong identity.
5. The hosted default stays `demo`. A live send requires an explicit [catalog](../backend/src/main/resources/models.json) model and `X-ModelPort-Key` on `POST /api/chat/stream`. Spring uses the provider’s own auth header over HTTPS to `api.openai.com`, `api.anthropic.com` or `generativelanguage.googleapis.com`. It forwards the recent conversation and translates visible text to SSE. Redirects and automatic retries are disabled. Upstream failures produce fixed error codes.

Never provision shared inference credentials. Keep request header and body capture off at Cloudflare, NGINX and Spring. Visitor keys pass through these systems in transit. The browser discards them on page exit, reload or identity change. Server request records keep only the provider family alongside the usual request metadata. Signed-in transcripts remain subject to the backup policy below.

## Google sign-in

The [Google Auth Platform client](https://console.cloud.google.com/auth/clients?project=modelport-517917) is a web application in the dedicated ModelPort project. Use an External audience with only `openid` and `email`. Register exactly `https://chat.robhiles.com/api/auth/google/callback` as the redirect. The server exchanges the authorization code. Keep the client secret out of Angular, GitHub, Docker environment variables and log output.

Store the Google web client JSON as the encrypted SSM SecureString `/modelport/google` in us-east-2. Ansible verifies the callback and installs two files for UID 10001 under `/etc/modelport/google`. Spring reads the files from a read-only configuration tree. To rotate, create a replacement secret in Google, update the parameter, run Ansible and recreate the API. Verify sign-in before revoking the old credential.

The CSRF-protected start returns the Google authorization URL. A separate Secure, HttpOnly, SameSite=Lax cookie binds the callback to the original browser. Redis expires the pending login after five minutes and consumes it once. Spring verifies PKCE on exchange and checks the signed ID token, issuer, audience, time, nonce and verified email. The Google subject identifies the account. An exact verified Gmail address links to the same mailbox account. Google sign-in with a third-party address and sign-in with an email code at that address keep separate accounts. A different Google subject cannot claim an existing account. The application rotates CSRF at login and logout. It stores no Google tokens. Signing out ends the ModelPort session. Google stays signed in.

## Email codes

In us-east-2, check that `aws sesv2 get-account` reports production access and sending enabled. Keep bounce and complaint suppression enabled and the DKIM records for `auth.robhiles.com` as DNS-only CNAMEs. No recipient registration is required. Hosted Compose sets `MODELPORT_MAIL_ENABLED=true`. The instance role permits SES SendEmail only from `signin@auth.robhiles.com`. Containers have no AWS keys.

Spring sends one normalized address and one six-digit code over a socket restricted to the API group. A one-shot systemd service accepts only this message shape and sends a fixed template. Check `systemctl is-active modelport-mail.socket` and SES delivery metrics. A 202 response indicates provider acceptance. A 503 indicates that sending could not be confirmed. Neither response reveals whether the user has an account.

Redis stores an HMAC proof bound to the browser and address. The code expires after ten minutes, five incorrect guesses, successful use or an API restart. A resend replaces the previous code in that browser once the sender acknowledges it. The cooldown is one minute per address. Fifteen-minute limits are five attempts per address, ten per browser and 100 per deployment. Spring returns 429 with Retry-After when these limits apply. Never print code values or put them in logs.

The default local stack has no trusted email delivery. The Mailpit exercise in the README uses separate containers and fake accounts. Never enable the local inbox on an Internet-facing deployment.

## Delivery and recovery

The [workflow](../.github/workflows/delivery.yml) runs `./verify.ps1` on pull requests and main. A successful main push or manual run on main can assume ModelPortDelivery through GitHub OIDC. No static AWS keys are required. Treat changes to workflows, build contexts and release files as privileged. Review them before merging.

* GitHub variables `MODELPORT_ROLE`, `MODELPORT_BUCKET` and `MODELPORT_INSTANCE` identify the target. [publish.sh](../deploy/publish.sh) builds SHA-tagged images in private ECR and uploads a five-file bundle with image digests to S3.
* The ModelPortDeploy SSM document invokes [release.sh](../deploy/release.sh) with a 40-character revision. It checks the bundle, loopback port and demo selection before activating Compose. Health checks, the chat page, the inline PDF at `/info` and bootstrap must pass before /opt/modelport/current changes. Switching can briefly interrupt streams.
* When changing `deploy/release.sh`, review and apply the Terraform plan for its private S3 object before merging a release that depends on it. SSM fetches that script separately from the image bundle. It uses each bundle’s NGINX configuration to select the PDF check or the legacy HTML check on rollback.
* If activation fails the script tries to reactivate the previous revision. On the first release it removes failed containers and keeps named volumes. Inspect the SSM command status and `docker ps -a` before retrying. Never print environment files, cookies or secret values.
* For manual rollback, select a previously verified SHA with a retained S3 bundle and both ECR digests. Check database compatibility and take a backup first. Run ModelPortDeploy against the modelport-demo instance with Revision set to that SHA. Verify the symlink, container health and a signed-in chat. Revert the faulty change in Git before the next release. The rollback does not undo schema migrations.
* Schema V6 separates third-party Google contacts from email-code identities. Use a V6-aware release to preserve both login paths. Earlier versions cannot create non-Gmail Google accounts under the new constraint. The preceding Compose bundle also depends on the original restricted mail environment file. Keep that file for the rollback window only.
* Each ECR repository retains 12 images. Monitor host free space and remove only images no longer needed for rollback. There is one server and no automatic failover.

For an origin check, run `python3 verification/hosted.py` on the host. From a workstation run `python verification/hosted.py --public` after cutover. These checks start and cancel one login without sending mail or following a Google redirect. Confirm that a real Google login loads the expected account in a browser. Verify logout and check that the same browser returns to guest history. If public traffic needs to stop, re-create a self-hosted Cloudflare Access application on the exact chat hostname with an owner-only email policy. Keep the tunnel and DNS records in place. The edge restriction and code rollback are separate steps.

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
