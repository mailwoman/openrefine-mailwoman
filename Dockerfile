FROM node:24-alpine AS build

WORKDIR /app
RUN corepack enable
COPY package.json yarn.lock .yarnrc.yml tsconfig.json tsconfig.build.json ./
RUN yarn install --immutable
COPY src ./src
RUN yarn build

FROM node:24-alpine AS runtime

WORKDIR /app
ENV NODE_ENV=production
ENV HOST=0.0.0.0
ENV PORT=9896
ENV MAILWOMAN_URL=http://mailwoman:9895

COPY package.json ./
COPY --from=build /app/dist ./dist

USER node
EXPOSE 9896

HEALTHCHECK --interval=30s --timeout=5s --start-period=5s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.PORT || '9896') + '/health').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

ENTRYPOINT ["node", "dist/cli.js"]
