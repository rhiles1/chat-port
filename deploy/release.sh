#!/usr/bin/env bash
# Run as root through SSM. Arguments are commit SHA, ECR host and release bucket.
set -euo pipefail
umask 077
export LC_ALL=C AWS_PAGER=''
export MODELPORT_PUBLIC_HOST=chat.robhiles.com MODELPORT_PORT=8080
unset API_IMAGE WEB_IMAGE COMPOSE_FILE COMPOSE_PROFILES COMPOSE_ENV_FILES

fail() { printf 'Release failed: %s\n' "$1" >&2; exit 1; }
[[ $EUID == 0 && $# == 3 ]] || fail 'expected root and three arguments'
sha=$1 registry=$2 bucket=$3
[[ $sha =~ ^[0-9a-f]{40}$ ]] || fail 'invalid commit SHA'
[[ $registry =~ ^[0-9]{12}\.dkr\.ecr\.([a-z]{2}(-[a-z]+)+-[0-9]+)\.amazonaws\.com$ ]] || fail 'invalid ECR host'
region=${BASH_REMATCH[1]}
MODELPORT_TURNSTILE_SITEKEY=$(aws ssm get-parameter --region "$region" --name /modelport/turnstile-sitekey --query Parameter.Value --output text)
[[ "$MODELPORT_TURNSTILE_SITEKEY" =~ ^[a-zA-Z0-9_-]{10,100}$ ]] || fail 'invalid widget config'
export MODELPORT_TURNSTILE_SITEKEY
[[ $bucket =~ ^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$ && $bucket != *..* ]] || fail 'invalid bucket'

base=/opt/modelport
release=$base/releases/$sha
mkdir -p "$base/releases"
exec 9>"$base/release.lock"
flock -n 9 || fail 'another deployment is in progress'
previous=
if [[ -L $base/current ]]; then
    previous=$(readlink -e "$base/current") || fail 'broken current link'
    [[ $previous =~ ^/opt/modelport/releases/[0-9a-f]{40}$ ]] || fail 'invalid current link'
elif [[ -e $base/current ]]; then
    fail 'current must be a symlink'
else
    existing=$(docker ps --all --quiet --filter label=com.docker.compose.project=modelport)
    [[ -z $existing ]] || fail 'existing ModelPort containers have no recorded release'
fi

work=$(mktemp -d "$base/.deploy.XXXXXXXX")
export DOCKER_CONFIG=$work/docker
switching=false
stage=setup

compose() {
    local dir=$1
    shift
    docker compose -p modelport --project-directory "$dir" --env-file "$dir/images.env" \
        -f "$dir/compose.yaml" -f "$dir/compose.hosted.yaml" "$@"
}

smoke() {
    python3 - "$MODELPORT_PUBLIC_HOST" "$1/compose.hosted.yaml" <<'PY'
from http.client import HTTPConnection
from pathlib import Path
import json, sys

def get(path):
    conn = HTTPConnection("127.0.0.1", 8080, timeout=8)
    try:
        conn.request("GET", path, headers={"Host": sys.argv[1]})
        response = conn.getresponse()
        if response.status != 200:
            raise ValueError("unexpected response status")
        return response.headers, response.read(1024 * 1024)
    finally:
        conn.close()

headers, page = get("/")
if headers.get_content_type() != "text/html" or b"mp-shell" not in page:
    sys.exit("chat check failed")

# The same activation path also handles rollback to releases with an Angular overview.
headers, page = get("/info")
nginx = Path(sys.argv[2]).parent / "ops" / "hosted-nginx.conf"
if "ModelPort-Technical-Resume.pdf" in nginx.read_text():
    if (headers.get_content_type() != "application/pdf" or headers.get_content_disposition() != "inline"
            or not page.startswith(b"%PDF-") or not page.rstrip().endswith(b"%%EOF")):
        sys.exit("technical resume check failed")
elif headers.get_content_type() != "text/html" or b"ModelPort" not in page:
    sys.exit("legacy info check failed")
headers, raw = get("/api/bootstrap")
body = json.loads(raw)
if body.get("model") != "demo" or body.get("available") is not True or not body.get("csrfToken") or not body.get("turnstileSiteKey"):
    sys.exit("bootstrap check failed")
if not any(c.startswith("MP_CSRF=") and "; Secure" in c for c in headers.get_all("Set-Cookie", [])):
    sys.exit("cookie check failed")
# Keep older releases recoverable while requiring both methods for OIDC builds.
if "configtree:/run/google/" in Path(sys.argv[2]).read_text():
    if body.get("googleEnabled") is not True or body.get("authEnabled") is not True or body.get("localMail"):
        sys.exit("hosted login checks failed")
    c = HTTPConnection("127.0.0.1", 8080, timeout=8)
    c.request("GET", "/api/conversations", headers={"Host": sys.argv[1]})
    if c.getresponse().status != 401:
        sys.exit("account isolation check failed")
    c.close()
PY
}

activate() {
    compose "$1" up -d --no-build --pull never --wait --wait-timeout 180 && smoke "$1"
}

finish() {
    local code=$?
    trap - EXIT INT TERM HUP
    if (( code != 0 )); then
        printf 'Failed during %s.\n' "$stage" >&2
        if [[ $switching == true ]]; then
            if [[ -n $previous ]]; then
                if activate "$previous" >"$work/rollback.log" 2>&1; then
                    printf 'Restored previous release.\n' >&2
                else
                    printf 'Rollback failed. Check service health.\n' >&2
                fi
            else
                # First deployment only. Never delete the database or credential volumes.
                compose "$release" down >"$work/rollback.log" 2>&1 || printf 'First deployment cleanup failed.\n' >&2
            fi
        fi
    fi
    rm -rf -- "$work"
    exit "$code"
}
trap finish EXIT
trap 'exit 1' INT TERM HUP
mkdir "$DOCKER_CONFIG"

stage=download
aws s3 cp "s3://$bucket/releases/$sha.tar.gz" "$work/package.tar.gz" --region "$region" --only-show-errors

stage=validation
# Write only expected, bounded regular files. Never source or evaluate CI environment text.
python3 - "$work" "$registry" "$MODELPORT_PUBLIC_HOST" "$release" <<'PY'
from pathlib import Path
import re, sys, tarfile

work, registry, host, dest = sys.argv[1:]
work, dest = Path(work), Path(dest)
stage = work / "release"
(stage / "ops").mkdir(parents=True)
files = {"compose.yaml", "compose.hosted.yaml", "ops/hosted-nginx.conf", "ops/init-db.sh", "images.env"}
seen = set()
with tarfile.open(work / "package.tar.gz", "r|gz") as archive:
    for item in archive:
        name = item.name.removeprefix("./")
        if item.isdir() and name in ("", ".", "ops"):
            continue
        if name not in files or name in seen or not item.isfile() or not 0 < item.size <= 262144:
            sys.exit("Invalid archive member")
        seen.add(name)
        data = archive.extractfile(item).read()
        if name == "ops/hosted-nginx.conf":
            if b"PUBLIC_HOST_TOKEN" not in data:
                sys.exit("Missing hostname placeholder")
            data = data.replace(b"PUBLIC_HOST_TOKEN", host.encode("ascii"))
        (stage / name).write_bytes(data)
if seen != files:
    sys.exit("Incomplete archive")
lines = (stage / "images.env").read_text(encoding="ascii").splitlines()
for service in ("api", "web"):
    prefix = service.upper() + "_IMAGE=" + registry + "/modelport-" + service + "@sha256:"
    if len(lines) != 2 or not any(re.fullmatch(re.escape(prefix) + "[0-9a-f]{64}", line) for line in lines):
        sys.exit("Invalid image lock")
if dest.is_symlink():
    sys.exit("Invalid release path")
if dest.exists():
    if any((stage / f).read_bytes() != (dest / f).read_bytes() for f in files):
        sys.exit("A different release already exists for this SHA")
else:
    stage.rename(dest)
PY

# Confirm the effective Compose configuration before pulling or starting anything.
compose "$release" config --format json >"$work/config.json"
python3 - "$work/config.json" "$release/images.env" "$MODELPORT_PUBLIC_HOST" <<'PY'
import json, sys
with open(sys.argv[1]) as config, open(sys.argv[2]) as lock:
    services = json.load(config)["services"]
    images = dict(line.strip().split("=", 1) for line in lock)
if set(services) != {"web", "api", "postgres", "redis"}:
    sys.exit("Unexpected services")
for name, service in services.items():
    if service.get("build") or service.get("network_mode") or service.get("privileged"):
        sys.exit("Unexpected service configuration")
    if name in ("api", "web") and service["image"] != images[name.upper() + "_IMAGE"]:
        sys.exit("Image mismatch")
    ports = service.get("ports", [])
    if name != "web":
        if ports:
            sys.exit("Unexpected published port")
    elif (len(ports) != 1 or ports[0].get("host_ip") != "127.0.0.1"
          or str(ports[0]["published"]) != "8080" or ports[0]["target"] != 8080):
        sys.exit("Invalid loopback binding")
env = services["api"]["environment"]
if env.get("MODELPORT_PUBLIC_HOST") != sys.argv[3] or env.get("MODELPORT_MODEL") != "demo":
    sys.exit("Unexpected provider configuration")
PY

stage=authentication
aws ecr get-login-password --region "$region" | docker login --username AWS --password-stdin "$registry" >"$work/login.log" 2>&1
stage=pull
compose "$release" pull --quiet --policy missing >"$work/pull.log" 2>&1
stage=activation
switching=true
activate "$release" >"$work/activate.log" 2>&1
ln -s "$release" "$work/current"
mv -Tf "$work/current" "$base/current"
switching=false
printf 'Healthy ModelPort release %s\n' "$sha"
