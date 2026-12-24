FROM node:22-bookworm-slim

RUN apt-get update \
  && apt-get install -y --no-install-recommends ffmpeg ca-certificates \
  && update-ca-certificates \
  && ffmpeg -hide_banner -protocols | grep -qw rtmps \
  && ffmpeg -hide_banner -protocols | grep -qw tls \
  && ffmpeg -hide_banner -muxers | grep -qw flv \
  && ffmpeg -hide_banner -muxers | grep -qw tee \
  && ffmpeg -hide_banner -encoders | grep -qw libx264 \
  && ffmpeg -hide_banner -encoders | grep -qw aac \
  && rm -rf /var/lib/apt/lists/*

WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci

COPY tsconfig.json ./
COPY src ./src
COPY migrations ./migrations

RUN npm run build

ENV NODE_ENV=production
EXPOSE 4000

CMD ["npm", "start"]
