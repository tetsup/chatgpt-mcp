# Copilot CLI container

This standalone container joins the Docker network used by the running
`chatgpt-mcp-gateway` container. It does not modify or restart the Compose
stack.

## Setup

1. Copy `.env.copilot.example` to `.env.copilot`.
2. Set only `SUPERGATEWAY_API_KEY` in that file. Do not put a GitHub PAT there.
3. Start the existing MCP Gateway / Command Center Compose stack.
4. Run `./scripts/run-copilot-cli.sh` from this checkout.

The launcher builds the image, discovers the Gateway's Docker network, and
starts an interactive shell. The Copilot CLI and its home directory are
persisted in the image and a named Docker volume respectively. The entrypoint
registers the `chatgpt-mcp` HTTP server using the Gateway key.

## Authenticate manually

For OAuth, run `copilot login`.

To use a fine-grained PAT for this shell session without saving it to disk:

```sh
read -rsp "Copilot fine-grained PAT: " COPILOT_GITHUB_TOKEN
printf '\\n'
export COPILOT_GITHUB_TOKEN
copilot
```

The PAT must be owned by your personal account and include the **Copilot
Requests** account permission. Classic PATs are not supported. The environment
variable is not persisted; enter it again after restarting the container.

If you choose `copilot login --with-token` instead, note that Linux containers
without a Secret Service keychain may store the token in plaintext under
`~/.copilot/config.json`, which is on the persistent home volume.

Verify the MCP server with `copilot mcp list`. Exit the shell to stop and
remove the container. The named home volume remains so CLI configuration
survives the next launch.
