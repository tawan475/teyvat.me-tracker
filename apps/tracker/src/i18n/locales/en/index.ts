// One message file per area (namespace); the batches each own theirs. English
// is built in: it is the default and every other language's fallback.
import common from './common.json'
import errors from './errors.json'
import format from './format.json'
import game from './game.json'
import shell from './shell.json'
import auth from './auth.json'
import settings from './settings.json'
import accounts from './accounts.json'
import characters from './characters.json'
import weapons from './weapons.json'
import artifacts from './artifacts.json'
import materials from './materials.json'
import overview from './overview.json'
import progression from './progression.json'
import achievements from './achievements.json'
import planner from './planner.json'
import farm from './farm.json'
// The staff pages' own text (staff.json) loads with them: i18n/staff.ts.
import staff from './staff-shared.json'
import snapshots from './snapshots.json'
import transfer from './transfer.json'
import wishes from './wishes.json'
import anecdotes from './anecdotes.json'
import collections from './collections.json'
import share from './share.json'
import ui from './ui.json'
import live from './live.json'
import sharing from './sharing.json'
import landing from './landing.json'
import endgame from './endgame.json'
import demo from './demo.json'
import guest from './guest.json'
import fun from './fun.json'
import map from './map.json'

const messages = {
  common,
  errors,
  format,
  game,
  shell,
  auth,
  settings,
  accounts,
  characters,
  weapons,
  artifacts,
  materials,
  overview,
  progression,
  achievements,
  planner,
  farm,
  staff,
  snapshots,
  transfer,
  wishes,
  anecdotes,
  collections,
  share,
  ui,
  live,
  sharing,
  landing,
  endgame,
  demo,
  guest,
  fun,
  map,
}

export default messages
