FROM node:22-bookworm-slim

WORKDIR /workspace

RUN npm install --global @github/copilot \
    && mkdir -p /home/copilot \
    && chown -R node:node /home/copilot

ENV HOME=/home/copilot

COPY copilot-cli/entrypoint.sh /usr/local/bin/copilot-entrypoint
RUN chmod 0755 /usr/local/bin/copilot-entrypoint

USER node
ENTRYPOINT ["/usr/local/bin/copilot-entrypoint"]
