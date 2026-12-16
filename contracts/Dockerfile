FROM node:24.19.0-alpine
WORKDIR /spec
COPY . .
RUN node check.mjs
CMD ["node", "check.mjs"]
