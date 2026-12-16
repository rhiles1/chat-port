#!/usr/bin/env bash
set -euo pipefail
: "${GITHUB_SHA:?}" "${INSTANCE:?}" "${BUCKET:?}" "${AWS_REGION:?}"
[[ $GITHUB_SHA =~ ^[a-f0-9]{40}$ && $AWS_REGION == us-east-2 ]]
registry="$(aws sts get-caller-identity --query Account --output text).dkr.ecr.$AWS_REGION.amazonaws.com"
aws ecr get-login-password | docker login --username AWS --password-stdin "$registry"
trap 'docker logout "$registry" >/dev/null' EXIT
: > images.env
for service in api web; do
  context=backend
  if [[ $service == web ]]; then context=frontend; fi
  repo=modelport-$service
  image=$registry/$repo:$GITHUB_SHA
  digest() {
    aws ecr describe-images --repository-name "$repo" --image-ids imageTag="$GITHUB_SHA" \
      --query 'imageDetails[0].imageDigest' --output text
  }
  if ! ref=$(digest 2>/dev/null); then
    docker build -t "$image" "$context"
    docker push "$image"
    ref=$(digest)
  fi
  [[ $ref =~ ^sha256:[0-9a-f]{64}$ ]]
  printf '%s_IMAGE=%s/%s@%s\n' "${service^^}" "$registry" "$repo" "$ref" >> images.env
done
tar --mtime=@0 --owner=0 --group=0 -czf release.tar.gz compose.yaml compose.hosted.yaml ops/hosted-nginx.conf ops/init-db.sh images.env
aws s3 cp release.tar.gz "s3://$BUCKET/releases/$GITHUB_SHA.tar.gz" --only-show-errors
command_id=$(aws ssm send-command --document-name ModelPortDeploy --instance-ids "$INSTANCE" \
  --parameters "Revision=$GITHUB_SHA" --query Command.CommandId --output text)
for attempt in {1..90}; do
  sleep 10
  status=$(aws ssm get-command-invocation --command-id "$command_id" --instance-id "$INSTANCE" --query Status --output text)
  case "$status" in
    Success) echo "Verified deployment of $GITHUB_SHA"; exit 0 ;;
    Pending|InProgress|Delayed) echo "$status" ;;
    *) echo "Deployment $status. Inspect Systems Manager command $command_id"; exit 1 ;;
  esac
done
exit 1
