FROM node:20-slim

WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci --omit=dev

COPY . .

RUN mkdir -p temp/uploads temp/public

EXPOSE 3000

CMD ["node", "server.js"]
