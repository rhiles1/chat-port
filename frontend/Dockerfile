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

FROM nginx:1.30.0-alpine AS runtime
COPY --from=build /app/dist/modelport/browser /usr/share/nginx/html
EXPOSE 8080
