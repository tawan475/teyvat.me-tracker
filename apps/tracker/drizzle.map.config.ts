import { defineConfig } from 'drizzle-kit'

// The `gdt-map` database (binding MAP_DB): its own schema and migrations
// (`pnpm db:generate:map`; applied by `pnpm db:migrate:map:local|remote`).
export default defineConfig({
  dialect: 'sqlite',
  schema: './worker/db/map-schema.ts',
  out: './migrations-map',
})
