FROM node:24.19.0-alpine AS deps
ENV NG_CLI_ANALYTICS=false
WORKDIR /app
COPY package.json package-lock.json ./
RUN --mount=type=cache,target=/root/.npm npm ci --no-fund --no-audit
COPY . .

FROM deps AS test
CMD ["npm", "test"]

FROM deps AS build
RUN npm run build

FROM nginx:stable-alpine-slim@sha256:2192246648c6f5e77d39051cc572201eca0eb006a4bad0347eeab4768415b682 AS runtime
RUN apk upgrade --no-cache
COPY --from=build /app/dist/modelport/browser /usr/share/nginx/html
EXPOSE 8080
