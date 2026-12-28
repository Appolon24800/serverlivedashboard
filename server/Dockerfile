FROM node:22-alpine

ENV NODE_ENV=production \
    PORT=8742 \
    STATIC_DIR=/app/web

WORKDIR /app

RUN addgroup -S app && adduser -S app -G app

COPY server/package.json ./
COPY server/src ./src
COPY server/tools ./tools

COPY index.html theme.css styles.css nowplaying.css manifest.json sw.js app.js nowplaying.js printmodel.js live.js data.js ./web/
COPY assets ./web/assets
COPY studio ./web/studio

USER app
EXPOSE 8742

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||8742)+'/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["node", "src/index.js"]
