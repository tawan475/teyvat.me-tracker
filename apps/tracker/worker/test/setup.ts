import { applyD1Migrations, env, type D1Migration } from 'cloudflare:test'

declare global {
  namespace Cloudflare {
    interface Env {
      TEST_MIGRATIONS: D1Migration[]
      TEST_LIVE_MIGRATIONS: D1Migration[]
      TEST_MAP_MIGRATIONS: D1Migration[]
    }
  }
}

await applyD1Migrations(env.DB, env.TEST_MIGRATIONS)
await applyD1Migrations(env.LIVE_DB, env.TEST_LIVE_MIGRATIONS)
await applyD1Migrations(env.MAP_DB, env.TEST_MAP_MIGRATIONS)
