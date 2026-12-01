FROM node:22-alpine
RUN apk add --no-cache docker-cli docker-cli-compose bash git
WORKDIR /app
COPY agent.js ./agent.js
USER root
EXPOSE 8787
CMD ["node", "agent.js"]
