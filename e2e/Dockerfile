FROM mcr.microsoft.com/playwright:v1.66.0-noble
WORKDIR /work
ENV RESULTS_DIR=/results
COPY package*.json ./
RUN npm ci --no-fund --no-audit
COPY *.mjs ./
CMD ["npx", "--no-install", "playwright", "test"]
