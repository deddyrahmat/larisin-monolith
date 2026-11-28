#!/bin/sh
set -e

echo "=========================================================="
echo "🚀 Initializing Larisin Monolith Runtime (Node 24 LTS)"
echo "=========================================================="

# 1. Wait for PostgreSQL
if [ -n "$POSTGRES_HOST" ] || [ -n "$DATABASE_URL" ] || [ -n "$USER_DATABASE_URL" ]; then
  DB_HOST="${POSTGRES_HOST:-postgres}"
  DB_PORT="${POSTGRES_PORT:-5432}"
  echo "⏳ Waiting for PostgreSQL at ${DB_HOST}:${DB_PORT}..."
  until pg_isready -h "$DB_HOST" -p "$DB_PORT" -U "${POSTGRES_USER:-postgres}" > /dev/null 2>&1; do
    sleep 1
  done
  echo "✅ PostgreSQL is accepting connections."
fi

# 2. Wait for Redis
if [ -n "$REDIS_HOST" ]; then
  REDIS_H="${REDIS_HOST:-redis}"
  REDIS_P="${REDIS_PORT:-6379}"
  echo "⏳ Waiting for Redis at ${REDIS_H}:${REDIS_P}..."
  until redis-cli -h "$REDIS_H" -p "$REDIS_P" ping 2>/dev/null | grep -q PONG; do
    sleep 1
  done
  echo "✅ Redis is healthy (PONG)."
fi

# 3. Ensure Prisma Client generation if node_modules is fresh
if [ ! -d "/app/node_modules/@prisma/client-user" ]; then
  echo "⚡ Generating Prisma Clients for all 9 domain modules..."
  npm run prisma:generate
  echo "✅ Prisma Clients generated."
fi

# 4. Automatic Database Schema Sync (if AUTO_MIGRATE=true)
if [ "$AUTO_MIGRATE" = "true" ]; then
  echo "📦 Synchronizing Prisma schemas to PostgreSQL..."
  npx prisma db push --schema=src/prisma/user/schema.prisma --url="${USER_DATABASE_URL}" --accept-data-loss
  npx prisma db push --schema=src/prisma/vendor/schema.prisma --url="${VENDOR_DATABASE_URL}" --accept-data-loss
  npx prisma db push --schema=src/prisma/product-catalog/schema.prisma --url="${PRODUCT_DATABASE_URL}" --accept-data-loss
  npx prisma db push --schema=src/prisma/order/schema.prisma --url="${ORDER_DATABASE_URL}" --accept-data-loss
  npx prisma db push --schema=src/prisma/payment/schema.prisma --url="${PAYMENT_DATABASE_URL}" --accept-data-loss
  npx prisma db push --schema=src/prisma/blog/schema.prisma --url="${BLOG_DATABASE_URL}" --accept-data-loss
  npx prisma db push --schema=src/prisma/chat/schema.prisma --url="${CHAT_DATABASE_URL}" --accept-data-loss
  npx prisma db push --schema=src/prisma/notification/schema.prisma --url="${NOTIFICATION_DATABASE_URL}" --accept-data-loss
  npx prisma db push --schema=src/prisma/review/schema.prisma --url="${REVIEW_DATABASE_URL}" --accept-data-loss
  echo "✅ All database schemas synchronized."
fi

# 5. Automatic Database Seeding (if AUTO_SEED=true)
if [ "$AUTO_SEED" = "true" ]; then
  echo "🌱 Executing Database Seeding (7 Modules: Users, Vendors, Products, Orders, Reviews, Blogs, Regions)..."
  npx tsx scripts/seed/run-all.ts || echo "⚠️ Seeding completed with warnings or already seeded."
  echo "✅ Seeding process completed."
fi

echo "=========================================================="
echo "🎯 Starting application command: $@"
echo "=========================================================="

exec "$@"
