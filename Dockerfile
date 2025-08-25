FROM node:20-slim

WORKDIR /app
RUN apt-get update && apt-get install -y --no-install-recommends     python3 make g++ ca-certificates  && rm -rf /var/lib/apt/lists/*

COPY server/package.json ./
RUN npm install --omit=dev

COPY server/ .

# Create data dir for sqlite persistence (Railway volumes can be mounted here)
RUN mkdir -p /app/data
ENV PORT=8080
EXPOSE 8080

CMD ["npm","start"]
