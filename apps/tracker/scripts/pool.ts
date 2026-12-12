// The chests' shared figures repaired from the rows (worker/services/map-pool-admin.ts),
// run here rather than on Cloudflare, like admin:repack: reads and guarded
// writes go to D1 through wrangler's remote bindings (gdt and gdt-map).
//
//   pnpm --filter @gdt/tracker admin:pool                 dry run: rows whose `pooled`
//                                                          differs from the owner's switch
//   pnpm --filter @gdt/tracker admin:pool --apply         bring them to it (the switch's reconcile)
//   pnpm --filter @gdt/tracker admin:pool --rebuild [--scene <id> ...] [--apply]
//        recompute the pool tables (per chest and per chest type) from every pooled row
//        and write only the differences (after a rollback to a Worker older than 1.21.3,
//        or than the version that ships the chest types, or a vandal's rows taken out)
//
// Both also cover the world objects' shared list (map_objects rows, map_pool_objects;
// 1.21.20): run `admin:pool --apply` once after 1.21.20 goes out (every object row
// written before has pooled 0), and `--rebuild` after a rollback to an older Worker.
//   ... --local                                           the dev databases instead
//
// Needs wrangler signed in (`wrangler login`), or on a server
// CLOUDFLARE_API_TOKEN (Account · D1 · Edit) and CLOUDFLARE_ACCOUNT_ID.
// Prints counts only, never an account or a player.

import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { getPlatformProxy } from 'wrangler'
import {
  rebuildObjectPool,
  rebuildPool,
  reconcileObjectPool,
  reconcilePool,
} from '../worker/services/map-pool-admin.ts'

const args = process.argv.slice(2)
const apply = args.includes('--apply')
const local = args.includes('--local')
const rebuild = args.includes('--rebuild')
const scenes = args.flatMap((arg, i) => (arg === '--scene' ? [Number(args[i + 1])] : []))
const known = new Set(['--apply', '--local', '--rebuild', '--scene'])
if (
  scenes.some((s) => !Number.isInteger(s) || s <= 0) ||
  args.some((arg, i) => arg.startsWith('--') && !known.has(arg)) ||
  (scenes.length && !rebuild)
) {
  console.error('Usage: admin:pool [--rebuild [--scene <id> ...]] [--apply] [--local]')
  process.exit(1)
}

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const wranglerConfig = join(root, 'wrangler.jsonc')

// Remote: a throwaway config holding only gdt and gdt-map, marked remote.
let configPath = wranglerConfig
let temp: string | null = null
if (!local) {
  const text = readFileSync(wranglerConfig, 'utf8')
  const binding = (name: string) => {
    const found = new RegExp(
      `"binding":\\s*"${name}",\\s*"database_name":\\s*"([^"]+)",\\s*"database_id":\\s*"([^"]+)"`,
    ).exec(text)
    if (!found) throw new Error(`${name} binding not found in wrangler.jsonc`)
    return { binding: name, database_name: found[1], database_id: found[2], remote: true }
  }
  const date = /"compatibility_date":\s*"([^"]+)"/.exec(text)
  if (!date) throw new Error('compatibility_date not found in wrangler.jsonc')
  temp = mkdtempSync(join(tmpdir(), 'gdt-pool-'))
  configPath = join(temp, 'wrangler.json')
  writeFileSync(
    configPath,
    JSON.stringify({
      name: 'gdt-pool',
      compatibility_date: date[1],
      d1_databases: [binding('DB'), binding('MAP_DB')],
    }),
  )
}

const proxy = await getPlatformProxy<{ DB: D1Database; MAP_DB: D1Database }>({
  configPath,
  persist: local,
  remoteBindings: !local,
})

try {
  const where = local ? 'local' : 'remote'
  if (rebuild) {
    const report = await rebuildPool(proxy.env.MAP_DB, {
      apply,
      ...(scenes.length ? { scenes } : {}),
    })
    console.log(
      `${apply ? 'Rebuilt' : 'Dry run of the rebuild over'} ${report.scenes} scene(s) on the ${where} databases`,
    )
    console.log(`Pool chest rows that differed: ${report.chests}`)
    console.log(`Pool item rows that differed: ${report.items}`)
    console.log(`Chest type rows that differed: ${report.types}`)
    console.log(`Chest type amount rows that differed: ${report.amounts}`)
    if (report.skipped.length) {
      console.log(`Scenes left as they are (unreadable row or busy): ${report.skipped.join(', ')}`)
    }
    const objects = await rebuildObjectPool(proxy.env.MAP_DB, {
      apply,
      ...(scenes.length ? { scenes } : {}),
    })
    console.log(`World object scenes ${apply ? 'rebuilt' : 'checked'}: ${objects.scenes}`)
    console.log(`Shared object rows that differed: ${objects.objects}`)
    if (objects.skipped.length) {
      console.log(
        `Object scenes left as they are (unreadable row or busy): ${objects.skipped.join(', ')}`,
      )
    }
  } else {
    const report = await reconcilePool(proxy.env.DB, proxy.env.MAP_DB, { apply })
    console.log(`${apply ? 'Reconciled' : 'Dry run of the reconcile on'} the ${where} databases`)
    console.log(`Rows whose pooled differs from the owner's switch: ${report.differ}`)
    if (apply) console.log(`Rows changed: ${report.changed}`)
    console.log(`Rows of accounts gdt no longer has (left to the nightly sweep): ${report.orphans}`)
    if (report.skipped) console.log(`Rows skipped (unreadable, busy or failed): ${report.skipped}`)
    const objects = await reconcileObjectPool(proxy.env.DB, proxy.env.MAP_DB, { apply })
    console.log(`World object rows whose pooled differs from the owner's switch: ${objects.differ}`)
    if (apply) console.log(`World object rows changed: ${objects.changed}`)
    console.log(`World object rows of accounts gdt no longer has: ${objects.orphans}`)
    if (objects.skipped) {
      console.log(`World object rows skipped (unreadable, busy or failed): ${objects.skipped}`)
    }
  }
} finally {
  await proxy.dispose()
  if (temp) rmSync(temp, { recursive: true, force: true })
}
