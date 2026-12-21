# Copilot CLI container

This standalone container joins the Docker network used by the running
`chatgpt-mcp-gateway` container. It does not modify or restart the Compose
stack.

## Setup

1. Create the repository-root `.env` from `.env.example` if it does not exist.
2. Set `SUPERGATEWAY_API_KEY` there and, when using a PAT, add
   `COPILOT_GITHUB_TOKEN` to the same file.
3. Start the existing MCP Gateway / Command Center Compose stack.
4. Run `./scripts/run-copilot-cli.sh` from this checkout.

The launcher loads the root `.env` and passes the two required credentials to
the container as individual environment variables (`--env NAME`), not with
Docker's `--env-file` option. Copilot CLI automatically uses
`COPILOT_GITHUB_TOKEN` for authentication; no interactive token entry or manual
`export` is needed. The root `.env` is git-ignored.

The launcher builds the image, discovers the Gateway's Docker network, and
starts an interactive shell. The Copilot CLI and its home directory are
persisted in the image and a named Docker volume respectively. The entrypoint
registers the `chatgpt-mcp` HTTP server using the Gateway key.

## Authenticate manually

For OAuth, run `copilot login`.

Alternatively, set `COPILOT_GITHUB_TOKEN` in the repository-root `.env`
before starting the container. The launcher passes it through to Copilot CLI.
Use a fine-grained
PAT owned by your personal account with the **Copilot Requests** account
permission; classic PATs are not supported. Rotate the token if the env file is
exposed.

If you choose `copilot login --with-token` instead, note that Linux containers
without a Secret Service keychain may store the token in plaintext under
`~/.copilot/config.json`, which is on the persistent home volume.

Verify the MCP server with `copilot mcp list`. Exit the shell to stop and
remove the container. The named home volume remains so CLI configuration
survives the next launch.
