# Copilot CLI container

Copilot CLI is a persistent Compose service on the same internal network as
the MCP Gateway. It starts with the normal `docker compose up -d` command and
waits in the background until a CLI command is executed with `docker compose exec`.

## Setup

1. Set SUPERGATEWAY_API_KEY in the repository-root .env.
2. Optionally set COPILOT_GITHUB_TOKEN in the same file when using a
   fine-grained PAT.
3. Start the stack with docker compose up -d. The Copilot CLI container stays
   running in the background.
4. Register the MCP server once, then launch Copilot CLI inside the container:

       docker compose exec copilot-cli /usr/local/bin/copilot-entrypoint --version
       docker compose exec copilot-cli copilot

Compose passes only the required credentials and proxy settings as explicit
environment variables. COPILOT_GITHUB_TOKEN may be left empty. Copilot CLI
automatically uses it for authentication when provided. The helper entrypoint
registers the chatgpt-mcp HTTP server using SUPERGATEWAY_API_KEY.

The Copilot home directory is persisted in the named copilot-cli-home
volume, so CLI configuration survives between sessions. The container remains idle with `sleep infinity` and reaches GitHub through the
existing egress proxy when Copilot CLI is launched with `exec`. The proxy
allowlist contains the documented GitHub Copilot endpoints. The image
installs the Debian CA bundle so TLS verification has usable system roots.
The persistent service container and named home volume keep the CLI environment
available across terminal sessions.

## Authentication

For OAuth, run `docker compose exec copilot-cli copilot login` and follow its
sign-in prompt.

Build the image after Dockerfile changes with
`docker compose build copilot-cli`.

Alternatively, set COPILOT_GITHUB_TOKEN in the repository-root .env before
starting the container. Use a fine-grained PAT owned by your personal account
with the **Copilot Requests** account permission; classic PATs are not
supported. Rotate the token if the env file is exposed.

If you choose copilot login --with-token instead, note that Linux containers
without a Secret Service keychain may store the token in plaintext under
~/.copilot/config.json, which is on the persistent home volume.

Verify the MCP server with copilot mcp list.
