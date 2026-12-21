# Copilot CLI container

Copilot CLI is defined as an optional Compose service on the same internal
network as the MCP Gateway. It is started on demand rather than by the normal
docker compose up command.

## Setup

1. Set SUPERGATEWAY_API_KEY in the repository-root .env.
2. Optionally set COPILOT_GITHUB_TOKEN in the same file when using a
   fine-grained PAT.
3. Start the stack with docker compose up -d.
4. Start an interactive Copilot CLI session:

       docker compose --profile tools run copilot-cli

Compose passes the credentials as explicit environment variables; this
service does not use env_file. COPILOT_GITHUB_TOKEN may be left empty.
Copilot CLI automatically uses it for authentication when provided. The
entrypoint registers the chatgpt-mcp HTTP server using
SUPERGATEWAY_API_KEY.

The Copilot home directory is persisted in the named copilot-cli-home
volume, so CLI configuration survives between sessions. The container starts
Copilot CLI directly and reaches GitHub through the existing egress proxy. The
proxy allowlist contains the documented GitHub Copilot endpoints. The image
installs the Debian CA bundle so TLS verification has usable system roots.
The one-off container remains after exit unless `--rm` is added.

## Authentication

For OAuth, start the CLI and follow its sign-in prompt, or run
`docker compose --profile tools run copilot-cli login`.

Build the image after Dockerfile changes with
`docker compose --profile tools build copilot-cli`.

Alternatively, set COPILOT_GITHUB_TOKEN in the repository-root .env before
starting the container. Use a fine-grained PAT owned by your personal account
with the **Copilot Requests** account permission; classic PATs are not
supported. Rotate the token if the env file is exposed.

If you choose copilot login --with-token instead, note that Linux containers
without a Secret Service keychain may store the token in plaintext under
~/.copilot/config.json, which is on the persistent home volume.

Verify the MCP server with copilot mcp list.
