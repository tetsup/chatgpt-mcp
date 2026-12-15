FROM node:26-alpine
WORKDIR /app
COPY package.json server.js ./
ENV NODE_ENV=production PORT=8080
EXPOSE 8080
USER node
CMD ["npm", "start"]
