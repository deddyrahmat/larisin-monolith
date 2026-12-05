import { defineConfig } from '@prisma/config';
import { resolvePrismaCliDatasource } from './src/core/database/prisma-config.resolver.js';

const { url } = resolvePrismaCliDatasource();

export default defineConfig(url ? { datasource: { url } } : {});
