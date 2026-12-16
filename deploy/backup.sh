#!/usr/bin/env bash
# Account, synced conversation and request data only. No browser guests or Redis sessions.
set -euo pipefail
umask 077
export AWS_DEFAULT_REGION=us-east-2
bucket=${1:?missing private backup bucket}
[[ "$bucket" =~ ^modelport-private-[0-9]{12}-us-east-2$ ]]
tmp=$(mktemp)
trap 'rm -f "$tmp"' EXIT
db=$(docker ps --filter label=com.docker.compose.project=modelport --filter label=com.docker.compose.service=postgres -q)
[[ "$db" =~ ^[a-f0-9]{12}$ ]]
docker exec "$db" pg_dump -U modelport -d modelport -Fc --no-owner --no-acl > "$tmp"
docker exec -i "$db" pg_restore --list < "$tmp" | grep 'TABLE DATA public chat_requests' >/dev/null
aws s3 cp "$tmp" "s3://$bucket/backups/$(date -u +%Y%m%dT%H%M%SZ).dump" --sse AES256 --only-show-errors
