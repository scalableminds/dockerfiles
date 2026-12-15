FROM node:24-slim

COPY . /app

WORKDIR /app

RUN mkdir -p logs

RUN yarn install --production --frozen-lockfile

CMD ["node", "index.js"]
