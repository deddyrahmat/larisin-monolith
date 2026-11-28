import { defineConfig } from '@prisma/config';
export default defineConfig({
  // earlyAccess: true,
  datasource: {
    url: process.env.PRISMA_DB_URL
  }
});
