#!/usr/bin/env bash
# Creates the fixture project of the e2e suite: a minimal deployed app with a backup and basic auth.
# Staging accounts are reset every week, so run it again when the fixture is gone.
set -euo pipefail

case "${MCP_E2E_TARGET:-staging}" in
  staging) default_cli=upsunstg ;;
  production) default_cli=upsun ;;
  *) echo "MCP_E2E_TARGET must be one of: staging, production" >&2; exit 1 ;;
esac
cli="${MCP_E2E_CLI:-$default_cli}"
org="${MCP_E2E_ORGANIZATION:?Set MCP_E2E_ORGANIZATION to the organization name or ID}"
region="${MCP_E2E_REGION:?Set MCP_E2E_REGION to a region ID from: $cli api:curl /regions}"

project_id="$("$cli" project:create --org "$org" --region "$region" --title mcp-e2e-fixture \
  --default-branch main --no-set-remote --yes)"
echo "Created project $project_id" >&2
# A rerun creates a new project, so name the half-built one for deletion.
trap 'echo "Setup failed. Delete the project: $cli project:delete --project $project_id" >&2' ERR

app_dir="$(mktemp -d)"
trap 'rm -rf "$app_dir"' EXIT
mkdir -p "$app_dir/.upsun"
cat >"$app_dir/.upsun/config.yaml" <<'YAML'
applications:
  app:
    type: "python:3.12"
    web:
      commands:
        start: "python -m http.server $PORT"
routes:
  "https://{default}/":
    type: upstream
    upstream: "app:http"
YAML
echo "MCP e2e fixture" >"$app_dir/index.html"
git -C "$app_dir" init --quiet --initial-branch main
git -C "$app_dir" add --all
git -C "$app_dir" -c user.name=mcp-e2e -c user.email=mcp-e2e@example.invalid \
  commit --quiet --message "Minimal app for the MCP e2e fixture"

(cd "$app_dir" && "$cli" push main --target main --project "$project_id" --wait --yes)
"$cli" backup:create --project "$project_id" --environment main --wait --yes
# The read-tool cases check that no tool sends this password; it must match FIXTURE_BASIC_AUTH.
"$cli" environment:http-access --project "$project_id" --environment main \
  --auth mcp-e2e:mcp-e2e-redaction-check --enabled 1 --wait --yes

echo "export MCP_E2E_PROJECT=$project_id"
