FROM node:26-alpine
WORKDIR /app
COPY package.json ./
COPY server.js ./
COPY public ./public
ENV NODE_ENV=production PORT=8788
EXPOSE 8788
USER node
CMD ["npm", "start"]
