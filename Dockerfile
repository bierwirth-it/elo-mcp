# syntax=docker/dockerfile:1

# ---- build ---------------------------------------------------------------
# The build output is plain JavaScript, so it is built once on the build
# platform and copied into every target platform image.
FROM --platform=$BUILDPLATFORM node:22-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --ignore-scripts
COPY tsconfig.json tsconfig.build.json ./
COPY src ./src
RUN npm run build

# ---- runtime -------------------------------------------------------------
FROM node:22-alpine AS runtime
ENV NODE_ENV=production \
    TRANSPORT=http \
    PORT=8080
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts && npm cache clean --force
COPY --from=build /app/dist ./dist
COPY spec/ix-rest-v25/LICENSE ./licenses/ELO-IX-REST-OPENAPI-LICENSE

USER node
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||8080)+'/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "dist/index.js"]
