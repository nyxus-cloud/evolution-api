# Nyxus fork

This fork exists only to ship fixes that upstream has not released yet. Use the official image again as soon as a release carries them.

Branch `nyxus/2.4.0` is upstream `main` at `43079e42` (2.4.0: `2.4.0-rc3` plus the changelog, no code change; not tagged upstream yet) plus:

| Commit | What and why | Upstream |
| --- | --- | --- |
| `fix(whatsapp): keep the quote and mentions of text replies` | 2.4.0 reads `contextInfo` from `messageContextInfo` (device metadata only) and flattens `extendedTextMessage` to `conversation`, so text replies, also in disappearing chats, reach webhooks and storage without `stanzaId`, `participant`, `quotedMessage` and `mentionedJid` | PR #2654, issue #2713 |
| `feat(chat): look up the phones of LIDs in the local store` | `POST /chat/findLidPhones/{instance}`, used by Conecto to resolve LID-only contacts. 2.4.0's `fetchLid` goes the other way, one phone at a time. See below | none |
| `fix(whatsapp): keep a history batch when some messages cannot be stored` | One `messageHistoryNotice` (no `messageType`) or one row Postgres rejects made `createMany` lose a whole history batch, and one bad row aborted the rest of a `messages.upsert`. See below | none |
| `fix(whatsapp): keep the session on 440 and 402 and reconnect paired numbers after a restart` and `fix(whatsapp): a paired number waiting to reconnect reads connecting` | 2.4.0 logs out (removes the session, new QR code needed) on 440 and 402, leaves a paired number closed when its first connection after a restart fails, and reports a reconnecting number as `close`. See below | none |
| `fix(whatsapp): store connecting while a paired number waits to reconnect` | A restart during an outage left a reconnecting number stored as `close`, so boot never connected it again; a reconnect that failed to start left it waiting forever. See below | none |
| `fix(auth): fail the connection when stored credentials cannot be read` | 2.4.0 turns a failed read of the creds (Postgres, Redis or the file provider) into fresh creds that later overwrite the real session, so a database blip during a reconnect logs the number out. See below | none |
| `fix(whatsapp): never reconnect a removed or logged-out number` | A number deleted while a retry was scheduled kept reconnecting after removal. See below | none |
| `fix(auth): close a number whose stored credentials cannot be parsed` | Without it, a corrupt `Session` row kept a number in a silent `connecting` forever, and logout could not clear it. See below | none |
| `fix(auth): save the credentials without a separate existence check` | `saveKey` dropped a creds write when its existence check failed. See below | none |
| `fix(whatsapp): clear the removal flags when a connect starts` | A manual connect after a logout got no automatic retry when its creds read failed | none |
| `fix(auth): write the creds of a session in order` | Unserialized creds writes could commit an older snapshot after a newer one, for example a pre-pairing one, forcing a new QR code after a restart | none |
| `fix(whatsapp): stop the history fallback on database errors and insert in chunks` | Part of the history batch fix above | none |
| `fix(whatsapp): keep the messageContextInfo beside a disappearing message` | Unwrapping `ephemeralMessage` dropped the outer `messageContextInfo` (`messageSecret`, needed to decrypt poll votes and edits) | none |
| `fix(docker): stop printing the database URL` | `deploy_database.sh` and `generate_database.sh` echoed `DATABASE_URL`, password included, into the container log | none |
| `fix(whatsapp): handle the ffmpeg error of the audio conversion` | Every converted voice note logged an uncaught "Output stream closed" from fluent-ffmpeg. The voice-note duration needs no fork change: 2.4.0's Baileys measures it with `music-metadata` (`nyxus.5` showed 13 s for short notes, from `audio-decode` reading the whole 64 KiB Buffer pool). Known and accepted: the waveform of short notes (under ~5 s) can still be drawn from other audio, for the same `audio-decode` reason | none |
| `fix(database): run raw SQL in the schema of the connection URI` | The Prisma 7 pg adapter applies `?schema=` only to model queries, so `$queryRaw`/`$executeRaw` (stored-message lookup for quotes, edits and retries, chat labels, unread counts, Chatwoot ids) ran against `public`: quoted sends answered 400 and edits failed under `schema=evolution_api`. See below | none (no issue or PR found on 2026-12-22) |
| `fix(whatsapp): quote a LID contact's message in the chat it is sent to` | An inbound 1:1 message is stored LID-first (`remoteJid` `…@lid`, `remoteJidAlt` the phone), but sends go to the phone jid, so Baileys set `contextInfo.remoteJid` to the LID and WhatsApp labelled the quote as coming from another chat ("Você · Grupo"). When the stored `remoteJidAlt` is the destination, the quote takes the destination as `remoteJid` and keeps the LID as `participant`, as WhatsApp's own clients do. Group sends and real cross-chat quotes (a group message quoted in a private reply) are unchanged. Tests: `test/unit/quote-in-chat.test.ts`, `test/integration/raw-sql-schema.integration.test.ts` | none (no issue or PR found on 2026-12-22) |
| `ci: build the Nyxus image on nyxus tags` | Upstream workflows removed; `nyxus-image.yml` builds the image | n/a |

## Dropped from `2.4.0-rc2-nyxus.5` because 2.4.0 covers it

| Fork commit | Covered by |
| --- | --- |
| `fix(security): bind every request to the authenticated instance` (b5f32bb9) | #2549 and cee405c3: `abstract.router.ts` matches the mounted route and protects `instanceName`/`instanceId` |
| `fix(security): keep the body name on instance create` (659086a3) | same, `instanceId` stays protected on create |
| `fix(whatsapp): a replaced socket no longer starts another reconnect` (90717eca) | `createClient` ends the previous socket, `connection.update` is ignored for a replaced socket, `SocketRestartError` |
| Baileys patches `+001` (waveform), `+002` (history LID ↔ phone pairs) and `+003` (`<status>` ack) | Baileys 7.2.0: `Utils/history.js` and `process-message.js` store the history pairs; `Socket/messages-recv.js` acks `<status>` (`CB:status` → `handleStatus`, also in the offline queue) |
| Our whole reconnect policy (803c52c4, 2c5982b0): jitter, 2 s base | 2.4.0's `baileys-reconnect.ts` backoff (3 s doubling to 60 s) and optional circuit; only the rules below are kept |

## LID → phone (`findLidPhones`)

- `POST /chat/findLidPhones/{instance}` with `{ "lids": ["123@lid"] }` (1 to 200 distinct LID JIDs, `^\d+(:\d+)?@lid$`) answers `{ "phones": { "123@lid": "5511…@s.whatsapp.net" | null } }`. It reads only the auth-state `lid-mapping` store (`getPNsForLIDs`), never WhatsApp, and logs counts only.
- The store is filled by Baileys 7.2.0 itself (history sync pairs, `pnJid`/`lidJid` on conversations, `userReceipt` on own messages, live messages).
- Keep the endpoint until upstream ships an equivalent.

## History batches and `messages.upsert`

- Messages whose type `getContentType` cannot tell (`messageHistoryNotice`, `messageHistoryBundle`, `callLogMesssage`, `messageContextInfo`/`senderKeyDistributionMessage` only) or that miss another required `Message` column are not stored. History logs one line per batch: `History sync: skipped N of M messages that cannot be stored: {"messageType missing [messageContextInfo+messageHistoryNotice]": N}`.
- Bulk inserts (history messages and chats, `chats.upsert`, `contacts.upsert`, `contacts.update`) always go in chunks of 500 rows, each a single statement (well under Postgres's 32,767 bind values, so Prisma never splits it). A chunk that fails because of a row is retried row by row; only the failing rows are lost, logged as `... N of M ... not saved: {"<error class> <code> (<field>)": N}`, never content. `Message` has no unique key, so this is what keeps the fallback from inserting a row twice.
- Errors that are not about a row fail the batch: `P1xxx`, `P2021`, `P2022`, `P2024`, `P2028`, `P2034`, `P2037`, a `DriverAdapterError` whose SQLSTATE class is `08`, `40`, `53`, `55`, `57`, `58` or `XX` (connection, deadlock, resources, timeout, shutdown), and a plain `Error` with no code (pg-pool).
- In `messages.upsert` a message that cannot be stored is skipped (no webhook, as before) and the next message goes on.
- Tests: `test/unit/message-persistence.test.ts`; the Postgres cases are in `test/integration/history-batch.integration.test.ts`.

## Integration tests

`npm run test:integration` deploys the migrations, starts `dist/main.js` (run `npm run build` first) on port 38080, and needs a throwaway Postgres and Redis. Pass them on the command line, never in a file: `DATABASE_CONNECTION_URI='postgresql://…/<scratch db>?schema=public' CACHE_REDIS_URI='redis://localhost:6379/<free db>' npm run test:integration`. Run it before every tag; the fork has no CI tests. Run it also with a non-public schema (`?schema=evolution_it`), as production uses one; the harness and `raw-sql-schema.integration.test.ts` follow the schema of the URI.

## Reconnection

2.4.0's `reconnectDelayMs`, backoff and `ReconnectCircuit` stay as they are. `closeAction` in `baileys-reconnect.ts` adds only:

| Close | 2.4.0 | Nyxus |
| --- | --- | --- |
| 440 `connectionReplaced` | log out: session removed, new QR code | reconnect with backoff (3, 6, 12, 24 s); the 5th 440 without an open of `CONFIG_RECONNECT_STABLE_MS` (default 2 min) in between stops: closed, credentials kept |
| 402 (temporary ban) | log out: session removed | stop: closed, credentials kept |
| Paired number, first close after a restart (no `wuid`, no QR code yet) | stays closed, "waiting for QR code" | goes through the normal decision (reconnect with backoff on 408/428/500/515…, log out on 401/403/406) |
| Paired number waiting for a scheduled reconnect | `/instance/connectionState` reads `close`, stored `close` | reads `connecting` (as in `nyxus.4`/`nyxus.5`), so Conecto's reconnect grace applies, and is stored `connecting`, so a restart during an outage connects it again at boot |
| 408 while waiting for a pairing code | reconnect (Baileys set `creds.me`) | end the attempt, like a QR code that ran out |

- Paired means pair-success stored `creds.account` (`isPairedSession`); `creds.me` alone is set by `requestPairingCode` before the phone confirms.
- After a 440 stop, `/instance/connect` tries once more; another 440 before the connection has stayed open for `CONFIG_RECONNECT_STABLE_MS` stops again.
- Stop: `STATUS_INSTANCE` closed, `connectionStatus: close` with the disconnection code, `CONNECTION_UPDATE` close with `statusReason` 440 or 402, and no `logout.instance`, so `/instance/connect` resumes the stored session.
- One log line per close: `Connection closed, evaluating reconnection` with `statusCode`, `action` (`reconnect`/`stop`/`logout`), `paired`, `replacedInARow`, `delayMs`.
- A scheduled reconnect that fails to start is retried with the same backoff (3 s doubling to 60 s, with no attempt limit), still reading `connecting`. One dropped because a newer connection event superseded it falls back to `close`, stored and sent as `CONNECTION_UPDATE`.
- `/instance/connect` on a number waiting to reconnect connects it now instead of returning the QR code.
- `remove.instance`, `logout.instance` and `logoutInstance` cancel any scheduled reconnect or retry for good (`stopReconnecting`). A retry after a failed connect first checks that the `Instance` row still exists, and stops if it is gone; if the check itself fails, it retries anyway.
- A `restartConnection` that fails while a retry is scheduled keeps reading `connecting`.
- Every `connectToWhatsapp` clears `isDeleting` and `endSession` first, so a manual connect after a logout gets the normal retry.
- The existence check treats a missing `Instance` row as removed. Conecto always keeps its instances in Postgres (it boots them from that table). With `DATABASE_SAVE_DATA_INSTANCE=false`, a retry after a failed connect would stop for good; change `instanceRemoved` before using the fork that way.
- Tests: `test/unit/baileys-reconnect-nyxus.test.ts`, `test/unit/instance-connect-waiting.test.ts`.

## Stored credentials

- If reading `creds` fails (Prisma `Session` row, Redis `hGetStrict`, or the file provider with a status other than 404), the auth-state loader throws `AuthStateReadError`, writes nothing, and the connection attempt is retried with the backoff above. Only a missing session (no row, no Redis field, provider 404) starts with fresh creds.
- A `Session` row that cannot be parsed (`AuthStateReadError.corrupt`, a `SyntaxError` cause) also throws. After 5 consecutive such connects (`CORRUPT_CREDS_LIMIT`), the number stops retrying: `connectionStatus: close` is stored and `CONNECTION_UPDATE` is sent with `state: close` and `reconnectStopped: credentialsUnreadable`. The row is left as it is. `/instance/logout` on that closed number logs it out anyway (instead of answering "already disconnected") and deletes the row, so the next connect shows a QR code; deleting the instance also works.
- Creds are written with one `upsert`, one at a time per session in the order they were made (a promise chain per `sessionId`), so an older snapshot never lands after a newer one. A failed write is logged as an error (`session.save`) and the next write goes on. Redis keeps the order on its single connection; the file provider is not serialized (Conecto does not use it).
- Boot registers an instance before connecting it and logs a failed first connect, so the instance stays reachable and retries.
- Tests: `test/unit/auth-state-read-failure.test.ts`, `test/unit/boot-register-instance.test.ts`.

## Database schema

With `DATABASE_PROVIDER=postgresql` and a `schema` other than `public` in `DATABASE_CONNECTION_URI`, every pooled connection starts with `-c search_path=<schema>` (only that schema, no fallback to `public`), so raw SQL and model queries read the same tables. It is skipped when the URI already has an `options` parameter, and for `psql_bouncer`, because PgBouncer may refuse the `options` startup parameter; raw SQL there still runs against `public`. Tests: `test/unit/postgres-schema.test.ts`, `test/integration/raw-sql-schema.integration.test.ts`.

## Image and version

The upstream workflows are removed on this branch. `nyxus-image.yml` builds `ghcr.io/nyxus-cloud/evolution-api` when a tag like `2.4.0-nyxus.1` is pushed. The `version` in `package.json` (shown by `GET /`) carries the same `-nyxus.<n>` suffix.

## Updating

1. `git fetch upstream --tags`
2. Create `nyxus/<version>` from the new upstream tag and carry over the commits above that the release still lacks.
3. Push the branch and a tag `<version>-nyxus.<n>`.
