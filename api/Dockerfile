FROM node:22-alpine
WORKDIR /srv
ENV NODE_ENV=production
COPY package*.json ./
RUN npm install --omit=dev && npm cache clean --force
COPY src ./src
COPY scripts ./scripts
RUN mkdir -p /data/media && chown -R node:node /data/media
USER node
EXPOSE 4000
CMD ["node", "src/server.js"]
