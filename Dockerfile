FROM apify/actor-node:22
WORKDIR /usr/src/app
COPY --chown=myuser package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts --no-audit --no-fund
COPY --chown=myuser src/ ./src/
COPY --chown=myuser .actor/ ./.actor/
CMD ["node", "src/main.mjs"]
