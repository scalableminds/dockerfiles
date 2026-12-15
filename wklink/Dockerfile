FROM node:24-slim

COPY . /app

WORKDIR /app

RUN yarn install --production --frozen-lockfile

CMD ["node", "index.js"]
