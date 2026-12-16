# Live wishes and Capturing Radiance

Wishes on the Wish history page seconds after they are made, without opening
Wish > History in game, and Capturing Radiance as the game itself reports it.

## What the game sends (measured 2026-12-16)

Checked on recorded sessions of 7.2 and 7.3 (208 wish replies):

- `DoGachaRsp` answers every wish: the pulled items in order, the banner's
  `gacha_type`, counters, and a flag that is present only when the wish was
  Capturing Radiance. Its field number moves with every version: 286 in 7.1
  (named `is_capturing_radiance` there), 462 in 7.2, 400 in 7.3. Two other
  flags sit beside it and were never seen set.
- Every reply that could be compared with the official history (189) held the
  same items in the same order.
- Characters come as card items, not avatar ids: `1000 + n` or `4000 + n` for
  avatar `10000000 + n` (their Stella Fortuna, `1100 + n` / `5000 + n`,
  beside it on a duplicate).
- The reply has no record id. Its header time was 2 s before to 1 s after the
  official record's time, and a ten-pull's records can span two seconds.
- The official history is made in hourly batches: every record id starts with
  the pull's hour at :06:00 (checked on over 10,000). Wishes were still missing
  from it 20 minutes after they were made. So asking it shortly after a wish
  finds nothing; the reply is the only live source.

## Wire contract v1

Announced as `upload.liveWishes: true` in verify-key, whoami and the import
answer. Capture sends nothing to a tracker that does not say so.

`POST /api/wishes/live`, Bearer or `x-import-key`, at most 64 KB:

```json
{
  "uid": "812345678",
  "wishes": [
    {
      "time": 1797392365,
      "gacha_type": 301,
      "items": [14302, 15401, 14302, 12305, 10000149, 15301, 12305, 11301, 15302, 13303],
      "radiance": true
    }
  ]
}
```

- `uid`: the logged-in account's, digits as text or a number; required.
- `time`: the reply's header time (the server's clock), Unix seconds (UTC),
  rounded down.
- `gacha_type`: 100, 200, 301, 302, 400 or 500, as the reply says.
- `items`: 1 or 10 ids in the reply's order, as the official history numbers
  them: avatar ids (`10000xxx`) and weapon ids.
- `radiance`: only on 301 and 400. `true` when the flag is set; `false` only
  when this version's flag field is pinned; left out otherwise. It is about
  the whole reply: a ten-pull does not say which 5-star.
- At most 200 wishes a request, oldest first. Sending a wish again is
  harmless.
- A wish Capture cannot read whole (an item its game data lacks) is not sent.
  A missing live wish is never an error: the official history fills it.

Routing is `POST /api/wishes/import`'s: an account key, or a device set to one
account, is that account, which takes the body's UID (409 `uid_mismatch` when
another of the owner's accounts has it); a user key or a device in UID mode
goes by UID. One difference: this route never makes an account.

Answer 200 `{"accountId", "stored", "known", "rejected"}`. `rejected` counts
wishes that could not be read; the others of the request are kept.

| Answer                                    | Capture                                                                |
| ----------------------------------------- | ---------------------------------------------------------------------- |
| 200                                       | drops every wish it sent, `rejected` ones too                          |
| 400, 403, 409 `uid_mismatch`, 413         | drops them: sending again changes nothing                              |
| 404 `no_account`                          | keeps them until the login's snapshot has made the account             |
| 409 `live_wishes_full`                    | stops for this login (3,000 wishes wait; an official sync clears them) |
| 409 `wish_conflict`, 429, 5xx, no network | keeps them and sends them again later                                  |
| 401                                       | as on the other upload routes                                          |

Rate: 20 requests a minute, a budget of its own; Capture sends at most every
5 s. Capture's switch is the existing "send wishes" one, its unsent wishes are
held in memory (at most 200), bound to the login's UID and dropped on another
login.

Shared fixture, the request byte for byte:
`packages/shared/test/fixtures/live-wishes.json`.

## Storage

- Live wishes wait in `wish_live` (one row per account), apart from the
  official `wish_chunks`. The sync cursor never sees them, so the next
  official sync still pages back over them and fills any gap.
- An official record replaces its live wish: a contiguous run of the same
  items and `gacha_type` within 5 s, oldest first. What the reply said about
  radiance is then kept by the official pull's time.
- Capture's sync brings the game's history without gaps, so a live wish well
  inside the range it just brought that no record matches was not this
  account's, and is dropped. A file (UIGF, paimon.moe) may have holes and only
  ever confirms.
- They are shown and counted (pity, 50/50, guarantee) like any pull, and left
  out of exports and `/api/v1`, which carry official records only.
- One send is two D1 round trips and about 5 written rows; a repeat is one
  read. An account holds at most 3,000 unconfirmed wishes (tens of KB).

## Capturing Radiance

`bannerStats` uses the game's own word where there is one, else the counter:

- flagged: that 50/50 win is Radiance at any counter, and the counter goes
  back to 1 (a ten-pull with two 5-stars: the first 50/50 won in it);
- seen without the flag: a normal win, whatever the counter said;
- not seen live: as before, only a win at counter 3 is certain.

The flag's field is pinned per game version in Capture (7.2: 462, 7.3: 400).
Finding it in a new version needs one recorded win seen as Radiance in game;
until then `radiance` is left out. `bannerStats`' rule for the rest is the
community's model, and stays a guess below counter 3.
