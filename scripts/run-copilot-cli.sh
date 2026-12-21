#!/usr/bin/env bash
set -Eeuo pipefail

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
REPO_DIR="$(cd -- "${SCRIPT_DIR}/.." && pwd)"
IMAGE="${COPILOT_CLI_IMAGE:-chatgpt-mcp-copilot:local}"
CONTAINER_NAME="${COPILOT_CLI_CONTAINER_NAME:-chatgpt-mcp-copilot}"
GATEWAY_CONTAINER="${MCP_GATEWAY_CONTAINER:-chatgpt-mcp-gateway}"
ENV_FILE="${COPILOT_CLI_ENV_FILE:-${REPO_DIR}/.env.copilot}"

command -v docker >/dev/null 2>&1 || {
  echo "docker command not found" >&2
  exit 1
}

running="$(docker inspect --format '{{.State.Running}}' "${GATEWAY_CONTAINER}" 2>/dev/null || true)"
if [[ "${running}" != "true" ]]; then
  echo "MCP Gateway container '${GATEWAY_CONTAINER}' is not running." >&2
  echo "Start the existing Compose stack before running this script." >&2
  exit 1
fi

network="$(docker inspect --format '{{range $name, $_ := .NetworkSettings.Networks}}{{println $name}}{{end}}' "${GATEWAY_CONTAINER}" | sed -n '1p')"
if [[ -z "${network}" ]]; then
  echo "Could not determine the MCP Gateway Docker network." >&2
  exit 1
fi

if [[ ! -f "${ENV_FILE}" && -z "${SUPERGATEWAY_API_KEY:-}" ]]; then
  echo "Set SUPERGATEWAY_API_KEY or create ${ENV_FILE}." >&2
  echo "The env file should contain SUPERGATEWAY_API_KEY and may also contain COPILOT_GITHUB_TOKEN." >&2
  exit 1
fi

echo "Building ${IMAGE}..."
docker build --file "${REPO_DIR}/copilot-cli/Dockerfile" --tag "${IMAGE}" "${REPO_DIR}"

run_args=(
  --rm
  --interactive
  --tty
  --name "${CONTAINER_NAME}"
  --network "${network}"
  --volume "${CONTAINER_NAME}-home:/home/copilot"
  --env "MCP_GATEWAY_URL=http://mcp-gateway:8080/mcp"
)
if [[ -f "${ENV_FILE}" ]]; then
  run_args+=(--env-file "${ENV_FILE}")
fi
if [[ -n "${SUPERGATEWAY_API_KEY:-}" ]]; then
  run_args+=(--env SUPERGATEWAY_API_KEY)
fi

echo "Starting Copilot CLI container on network ${network}."
echo "Inside the container, run: copilot login"
docker run "${run_args[@]}" "${IMAGE}"
