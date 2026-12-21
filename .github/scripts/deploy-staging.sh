#!/usr/bin/env bash
# Pushes the newest commit of origin/main with a successful CI/CD Pipeline run to the staging environment,
# then deploys it with a rolling deployment, or with stop-start when the rolling one fails.
# The concurrency group cancels a pending run, and CI runs of main can finish out of order,
# so the commit of the triggering event is not always the newest one that passed CI.
set -euo pipefail

: "${UPSUN_PROJECT:?UPSUN_PROJECT must be set}"

work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT

gh run list --workflow ci.yml --branch main --event push --status success --limit 50 \
  --json headSha --jq '.[].headSha' > "$work/passed"
git rev-list --first-parent origin/main > "$work/main"
target="$(grep -Fx -m1 -f "$work/passed" "$work/main" || true)"
if [ -z "$target" ]; then
  echo "::error::No commit of origin/main has a successful CI/CD Pipeline run."
  exit 1
fi

staging_head="$(upsun environment:info head_commit --environment staging --project "$UPSUN_PROJECT")"
set +e
git merge-base --is-ancestor "$target" "$staging_head"
contained=$?
set -e
case "$contained" in
  0) echo "::notice::Staging has $staging_head, which contains $target: nothing to push." ;;
  1) upsun push "$target" --target staging --project "$UPSUN_PROJECT" --wait ;;
  *)
    echo "::error::Cannot compare $target with the staging commit $staging_head."
    exit 1
    ;;
esac

# Staging uses manual deployments, so a push only stages its changes. Deploy also when nothing was pushed:
# an earlier run can have left staged changes. With nothing staged, the CLI exits 0.
if ! upsun environment:deploy --strategy rolling --environment staging --project "$UPSUN_PROJECT" --yes; then
  echo "::warning::The rolling deployment failed: deploying with stop-start."
  upsun environment:deploy --strategy stopstart --environment staging --project "$UPSUN_PROJECT" --yes
fi

# After a failed rolling deployment, the stop-start fallback may find nothing staged and exit 0, so check the result.
deployed="$(upsun environment:info deployment_state.last_deployment_successful --environment staging --project "$UPSUN_PROJECT")"
if [ "$deployed" != "true" ]; then
  echo "::error::The last staging deployment failed. Fix the cause, then run: upsun environment:redeploy --environment staging --project $UPSUN_PROJECT"
  exit 1
fi
