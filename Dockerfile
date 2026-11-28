# syntax=docker/dockerfile:1.4
# =============================================================================
# Stage 1: Base Runtime Environment (Node.js 24 LTS Slim)
# =============================================================================
FROM node:24-slim AS base

WORKDIR /app

# Install system dependencies:
# - openssl & ca-certificates: required by Prisma Binary Engine
# - curl, postgresql-client, redis-tools: for healthchecks and entrypoint readiness probes
RUN apt-get update && apt-get install -y --no-install-recommends \
    openssl \
    ca-certificates \
    curl \
    postgresql-client \
    redis-tools \
    && rm -rf /var/lib/apt/lists/*

# Copy entrypoint script and ensure Unix line endings (LF)
COPY docker-entrypoint.sh /app/docker-entrypoint.sh
RUN sed -i 's/\r$//' /app/docker-entrypoint.sh && chmod +x /app/docker-entrypoint.sh

ENTRYPOINT ["/app/docker-entrypoint.sh"]

# =============================================================================
# Stage 2: Development (Hot-Reload with NestJS Watch)
# =============================================================================
FROM base AS development

ENV NODE_ENV=development

# Cache dependency layer
COPY package.json package-lock.json* .npmrc* ./
COPY prisma.config.ts ./
COPY src/prisma ./src/prisma

# Install all dependencies with legacy peer deps compatibility (also triggers postinstall prisma:generate)
RUN npm install --legacy-peer-deps

# Copy source code
COPY . .

EXPOSE 8010

CMD ["npm", "run", "start:dev"]

# =============================================================================
# Stage 3: Builder (Compile TypeScript to JavaScript)
# =============================================================================
FROM base AS builder

COPY package.json package-lock.json* .npmrc* ./
COPY prisma.config.ts ./
COPY src/prisma ./src/prisma

RUN npm install --legacy-peer-deps

COPY . .

RUN npm run build

# =============================================================================
# Stage 4: Production (Minimal, Secure Production Runtime)
# =============================================================================
FROM base AS production

ENV NODE_ENV=production

WORKDIR /app

# Copy and make entrypoint executable
COPY docker-entrypoint.sh /usr/local/bin/docker-entrypoint.sh
RUN chmod +x /usr/local/bin/docker-entrypoint.sh

# Copy package files, schemas, scripts, node_modules and dist with non-root ownership
COPY --chown=node:node package.json package-lock.json* .npmrc* ./
COPY --chown=node:node prisma.config.ts ./
COPY --chown=node:node src/prisma ./src/prisma
COPY --chown=node:node scripts ./scripts
COPY --chown=node:node --from=builder /app/node_modules ./node_modules
COPY --chown=node:node --from=builder /app/dist ./dist

# Run as non-root user for security best practice
USER node

EXPOSE 8010

ENTRYPOINT ["docker-entrypoint.sh"]
CMD ["node", "dist/main.js"]
