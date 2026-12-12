# TorBox Download Target Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let the admin pick TorBox as the download target so that playing an nCore stream uploads the `.torrent` to TorBox and redirects Stremio to TorBox's CDN link.

**Architecture:** A `torbox` server module wraps the TorBox REST API (undici `fetch`, bearer key from the DB config). A `TorboxStore` maps nCore infohashes to TorBox torrent ids (new table) and dedupes concurrent uploads. The stream routes branch on `config.downloadTarget`: list streams get cached labels and no `infoHash`, and play responds `302` to a CDN link, or to a bundled placeholder video while TorBox is still downloading. Local mode is untouched.

**Tech Stack:** Hono, drizzle-orm (SQLite, better-sqlite3), zod v4, undici, vitest, React + TanStack Form + HeroUI.

**Spec:** `docs/superpowers/specs/2026-12-12-torbox-target-design.md`

## Global Constraints

- TorBox base URL `https://api.torbox.app` (add env `TORBOX_API_URL`, default that value, like `NCORE_URL`); auth header `Authorization: Bearer <key>`.
- The TorBox API key must never appear in any response body or in any URL sent to Stremio. `GET /api/config` returns `hasTorboxApiKey: boolean`, never `torboxApiKey`.
- Uploads use `seed=2` and `allow_zip=false`.
- In torbox mode, stream objects carry `url` only: no `infoHash`, no `fileIdx`.
- Local mode behaviour and existing tests stay unchanged; existing local torrents keep loading and seeding at startup in either mode.
- Every user-facing string has EN and HU variants, following `getStreamDescription` in `src/server/app/stream/stream.utils.ts`.
- Use HTTP via `fetch` from `undici` (it is globally mocked in tests by `src/server/test-utils/setup.ts`; use `fetchMock` from `src/server/test-utils/fetch-mock.ts`).
- Run `pnpm check` and `pnpm test` before each commit.

## Review Focus

1. **Torrent already in the TorBox account but not in our mapping table** (added manually on the website, or the DB was reset): play must still work and not fail on a duplicate. → Task 3 test `reuses the existing TorBox torrent when createtorrent reports it already exists`.
2. **Mapped TorBox torrent deleted on TorBox** (`mylist?id=` returns an error or no data): re-upload instead of returning 500. → Task 3 test `re-uploads when the mapped TorBox torrent no longer exists`.
3. **TorBox down or the key revoked while listing streams**: the stream list must still render, with no cached labels. → Task 4 test `still lists streams when checkCached fails`.
4. **Requested file path doesn't match any TorBox file name exactly** (TorBox may drop or rename the root folder): fall back to basename + size, else 404. → Task 5 tests `matches file by basename and size` and `returns 404 when no TorBox file matches`.
5. **Admin switches to TorBox in settings without re-entering the key** when one is already stored, or with no key stored at all: keep the stored key in the first case, return 400 in the second. → Task 2 tests `keeps existing key when update omits it` and `rejects torbox target without any key`.

---

### Task 1: TorBox API client

**Files:**

- Create: `src/server/app/torbox/torbox.service.ts`, `src/server/app/torbox/torbox.types.ts`, `src/server/app/torbox/index.ts`
- Modify: `src/server/env/env.ts` (add `TORBOX_API_URL: z.string().url().default('https://api.torbox.app')`)
- Test: `src/server/app/torbox/tests/torbox.service.test.ts`

**Interfaces:**

- Produces (`torbox.types.ts`):
  - `TorboxFile = { id: number; name: string; shortName: string; size: number }`
  - `TorboxTorrent = { id: number; hash: string; name: string; downloadFinished: boolean; progress: number; downloadState: string; files: TorboxFile[] }`
- Produces `class TorboxService` (export singleton `torboxService`). Every method takes `apiKey: string` as its first argument; the service has no config dependency.
  - `validateKey(apiKey): Promise<boolean>` calls `GET /v1/api/user/me`. Returns true on `success`, false on 401/403 or `success:false`, and throws `AppError` on network errors.
  - `checkCached(apiKey, hashes: string[]): Promise<Set<string>>` calls `GET /v1/api/torrents/checkcached?hash=<comma list>&format=list`, in chunks of 100. Returns lowercase hashes. An empty input makes no request.
  - `createTorrent(apiKey, { torrentBuffer: Buffer; name: string }): Promise<{ torrentId: number; hash: string }>` posts multipart to `/v1/api/torrents/createtorrent` with `file` (blob, filename `<name>.torrent`), `name`, `seed=2`, `allow_zip=false`.
  - `getTorrent(apiKey, torrentId: number): Promise<TorboxTorrent | null>` calls `GET /v1/api/torrents/mylist?id=<id>&bypass_cache=true`. Returns null when `success:false` or `data` is empty.
  - `findTorrentByHash(apiKey, infoHash: string): Promise<TorboxTorrent | null>` calls `GET /v1/api/torrents/mylist?bypass_cache=true` and matches `hash` case-insensitively.
  - `getDownloadLink(apiKey, { torrentId: number; fileId: number; userIp?: string }): Promise<string>` calls `GET /v1/api/torrents/requestdl?token=<key>&torrent_id=&file_id=[&user_ip=]` with no `redirect`, and returns `data`. This request goes server-to-TorBox only.
- Every non-`success` response (except the documented null/false cases) throws `AppError` whose message includes TorBox's `error`/`detail`. The key must not appear in messages; build URLs for logs without `token`.

- [ ] **Step 1: Write failing tests** in `torbox.service.test.ts` using `fetchMock.mockResolvedValueOnce(Response.json({...}))`:
  - `sends bearer auth header`: `getTorrent('KEY', 1)` → `fetchMock.mock.calls[0][1].headers` contains `Authorization: 'Bearer KEY'`, and the URL is `https://api.torbox.app/v1/api/torrents/mylist?id=1&bypass_cache=true`.
  - `maps mylist response`: `data` `{ id: 7, hash: 'ABC', name: 'n', download_finished: true, progress: 1, download_state: 'uploading', files: [{ id: 0, name: 'n/a.mkv', short_name: 'a.mkv', size: 10 }] }` → equals `{ id: 7, hash: 'abc', name: 'n', downloadFinished: true, progress: 1, downloadState: 'uploading', files: [{ id: 0, name: 'n/a.mkv', shortName: 'a.mkv', size: 10 }] }`.
  - `getTorrent returns null when torrent is missing`: `{ success: false, error: 'DATABASE_ERROR', data: null }` → `null`.
  - `createTorrent posts multipart with seed=2 and allow_zip=false`: inspect the `FormData` body. `seed === '2'`, `allow_zip === 'false'`, `file` is a Blob. Returns `{ torrentId: 5, hash: 'abc' }`.
  - `checkCached chunks by 100 and returns lowercase set`: 150 hashes make 2 calls. `data: [{ hash: 'AA' }]` → `new Set(['aa'])`. Empty input makes 0 calls.
  - `validateKey returns false on 401`.
  - `getDownloadLink returns CDN url`, and `error messages never contain the key`: a failing `requestdl` throws an error whose `message` does not contain `'KEY'`.
- [ ] **Step 2:** Run `pnpm vitest run src/server/app/torbox`. Expected: FAIL (module not found).
- [ ] **Step 3:** Implement the types, env var and `TorboxService` per the Interfaces block. Use undici `fetch` and `FormData`, and the existing `logger` at debug level for requests.
- [ ] **Step 4:** Run `pnpm vitest run src/server/app/torbox`. Expected: PASS.
- [ ] **Step 5:** Run `pnpm check`, then commit: `git add src/server/app/torbox src/server/env/env.ts && git commit -m "feat: add TorBox API client"`

### Task 2: Download target + API key in configuration

**Files:**

- Modify: `src/server/db/schema.ts`, `src/server/schemas/config.schema.ts`, `src/server/app/config/config.utils.ts`, `src/server/app/config/config.types.ts`, `src/server/app/config/config.routes.ts`, `src/server/test-utils/config.ts`
- Create: migration via `pnpm migration:generate --name=torbox-target` (adds both columns and the `torbox_torrents` table from Task 3; generate once, after both schema edits are in. Do the Task 3 schema edit here too.)
- Test: `src/server/app/config/tests/config.routes.test.ts`

**Interfaces:**

- Consumes: `torboxService.validateKey(apiKey)` (Task 1).
- Produces:
  - `configurationTable.downloadTarget: text({ enum: ['local','torbox'] }).notNull().default('local')`, `configurationTable.torboxApiKey: text()` (nullable).
  - `torboxTorrentsTable` (`snakeCase.table('torbox_torrents', …)`): `infoHash text PK`, `torboxId integer notNull`, `createdAt integer timestamp default unixepoch ms` (same default expression as `usersTorrentsTable.createdAt`).
  - `export const downloadTargetValues = ['local', 'torbox'] as const; export type DownloadTarget = …` in `src/server/app/config/config.constants.ts`.
  - Schemas: `createConfigSchema` gains `downloadTarget: z.enum(downloadTargetValues).default('local')` and `torboxApiKey: z.string().trim().optional()`. Add a refine on `createConfigSchema` only: torbox requires a non-empty key. `updateConfigSchema` doesn't get the refine, because an omitted key means keep the stored one.
  - `getConfig(): ConfigurationResponse | null` now returns `Omit<Configuration, 'torboxApiKey'> & { localUrl: string; hasTorboxApiKey: boolean }`.
  - New `getTorboxApiKey(): string | null` in `config.utils.ts` (server-only; reads the raw column).
  - `configRequestToInsertStatement(data, existingKey: string | null)` writes `downloadTarget`, and `torboxApiKey = data.torboxApiKey || existingKey`.
  - `POST`/`PUT /api/config`: when the resulting target is `torbox`, call `validateKey`. If there's no key, return 400 `"TorBox API key is required."`. If the key is invalid, return 400 `"Invalid TorBox API key."`.
  - `GET /api/config/issues` returns `{ isNcoreOk, isTorboxOk }`. `isTorboxOk` is `null` in local mode, otherwise the result of `validateKey` (false on throw).
- `configureApp()` default config gains `downloadTarget: 'local', torboxApiKey: null`.

- [ ] **Step 1: Write failing tests** in `config.routes.test.ts`, mocking `vi.spyOn(torboxService, 'validateKey')`:
  - `GET /config never returns torboxApiKey`: `configureApp({ downloadTarget: 'torbox', torboxApiKey: 'SECRET' })` → the body has no `torboxApiKey` key, `hasTorboxApiKey === true`, and `JSON.stringify(body)` doesn't contain `'SECRET'`.
  - `PUT saves torbox target with valid key`: `validateKey → true` → 200, and the DB row has `downloadTarget 'torbox'`, `torboxApiKey 'K1'`.
  - `keeps existing key when update omits it`: stored `'K1'`, PUT `{ ..., downloadTarget: 'torbox' }` without a key → 200, and the DB still has `'K1'`. `validateKey` was called with `'K1'`.
  - `rejects torbox target without any key`: no stored key → 400 with message `TorBox API key is required.`
  - `rejects invalid key`: `validateKey → false` → 400 `Invalid TorBox API key.`, and the DB is unchanged.
  - `POST setup with torbox target validates key` (create path, same as above).
  - `issues reports isTorboxOk null in local mode` and `isTorboxOk false when validateKey throws`.
- [ ] **Step 2:** Run `pnpm vitest run src/server/app/config`. Expected: the new tests FAIL.
- [ ] **Step 3:** Edit `schema.ts` (both tables). Run `pnpm migration:generate --name=torbox-target` and check that the generated `migration.sql` adds two columns and the new table, with no table rebuild of unrelated tables. Implement the schema, utils and route changes per Interfaces.
- [ ] **Step 4:** Run `pnpm test`. Expected: all server tests PASS, including the existing config tests. Update `expect.objectContaining(testConfig)` in the existing GET test so it ignores `torboxApiKey`.
- [ ] **Step 5:** Run `pnpm check`, then commit: `git commit -m "feat: store download target and TorBox key in config"` (include the migration folder).

### Task 3: TorboxStore (infohash → TorBox torrent)

**Files:**

- Create: `src/server/app/torbox/torbox.store.ts`
- Modify: `src/server/app/torbox/index.ts` (export `torboxStore`)
- Test: `src/server/app/torbox/tests/torbox.store.test.ts`

**Interfaces:**

- Consumes: `torboxService` (Task 1), `torboxTorrentsTable` and `getTorboxApiKey()` (Task 2), `ncoreService.getTorrentUrlByNcoreId`, `downloadAndParseTorrent` from `src/server/app/torrent/torrent-file.utils.ts`.
- Produces `class TorboxStore` with constructor `(torboxService: TorboxService, ncoreService: NcoreService)`, singleton `torboxStore`:
  - `ensureTorrent({ infoHash, torrentSourceId }): Promise<TorboxTorrent>`:
    1. Look up the mapping row. If one exists, `getTorrent(id)`; when that's non-null, return it.
    2. Otherwise download the `.torrent` from nCore and `createTorrent`.
    3. If `createTorrent` throws an error whose message mentions an existing/duplicate download, use `findTorrentByHash`.
    4. Upsert the mapping and return `getTorrent(newId)`.
    5. If there's still no torrent, throw `AppError` (502).
    - Concurrent calls for the same `infoHash` share one in-flight promise (same pattern as `pendingTorrentInitializations` in `TorrentStore`).
  - `getApiKeyOrThrow(): string` throws `AppError` (500, `"TorBox is selected but no API key is configured."`) when `getTorboxApiKey()` is null.

- [ ] **Step 1: Write failing tests** (spy on `torboxService` methods, `ncoreService.getTorrentUrlByNcoreId` and `torrentFileUtils.downloadAndParseTorrent`, as `stream.routes.test.ts` does):
  - `uploads and stores mapping on first call`: no row → `createTorrent` called once with the buffer → row `{ infoHash, torboxId: 5 }` exists, and the result is `getTorrent(5)`'s value.
  - `uses mapping without re-uploading`: row exists and `getTorrent` returns a torrent → `downloadAndParseTorrent` and `createTorrent` are not called.
  - `re-uploads when the mapped TorBox torrent no longer exists`: row `torboxId 5`, `getTorrent(5) → null`, `createTorrent → 9` → the row is updated to 9.
  - `reuses the existing TorBox torrent when createtorrent reports it already exists`: `createTorrent` rejects with `AppError('… already exists …')`, `findTorrentByHash` returns id 11 → the row is stored as 11.
  - `dedupes concurrent calls`: two simultaneous `ensureTorrent` calls → `createTorrent` is called once and both resolve to the same id.
  - `throws when no API key configured`.
- [ ] **Step 2:** Run `pnpm vitest run src/server/app/torbox`. Expected: the new tests FAIL.
- [ ] **Step 3:** Implement `TorboxStore`. The duplicate detection in step 3 of `ensureTorrent` is a best effort: if TorBox simply returns the existing `torrent_id` on a duplicate, the normal path already covers it. Confirm against the real API in Task 7 and adjust the match string.
- [ ] **Step 4:** Run `pnpm vitest run src/server/app/torbox`. Expected: PASS.
- [ ] **Step 5:** Run `pnpm check`, then commit: `git commit -m "feat: add TorBox torrent store"`

### Task 4: Stream list in TorBox mode

**Files:**

- Modify: `src/server/app/stream/stream.routes.ts`, `src/server/app/stream/stream.utils.ts`
- Test: `src/server/app/stream/tests/stream.routes.test.ts`, `src/server/app/stream/tests/stream.utils.test.ts`

**Interfaces:**

- Consumes: `torboxService.checkCached`, `getTorboxApiKey()`, `c.var.config.downloadTarget` (set by `useIsConfigured`; check it exposes the config and otherwise use `getConfig()`).
- Produces: `convertTorrentToStream` gains `torbox?: { isCached: boolean }`. When set, the returned stream omits `infoHash` and `fileIdx`, and `getStreamDescription` gets a `torboxStatus?: 'cached' | 'uncached'` parameter that prepends a line:
  - cached: EN `⚡ TorBox\n`, HU `⚡ TorBox\n`
  - uncached: EN `⏳ Downloads on TorBox first\n`, HU `⏳ Először letöltődik a TorBoxra\n`
  - Put the line before `warningLine`. `name` becomes `'stremio-ncore-addon ⚡'` for cached streams and stays `'stremio-ncore-addon'` otherwise.

- [ ] **Step 1: Write failing tests.**
  - `stream.utils.test.ts`, `torbox cached stream has no infoHash and has cached line`: `convertTorrentToStream({..., torbox: { isCached: true } })` → `infoHash` and `fileIdx` are undefined, the description starts with `⚡ TorBox`, and the `url` is unchanged.
  - `stream.utils.test.ts`, `uncached line in Hungarian`: `preferredLanguage HU` → the description starts with `⏳ Először letöltődik a TorBoxra`.
  - `stream.routes.test.ts`, `labels cached streams in torbox mode`: `configureApp({ downloadTarget: 'torbox', torboxApiKey: 'K' })`, `checkCached → new Set([torrentInfoHash])` → the response stream has no `infoHash`, the description contains `⚡ TorBox`, and `checkCached` was called once with `('K', [torrentInfoHash])`.
  - `stream.routes.test.ts`, `still lists streams when checkCached fails`: `checkCached` rejects → 200, the streams render with the uncached line, and `logger.warn` was called.
  - `stream.routes.test.ts`, `local mode unchanged`: the default config → stream has `infoHash` and `checkCached` isn't called.
- [ ] **Step 2:** Run `pnpm vitest run src/server/app/stream`. Expected: the new tests FAIL.
- [ ] **Step 3:** Implement the changes: in torbox mode, call `checkCached` once for all ordered torrents before mapping.
- [ ] **Step 4:** Run `pnpm vitest run src/server/app/stream`. Expected: PASS.
- [ ] **Step 5:** Run `pnpm check`, then commit: `git commit -m "feat: show TorBox cache status in stream list"`

### Task 5: Play via TorBox (redirect, placeholder, HEAD)

**Files:**

- Modify: `src/server/app/stream/stream.routes.ts`
- Create: `src/server/app/torbox/torbox.utils.ts` (`findTorboxFile`, `getClientIp`), `src/client/public/torbox-downloading.mp4`
- Test: `src/server/app/stream/tests/stream.routes.test.ts`, `src/server/app/torbox/tests/torbox.utils.test.ts`

**Interfaces:**

- Consumes: `torboxStore.ensureTorrent`, `torboxStore.getApiKeyOrThrow`, `torboxService.getDownloadLink` (Tasks 1 and 3), `insertUserTorrentFileRecord` (`src/server/app/torrent/torrent.db.utils.ts`), `getCurrentRequestUrl`.
- Produces:
  - `findTorboxFile(files: TorboxFile[], filePath: string, size?: number): TorboxFile | null`. It tries an exact `name === filePath` match first. Next it tries `name` ending with `'/' + filePath`. Last, it accepts a file whose `shortName === basename(filePath)` and whose size matches `size` (when given). Otherwise it returns null.
  - `getClientIp(c: Context): string | undefined`: the first entry of `x-forwarded-for`, else `getConnInfo(c).remote.address` from `@hono/node-server/conninfo`, else undefined. Never throws.
  - `TORBOX_PLACEHOLDER_PATH = '/torbox-downloading.mp4'` in `src/server/app/torbox/torbox.constants.ts`.
- Play route behaviour in torbox mode (`GET /api/auth/:token/stream`):
  1. `insertUserTorrentFileRecord(db, { userId, infoHash })`.
  2. `ensureTorrent`.
  3. If `downloadFinished`, `findTorboxFile`. With no match, throw the existing 404 via `throwFileNotFound`. Otherwise `getDownloadLink` with the client IP and `c.redirect(link, 302)`.
  4. If not finished, `c.redirect(`${addonUrl}${TORBOX_PLACEHOLDER_PATH}`, 302)` and log progress at info level.
- HEAD in torbox mode: keep using `getTorrentFileSizes` (it reads the nCore `.torrent`), so HEAD never triggers a TorBox upload.

- [ ] **Step 1: Write failing tests.**
  - `torbox.utils.test.ts`: `matches exact path`, `matches when TorBox adds a root folder` (`'x/The.Movie.2026/The.Movie.2026.mkv'`), `matches file by basename and size`, `returns null on size mismatch`, `getClientIp prefers x-forwarded-for`.
  - `stream.routes.test.ts` (torbox config, `ensureTorrent` and `getDownloadLink` spied):
    - `redirects to TorBox CDN when download finished`: `ensureTorrent → { downloadFinished: true, files: [{ id: 3, name: torrentFilePath, shortName: 'The.Movie.2026.mkv', size: 1024 }] }`, `getDownloadLink → 'https://cdn.torbox/x'` → status 302, `location` `https://cdn.torbox/x`, `getDownloadLink` called with `{ torrentId, fileId: 3 }`, and `torrentStore.addTorrent` not called.
    - `redirects to placeholder while downloading`: `downloadFinished: false` → 302, `location` ends with `/torbox-downloading.mp4`.
    - `returns 404 when no TorBox file matches`.
    - `records the user view in torbox mode`: the `users_torrents` row exists afterwards.
    - `never exposes the key`: the `location` header doesn't contain the configured key.
    - `HEAD does not upload to TorBox`: `ensureTorrent` not called.
- [ ] **Step 2:** Run `pnpm vitest run src/server/app/stream src/server/app/torbox`. Expected: the new tests FAIL.
- [ ] **Step 3:** Implement the utils and route branch. Create the placeholder: a ~10 s 720p H.264 MP4 with a black background and white text "Downloading on TorBox… try again in a few minutes" / "Letöltés a TorBoxra… próbáld újra pár perc múlva", under 300 KB. If ffmpeg isn't installed, generate it with `docker run --rm -v "$PWD":/w -w /w jrottenberg/ffmpeg:6-ubuntu …` using `color` + `drawtext`. Check that the file is served: `pnpm build && pnpm preview`, then `curl -I http://localhost:3000/torbox-downloading.mp4` → `200`, `Content-Type: video/mp4`.
- [ ] **Step 4:** Run `pnpm test`. Expected: PASS.
- [ ] **Step 5:** Run `pnpm check`, then commit: `git commit -m "feat: play streams through TorBox"`

### Task 6: Settings UI (setup + settings pages)

**Files:**

- Modify: `src/client/components/form/field-groups/addon-settings-fields.tsx`, `src/client/routes/setup.tsx`, `src/client/routes/_configured/_authenticated/settings/-components/config-settings-form.tsx`
- Test: `src/client/components/form/field-groups/addon-settings-fields.test.tsx` (new, browser vitest like `form-fields.test.tsx`)

**Interfaces:**

- Consumes: the schema fields `downloadTarget` and `torboxApiKey`, and `Configuration.hasTorboxApiKey` (Task 2, via `@server/exports`). Make sure `downloadTargetValues` is exported there.
- Produces: `AddonSettingsFields` default values gain `downloadTarget: 'local'` and `torboxApiKey: ''`, plus a new prop `hasTorboxApiKey?: boolean`.
  - **Download target:** a select labelled "Download target", with options "Local (this server)" / "TorBox", using the existing `field.SelectField`.
  - **API key field:** shown when the target is `torbox`. A text field labelled "TorBox API key" with `type="password"`, required on setup.
    - Description when `hasTorboxApiKey` is set: "A key is saved. Leave empty to keep it."
    - Description otherwise: "Find it at torbox.app/settings."
  - **Setup and settings pages:** both pass the new field names. The settings page passes `hasTorboxApiKey={config.hasTorboxApiKey}`. On submit, an empty `torboxApiKey` is sent as `undefined`.

- [ ] **Step 1: Write failing tests:**
  - `hides key field in local mode`.
  - `shows password key field when TorBox selected`: the input has `type === 'password'`.
  - `shows keep-existing hint when a key is saved`.
- [ ] **Step 2:** Run `pnpm vitest run src/client/components/form/field-groups`. Expected: FAIL.
- [ ] **Step 3:** Implement the fields and wire both forms.
- [ ] **Step 4:** Run `pnpm vitest run src/client`. Expected: PASS. Run `pnpm check`. Expected: no errors.
- [ ] **Step 5:** Commit: `git commit -m "feat: TorBox settings in setup and settings pages"`

### Task 7: README + end-to-end acceptance

**Files:**

- Modify: `README.md` (new "TorBox" section under Features/Setup)

- [ ] **Step 1:** Write the README section:
  - How to enable: Settings → Download target → TorBox, then paste the API key.
  - Uploaded torrents are seeded on TorBox so nCore credits your ratio.
  - Risk: TorBox seeds from a cluster of IPs, nCore isn't on TorBox's verified tracker list, and you use it at your own risk.
  - On first play of an uncached torrent, Stremio shows the "downloading" video; retry after a few minutes.
  - Local downloads already on disk keep seeding.
- [ ] **Step 2:** Rebuild and start the stack: `docker compose up -d --build`. Expected: the logs show `HTTP server started on port 3000!` and no migration errors.
- [ ] **Step 3:** Manual acceptance with the admin (needs their TorBox key, entered by them in the UI):
  1. Save the settings with TorBox. Invalid-key and keep-existing behaviour work.
  2. In Stremio, open a movie. Streams show `⚡`/`⏳` lines.
  3. Play an uncached stream. The placeholder plays, and the torrent appears on torbox.app with seeding on.
  4. After TorBox finishes, play again. The video streams from TorBox.
  5. Run `docker compose logs` and check that the key doesn't appear.
  - Record the duplicate-add behaviour seen on TorBox (Task 3 step 3) and adjust if needed.
- [ ] **Step 4:** Commit: `git commit -m "docs: document TorBox download target"`
