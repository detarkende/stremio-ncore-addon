# TorBox download target — design

## Intent

The admin has a TorBox subscription and wants the addon to use it out of the box:
torrents picked in Stremio are downloaded (and cached) on TorBox, and playback streams
from TorBox's CDN instead of the local WebTorrent client and disk. nCore stays the
search source; TorBox replaces the local download/stream/seed machinery.

## Goals

- Admin can choose a **download target**: `local` (today's behaviour) or `torbox`.
- One **server-wide TorBox API key**, set by the admin in the web UI (setup + settings).
- In `torbox` mode, pressing play in Stremio:
  1. uploads the nCore `.torrent` file to TorBox (if TorBox doesn't already have it),
     with seeding requested so the nCore ratio is credited;
  2. once TorBox has finished downloading, redirects Stremio to a fresh TorBox CDN link
     for the selected file.
- In the stream list, streams whose infohash is already cached on TorBox are marked
  (e.g. `⚡ TorBox`), so the user knows which play instantly.
- Local mode keeps working exactly as today.

## Non-goals

- Per-user TorBox keys.
- Hybrid mode (streaming locally while TorBox downloads). Rejected, see Approaches.
- Managing/deleting torrents on TorBox from the addon UI (admin torrents page and
  hit'n'run cleanup stay local-only).
- Usenet / web downloads on TorBox.

## Anti-goals

- Leaking the TorBox API key: it must never appear in stream URLs sent to Stremio,
  and must never be returned to non-admin users by `GET /api/config`.
- Breaking local mode or existing local torrents/seeding when switching targets.

## Constraints and facts (verified against TorBox OpenAPI, `https://api.torbox.app/openapi.json`)

- Base URL `https://api.torbox.app`, auth `Authorization: Bearer <key>`.
- `POST /v1/api/torrents/createtorrent` (multipart): `file` (.torrent), `seed`
  (1 auto, 2 seed, 3 don't), `allow_zip`, `name`, `as_queued`, `add_only_if_cached`.
  Returns the TorBox `torrent_id`.
- `GET /v1/api/torrents/mylist?id=<torrent_id>&bypass_cache=true` — status, progress,
  `download_finished`/state, and `files[]` with `id`, `name`/path, `size`.
- `GET|POST /v1/api/torrents/checkcached?hash=...&format=object` — batch cache check.
- `GET /v1/api/torrents/requestdl?token=&torrent_id=&file_id=&user_ip=` — returns a CDN
  link valid ~3h to start. (`redirect=true` permalinks exist but embed the key — not used.)
- nCore torrents are private, so TorBox must receive the `.torrent` file (with passkey);
  adding by magnet/infohash alone won't work. TorBox's article says all private trackers
  work but nCore is not on the verified list — first real test is the acceptance check.
- TorBox seeds from a cluster of IPs; nCore may or may not tolerate this. Risk accepted
  by the admin; documented in README.
- Stremio stream objects: when playing via TorBox, the stream must carry only `url`
  (no `infoHash`/`fileIdx`), otherwise Stremio may use its own torrent engine.
- Stremio can't show an error message on play; a failed/unready stream just errors.

## Approaches considered

1. **TorBox only (chosen).** On play, upload to TorBox and redirect to its CDN link; if not
   ready, tell the user to retry. Simplest; local disk unused; cached streams labelled.
   Cost: first play of an uncached torrent means waiting.
2. **Hybrid.** Add to TorBox and stream locally meanwhile, switch once ready. Plays
   immediately but keeps local disk/seeding and two systems tracking one torrent —
   defeats the point of moving downloads off the box.
3. **Magnet/infohash only.** Ruled out: nCore torrents are private.

The admin picked approach 1 and a single server-wide key.

## Design

### Configuration

- `configuration` table gains `downloadTarget` (`'local' | 'torbox'`, default `'local'`)
  and `torboxApiKey` (nullable text). New drizzle migration.
- `createConfigSchema` / `updateConfigSchema`: `downloadTarget` enum and `torboxApiKey`
  (required when target is `torbox`, via refine). On save with `torbox`, validate the key
  with a cheap TorBox call (e.g. `GET /v1/api/user/me`) and reject with a clear message if
  invalid.
- `GET /api/config` never returns the raw key: return `hasTorboxApiKey: boolean` instead.
  On update, an empty/omitted key means "keep the existing one".
- UI (`AddonSettingsFields`): a "Download target" select (Local / TorBox) and, when TorBox
  is selected, a password-type "TorBox API key" field. Used by both setup and settings.
- `/api/config/issues` gains `isTorboxOk` when target is `torbox`.

### TorBox client (`src/server/app/torbox/`)

A small service wrapping the endpoints above using the project's existing HTTP stack
(undici, as used by the nCore service), reading the key from config at call time.
Methods: `checkCached(hashes)`, `createTorrent(torrentBuffer, name)`,
`getTorrent(torboxId)`, `findTorrentByHash(infoHash)` (via mylist),
`getDownloadLink(torboxId, fileId, userIp?)`, `validateKey()`.
Errors are wrapped in `AppError` with useful messages and logged with the existing logger.

### Mapping infohash → TorBox torrent

New table `torbox_torrents`: `infoHash` (PK), `torboxId`, `createdAt`. Avoids re-uploading
and lets us look up status cheaply. If the stored id is gone on TorBox (deleted there),
fall back to re-upload. Concurrent plays of the same infohash share one in-flight upload
(same pattern as `pendingTorrentInitializations` in `TorrentStore`).

### Stream list (`GET /api/auth/:token/stream/:type/:imdbId`)

- In `torbox` mode, one batched `checkCached` call for all listed infohashes. Failure is
  logged and treated as "nothing cached" — the list must still render.
- `convertTorrentToStream` omits `infoHash`/`fileIdx` in torbox mode and adds a cached
  line to the description (`⚡ TorBox` / HU equivalent) for cached ones, and a
  "downloads on TorBox first" line for the rest.
- Play URL stays the same addon URL (key never exposed).

### Play (`GET /api/auth/:token/stream?...`)

In `torbox` mode:

1. Record the user↔torrent view (`insertUserTorrentFileRecord`), as today.
2. Find the TorBox torrent (mapping table → `mylist`), else download the `.torrent` from
   nCore (existing `downloadAndParseTorrent`) and `createTorrent` with `seed=2`,
   `allow_zip=false`; store the mapping.
3. If TorBox reports the download finished: match the requested `filePath` to a TorBox
   file (by path, falling back to name + size), call `getDownloadLink` with the client IP,
   respond `302` to the CDN link.
4. If not finished: respond `302` to a short bundled placeholder video ("Downloading on
   TorBox — try again in a few minutes"), served as a static asset, so Stremio shows
   something meaningful instead of a generic error.
5. `HEAD` keeps working: return size from TorBox file list when known, else from the
   nCore `.torrent` (existing `getTorrentFileSizes` path).

Local mode is unchanged; existing local torrents keep loading and seeding at startup in
either mode (switching target doesn't strand them).

### Docs

README: TorBox section — how to enable, the private-tracker/IP-cluster risk, and that
first play of an uncached torrent needs a retry.

## Testing

- Unit tests for the TorBox service against mocked HTTP (existing vitest setup).
- Route tests: torbox mode list (cached labels, no infoHash), play redirect when
  finished, placeholder when not, upload deduplication, key never in responses.
- Manual acceptance with the admin's key: one nCore torrent added via the UI flow,
  downloads on TorBox, plays in Stremio, shows as seeding on TorBox.

## Left to the builder

- Exact TorBox response field names (confirm from the OpenAPI spec) and file-path matching
  details.
- How the placeholder video is produced (generated once with ffmpeg and committed, or a
  tiny existing asset).
- Description wording/emoji and Hungarian translations, following existing style.
