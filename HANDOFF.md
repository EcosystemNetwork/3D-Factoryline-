# 3D Factoryline handoff

Read this before changing the app. It matches the code on `main` as of this commit. It does not describe work that is only planned.

LOAR API gaps for their developers: [docs/LOAR_HANDOFF.md](docs/LOAR_HANDOFF.md).

## 1. What this is

3D Factoryline was built for the **Sleigh the Backlog** hackathon (Vercel × Factory × Orion) on **13 Dec 2026**. The product takes the **LOAR Greenwood** universe backlog and walks each character through:

1. **Generate / Texture / Rig** via the Tripo3D HTTP API (`https://openapi.tripo3d.ai/v3`)
2. **Equip** with headless Blender (`blender --background --python`)
3. **Fit Check** (BVH overlap, bone, scale, posed overlap, contact-sheet renders, up to two auto-fixes)
4. **Ship** only when that fit check passes

Sponsor pieces in the repo:

- **Vercel**: Next.js app, `vercel.json` cron, `@vercel/board` task create route, `@vercel/sandbox` fit-check route.
- **Factory**: `@factory/droid-sdk` `createWorkstream` (`POST /api/v0/sessions/workstreams`). The model id used when a workstream is started is `auto` (Factory Router). The board’s “Run all backlog” button does **not** call Factory.
- **Tripo3D**: `lib/tripo.ts` and `POST /api/live/step`.

The on-screen queue is a **demo replay**. It moves cards and enforces the concurrency numbers in the browser. It does not call Tripo, Factory, or Vercel Sandbox.

## 2. Architecture

Next.js 15 App Router. UI state for the queue lives in the browser. LOAR reads and paid calls are server routes.

### Folder map

| Path | Role |
| --- | --- |
| `app/page.tsx` | Board. Loads the backlog and renders `FactoryBoard`. |
| `components/FactoryBoard.tsx` | Queue UI, Sample preview panel, stage columns, “Run sample” (real) / “Demo all” (replay), sandbox log stream. |
| `components/SiteHeader.tsx` | Board / Gallery / Setup nav. |
| `components/GalleryBoard.tsx` | Gallery filters and cards. |
| `components/CharacterStage.tsx` | three.js turntable. |
| `app/characters/[slug]/page.tsx` | Wren fit-check page, or a LOAR body page for any other entity id. |
| `app/gallery/page.tsx` | Shipped count plus LOAR bodies. |
| `app/setup/page.tsx` | Secret **names** and whether each is set. No values. |
| `lib/backlog.ts` | `entities.list` for universe `0xe9195753dbf2933d6fd2f71227f900af914428dd`. Falls back to `data/loar-snapshot.json`. |
| `lib/scheduler.ts` | Client queue rules. `scripts/check-queue.ts` asserts the first tick, the drain, and a sample run that leaves other jobs queued. |
| `lib/limits.ts` | Concurrency clamps. |
| `lib/tripo.ts` | Tripo throttle and 429 backoff. |
| `lib/factory.ts` | One workstream start. Used by `POST /api/live/workstream`. |
| `lib/sandbox-fit.ts` | `runFitInSandbox`: sandbox create (from `GREENWOOD_SANDBOX_SNAPSHOT` when set, else apt-installs Blender), optional `equip.py`, `fit_check.py`, snapshot. `runWrenFitInSandbox` wraps it for Wren’s stand-in GLB. |
| `lib/loar-model.ts` | Looks up a character’s GLB on LOAR (rigged first) and downloads it, max 20MB, LOAR file store only. |
| `app/api/sandbox/fit/route.ts` | SSE log stream. `{}` runs Wren; `{ jobId }` downloads that LOAR character, equips a bow, and fit-checks it. Requires Cursor app identity. Up to `min(MAX_CONCURRENCY, 10)` runs per server instance. |
| `scripts/run-fit-sandbox.ts` | Same path from the terminal: `node --env-file=.env.local --experimental-strip-types scripts/run-fit-sandbox.ts [entityId]`. Writes `fit-runs/*.json` (gitignored). |
| `app/api/live/step/route.ts` | One Tripo phase: `generate`, `texture`, `rig`, or `poll`. Identity required. 24 calls/minute cap. |
| `app/api/live/workstream/route.ts` | Starts one Factory workstream. Identity required. |
| `app/api/board/route.ts` | Creates up to `MAX_CONCURRENCY` Vercel Board tasks on channel `greenwood`. Identity required. Not called by the board button. |
| `app/api/loar/writeback/route.ts` | `POST /v1/universes/:id/submissions` only when write-back is on. |
| `app/api/loar/model/route.ts` | Proxies a LOAR GLB from `firebasestorage.googleapis.com` (max 20MB). |
| `app/api/cron/tick/route.ts` | Daily cron. Returns limits. Does not start jobs. |
| `app/api/capabilities/route.ts` | Booleans for which integrations have credentials. |
| `scripts/blender/equip.py` | Parents a bow or sword onto a rigged GLB. Finds the right hand under UE, Rigify, Mixamo, and LOAR (`R_Hand`) names. |
| `scripts/blender/fit_check.py` | Fit check, two auto-fixes, `report.json`, contact sheets. |
| `public/fitcheck/wren/` | Recorded Wren report and renders. |
| `public/models/wren-under-test.glb` | CC0 Quaternius ranger with a bow. Not a Tripo mesh. See `CREDITS.md`. |
| `cursor/identity.js` | Signed-in viewer for paid routes. Do not edit. |

### Data flow

1. `getBacklog()` calls `GET https://api.loar.fun/trpc/entities.list` (public). A person is a job if they lack a model, a rig, or equipment. Missing model also counts as missing texture.
2. Jobs that include `model` use stages `generate → texture → rig → equip → fit → ship`. Jobs that already have a model start at `equip`.
3. The **Sample preview** panel shows which characters `pickSample` will take before anything runs: Wren first, then the rest in proportion to the backlog (need a body vs gear only, at least one of each), spread across the list so roles vary. `SAMPLE` is capped at 10 (the Hobby sandbox cap).
   **Run sample** is the real run. It ticks only the sampled jobs and starts a Vercel Sandbox for each one that has a rigged LOAR model (see 5). When it drains, the panel shows each character’s result, main issue, sandbox id, and the final front / side / back renders.
   **Demo all N** is the demo: it replays the whole backlog with `tickQueue` on a 420ms timer and starts no sandbox. Sampled characters keep their real result. If no sample has finished yet, it asks for confirmation first.
4. The featured job is Wren Ashby. Her pass/fail comes from `public/fitcheck/wren/report.json`. That file has `"pass": false`, so she becomes **Needs human** and is not shipped.
5. Run sample starts a real sandbox for every sampled job that already has a rigged LOAR model (no `model` or `rig` gap), at most `min(MAX_CONCURRENCY, 10)` at once. The LOAR download and sandbox creation retry transient failures; creation uses `Sandbox.getOrCreate` by name, so a retry after a lost response reuses the sandbox instead of failing. Those cards wait at Fit check for the real result: pass ships, fail or error goes to **Needs human**, and the card shows the sandbox id. Stop aborts runs that have not started; ones already running finish on the server.
   Every other job that reaches Fit Check becomes `replayed` (“Demo timing only. Not fit-checked, not shipped.”).
6. A separate button, **Run fit check in Vercel Sandbox**, `POST`s `/api/sandbox/fit` and appends SSE log lines. Only a returned sandbox session id changes that card’s backend label.

### Queue numbers

From `lib/limits.ts` and `lib/tripo.ts`:

- `MAX_CONCURRENCY` default **10**, clamped 1–10000. The UI copy treats 10 as the Hobby sandbox cap and 10000 as Pro.
- `TRIPO_MAX_CONCURRENT` default **2**, clamped 1–8. Generate, texture, and rig count as Tripo stages. Equip does not, so gear-only jobs can fill the other slots.
- `TRIPO_MIN_INTERVAL_MS` default **1100**. Starts are spaced at least that far apart.
- Tripo HTTP 429 waits on `Retry-After` or doubles from 2s up to 30s, for at most 5 attempts.
- The demo scheduler copies those caps. It does not send Tripo requests. Holding for a Tripo slot is a status (`holding` / “Tripo wait”) inside `tickQueue`.

`scripts/check-queue.ts` checks a 6-cast + 20-gear fixture: first tick is 10 running, 2 of them on a Tripo stage, and a failed featured fit check does not ship.

### Fit Check

`scripts/blender/fit_check.py`:

- BVH triangle overlap between the gear mesh and the body.
- Bone must be a hand or back bone (`hand_r`, `hand_l`, `Palm.R`, `Palm.L`, `spine_02`, `spine_03` depending on the check site). Length must sit between 0.55m and 1.45m. A back-mounted bow must be upright.
- Same overlap after an arms-up pose and a walk (or jog) frame.
- Front, side, and back workbench renders.

Auto-fix, at most two tries: (1) search offsets and re-parent onto `spine_03` (or `spine_02`), upright; (2) push the gear along the nearest body normal. A third failure sets `needsHuman` and does not write `equipped-pass.glb`.

The Wren file on disk failed. Last attempt: idle overlap 14, arms-up 14, walk 0, bone `spine_03`, length 1.15m. The character page turns that into five checks (3 pass / 2 fail) and lists the two fix lines.

### Demo replay

“Run all backlog” is the replay. The log says so. Typed “New Character” only inserts another queued card with all four gaps. It does not call Tripo.

## 3. Setup

```bash
npm install
npm run dev
```

`npm run build` and `npm run start` are the production path. Node 22 was used here. `node --experimental-strip-types scripts/check-queue.ts` runs the queue check.

Copy `.env.example` to `.env.local` for local secrets. Never commit values.

| Name | For | Where to get it |
| --- | --- | --- |
| `SANDBOX_ACCESS_TOKEN` | Vercel access token passed to `Sandbox.create` as `token`. | vercel.com/account/tokens |
| `SANDBOX_TEAM_ID` | Passed as `teamId`. | Team id in the Vercel team settings URL. |
| `SANDBOX_PROJECT_ID` | Passed as `projectId`. | Project id in that project’s settings. |
| `VERCEL_TOKEN`, `VERCEL_TEAM_ID` or `VERCEL_ORG_ID`, `VERCEL_PROJECT_ID` | Same trio if you set them on a Vercel project. This preview host refuses to store names that start with `VERCEL_`. | Vercel project / token settings. |
| `VERCEL_OIDC_TOKEN` | Used when the token trio is absent. Vercel sets this on deployments. | Automatic on Vercel. Do not paste it into the repo. |
| `GREENWOOD_SANDBOX_SNAPSHOT` | Optional snapshot id. When set, the fit route boots from it and skips `apt-get`. | Printed by the first successful sandbox run. None exists yet. |
| `TRIPO_API_KEY` | Bearer token for `https://openapi.tripo3d.ai/v3`. | Tripo API keys. |
| `TRIPO_MAX_CONCURRENT` | Parallel Tripo calls. Default 2. | This repo. |
| `TRIPO_MIN_INTERVAL_MS` | Minimum gap between Tripo starts. Default 1100. | This repo. |
| `FACTORY_API_KEY` | Bearer key for `createWorkstream`. | Factory account settings. |
| `FACTORY_ENVIRONMENT_ID` | Workstream target `kind: "environment"`. | Factory environments list. |
| `FACTORY_COMPUTER_ID` | Workstream target `kind: "computer"` if you do not set an environment. | Factory computers list. |
| `BOARD_TOKEN` | `@vercel/board` when OIDC is absent. | Vercel Board token. |
| `LOAR_API_KEY` | Bearer key for write-back only. The backlog read is public. | LOAR API key with `universes.submit`. |
| `LOAR_API_BASE_URL` | API origin. Unset code uses `https://api.loar.fun`. | Your LOAR server, if it is not the public one. |
| `LOAR_WRITEBACK` | Must be the exact word `true` or write-back stays off. | You set this. |
| `MAX_CONCURRENCY` | Job slots. Default 10. | This repo. |
| `CRON_SECRET` | If set, `GET /api/cron/tick` requires `Authorization: Bearer` that value. | You generate it. Vercel Cron can send it. |

`/setup` reads these names and shows Set or Not set. It never renders the values.

Paid routes call `getIdentity` from `cursor/identity.js`. Locally, with neither `CURSOR_APP_ID` nor `VERCEL` set, that helper simulates a viewer so the routes are reachable. On the published host it requires a real Cursor sign-in.

## 4. Current status

Verified:

- `npm run build` succeeds.
- `scripts/check-queue.ts` passes.
- Board loads the live LOAR list (107 people: 6 need a body, 101 need gear) and “Run all backlog” shows **Running 10 / queued …** with Tripo at 2/2.
- Wren’s fit-check page matches `public/fitcheck/wren/report.json`. That Blender run was on the **build host**, not in Vercel Sandbox.
- Gallery and setup render. Setup showed **0 of 4 connected** on this machine.
- Screenshots in `docs/screenshots/` are from that local production server.

Not done:

- **No Vercel Sandbox run.** No token trio and no OIDC token were present, so every card stays **local**. There is no sandbox id and no snapshot id.
- Factory workstream, Tripo live step, and Board task create are implemented and untested against live keys.
- LOAR write-back is off. It has not been called.
- The app has **not been published**. There is no live URL.
- `cursor[bot]` could push `EcosystemNetwork/3D-Factoryline-` and got **403** on `TheMasterClaw/3D-Factoryline-`.

## 5. Known issues and next steps

- **Sandbox.** Put the three `SANDBOX_*` values in the host secrets, open Wren’s page or the board button, and confirm the SSE log names a real session id. Then set `GREENWOOD_SANDBOX_SNAPSHOT` from the log so the next boot skips apt. First boot installs `blender` plus `libxi6 libxxf86vm1 libxrender1 libgl1 libsm6 libxext6 libxfixes3` and can exceed a short serverless limit (`maxDuration` on the route is 800).
- **Scaling.** The UI can queue all 107 jobs, but only Wren has a real fit-check artifact. The other cards are timing. A real 100-model run needs Pro concurrency, the Tripo cap raised on purpose, and durable job state. The queue is in React state and dies on refresh. Cron does not resume it.
- **Auth.** Paid routes trust Cursor identity. There is no second login. Do not add a password gate.
- **Write-back** posts a public https GLB URL to LOAR’s review queue. It does not write canon by itself. Keep `LOAR_WRITEBACK` unset until that is intended.
- **Fit check still fails** the Wren stand-in (idle and arms-up overlap after two fixes). Ship stays closed for her.
- **Gallery “Download GLB”** only appears when LOAR returned a Firebase Storage model URL. The six lore leads have none.
- **Contact sheets** are small in frame. They are the real renders.

## 6. Design

Stitch project id **1837195119427540096**.

Tokens used in `app/globals.css`:

- Gold `#D4AF37`
- Page `#0B1410`
- Cards `#12201A`
- Warm accent `#201C12`
- Pass `#22C55E`
- Fail `#EF4444`
- Needs human amber `#F5B942`

Fonts: **Cinzel** for headings and the wordmark, **Public Sans** for body and the board headline, **JetBrains Mono** for labels, logs, and key names. Loaded from Google Fonts in `app/layout.tsx`. One gold primary button per screen (`Run all backlog`, `Open 3D page`).

Screenshots:

- `docs/screenshots/01-board.png`
- `docs/screenshots/02-fit-check.png`
- `docs/screenshots/03-gallery.png`
- `docs/screenshots/04-setup.png`

## 7. Repos

- Canonical GitHub: https://github.com/TheMasterClaw/3D-Factoryline-
- Mirror this agent can push: https://github.com/EcosystemNetwork/3D-Factoryline- (`main`)
- Origin remote for this workspace: the private Origin draft `eericnans/tmp-d904edd8dad89102`, branch `cursor/greenwood-factory-67c5`

Push new commits to `EcosystemNetwork/3D-Factoryline-` `main`. The owner mirrors that to TheMasterClaw. Do not force-push either `main`.
