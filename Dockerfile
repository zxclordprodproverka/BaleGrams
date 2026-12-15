FROM node:22-alpine
WORKDIR /app
COPY package.json server.mjs messenger-api.mjs index.html ./
USER node
CMD ["node", "server.mjs"]
