# Desktop Commander configuration

`config/desktop-commander.json` is the version-controlled initial configuration.

At container startup, `init-desktop-commander-config` copies it to
`/root/.claude-server-commander/config.json` only when that runtime file does
not already exist. The Compose bind mount persists the entire runtime directory
on the host, so Desktop Commander can update its own settings and state without
changing the committed defaults.

To apply the defaults again, stop the container and remove the host-side
`desktop-commander/config.json` before starting it. Back up the file first if
you want to retain its current settings.