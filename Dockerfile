FROM docker:cli
RUN apk add --no-cache nodejs npm
WORKDIR /app
COPY package.json .
RUN npm install --omit=dev
COPY . .
ENTRYPOINT ["node","server.js"]
