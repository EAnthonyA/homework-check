# Namų darbai (Homework Check)

A small family app that keeps track of homework:

- **Scrapes** an external school homework page (login + endpoints configured via env vars).
- **Parses** homework, upcoming assessments, and messages.
- **Shows** unfinished homework, including overdue work, to parents and kids.
- **Lets the kid submit 1–7 photos** together for one Gemini verdict (done? correct?). Only an AI verdict that it is both done and correct, or a parent's action, marks the homework complete.
- **Keeps completion history** with the latest photos per kid, AI verdicts, and completion source. Parents can reopen work while preserving its evidence.

## Tech stack

- Next.js 16 (App Router) + TypeScript + Tailwind CSS v4
- SQLite via Node's built-in `node:sqlite` (plain SQL, no ORM — see `src/lib/schema.ts`)
- Google OAuth (hand-rolled)
- Scheduled scraping via `node-cron` (Europe/Vilnius, default 15:00)
- Deployed as a single Docker container

## How it works

1. On schedule (or manually), the app logs in to the configured homework source,
   fetches the homework page and upserts parsed items into SQLite.
2. Kids select or photograph 1–7 pages (up to 10 MB each), preview them, and submit
   all pages for one evaluation. The latest submission replaces the previous one
   for that kid and homework. Files live on local disk behind authenticated URLs.
3. With `GEMINI_API_KEY` set, two models read all the pages and save a checklist
   of exercises. A photographed exercise is correct when both agree on the
   question, answer and verdict. The child can fill in missing exercises and
   confirm an incomplete list. They can select unfinished exercises, correct a
   question the AI misread, and submit typed answers checked by a single model.
   The homework is complete when every exercise in its confirmed list is correct.
4. Kids can review their own checklists in their current work and completion
   history. Parents can also see photos and how each exercise was checked.
   Reopening work clears its completion and keeps its evidence. Overdue work
   reappears in both active views.
   Existing history whose completion source was not recorded uses a neutral label.

## Setup (local)

Validation: `pnpm test` runs isolated regression tests; `pnpm lint` and `pnpm build`
check the app. After building, `pnpm test:integration` exercises authenticated HTTP
routes against a temporary database and upload directory, with AI disabled.

For a local mobile grading journey, build first and run `pnpm test:quality`.
Install Playwright locally or set `HOMEWORK_PLAYWRIGHT_MODULE` to its absolute
module path. Set `HOMEWORK_CHROME_PATH` if Playwright has no browser installed.
The test replays grader responses for a synthetic worksheet, verifies that typed
checks send only questions and answers, and prints the mobile screenshot paths.
For a signed-in parent, `GET /api/homework/quality` returns a read-only
30-day report of checks, recovery after an unsuccessful first check, parent
completion, reopenings, and repeated evidence requests. Events begin when this
version is deployed. They contain outcome codes and identifiers, not answers.

Successful Korepetitorius exchanges are saved in the SQLite `tutor_exchanges`
table for later analysis. Each row includes the child user ID, subject, question,
answer, timestamp, and the recent context sent to the model. Group by `user_id`,
`subject`, and `conversation_id`, ordering by `id`, to reconstruct conversations.
Refreshing the page starts new conversations; earlier browser-only chats cannot be
recovered. These records are retained until the user is deleted or the database
is manually cleared, and should be treated as private child data.

Fonts are bundled in `src/app/fonts` and loaded with `next/font/local`, so builds
do not fetch Google Fonts stylesheets or font files. Font sources and licenses
are recorded alongside the assets.

Requirements: Node 24, pnpm.

```bash
pnpm install
cp .env.example .env   # then fill in the values (see below)
pnpm dev               # http://localhost:3000
```

## Environment variables

| Variable | Description |
| --- | --- |
| `DB_PATH` | Path to the SQLite file (`./data/app.db` locally, `/data/app.db` in Docker). |
| `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` | Google OAuth web client credentials. |
| `SESSION_SECRET` | 32+ char random string for session JWT signing (`openssl rand -hex 32`). |
| `PARENT_EMAILS` | Comma-separated parent emails. First signed-in user defaults to parent. |
| `ALLOWED_EMAILS` | Comma-separated emails allowed to sign in. Empty = anyone can sign in. `PARENT_EMAILS` are always allowed. |
| `SCRAPE_CRON` | Cron expression (Europe/Vilnius). Default `0 14-17 * * *` (14:00, 15:00, 16:00 and 17:00 daily). |
| `UPLOAD_DIR` | Directory for uploaded images (`./data/uploads` locally). |
| `UPLOAD_RETENTION_DAYS` | How long uploaded images are kept; defaults to `3`. Homework records and AI feedback remain. |
| `APP_URL` | Optional public origin override (defaults to the request origin). |
| `SCRAPER_DEBUG` | `1` to dump authenticated homework and assessments HTML to `./data/debug`. |
| `GEMINI_API_KEY` | Google AI Studio API key. When set, all photos in a submission are sent together to Gemini to judge whether the task is done and correct. Empty = save photos without AI evaluation. |
| `GEMINI_VERIFIER_MODEL` | Independent second model for photo grading (default `gemini-3.1-pro-preview`). Must differ from the vision model. |
| `GEMINI_IMAGE_RESOLUTION` | Image detail: `high` (default) or `medium`. |
| `GEMINI_VISION_MODEL` | Vision model used for photo evaluation (default `gemini-3.8-flash`). Explicit older overrides must be updated. |
| `GEMINI_VISION_THINKING_LEVEL` | Thinking level for the first check and focused recheck: `LOW`, `MEDIUM`, or `HIGH`. Defaults to `LOW` for Gemini 3.8 Flash. |
| `GEMINI_VERIFIER_THINKING_LEVEL` | Thinking level for independent verification: `LOW`, `MEDIUM`, or `HIGH`. Defaults to `MEDIUM` for Gemini 3.1 Pro Preview. |
| `GEMINI_TEXT_GRADING_MODEL` | Optional model for typed retries (default `gemini-3.1-flash-lite`). |
| `GEMINI_TUTOR_MODEL` | Optional model for text-only tutoring, hints, and tutor response review (default `gemini-3.1-flash-lite`). Help requests that include a photo use `GEMINI_VISION_MODEL`. |

Set the corresponding GitHub Actions repository secrets to override the thinking
levels on the VPS. The deployment workflow copies them into the app's `.env`.

Photo disagreements and provider failures leave the affected exercises open for
typed retries. A text model compares a corrected question with the original
reading and accepts it when its similarity score is at least 80%. If the original
question is missing, a clearer photo is needed. A typed retry sends the selected
questions and answers and works after uploaded photos expire when the original
question has been read.

### Homework source (endpoints & credentials)

All source-specific values live **only in `.env`** (git-ignored) — the repository
does not name the upstream service:

| Variable | Description |
| --- | --- |
| `HOMEWORK_SOURCE_BASE_URL` | Base URL of the source site (no trailing slash). |
| `HOMEWORK_SOURCE_LOGIN_PAGE` | Path of the login page (seeds the session cookie). |
| `HOMEWORK_SOURCE_LOGIN_ACTION` | Path of the AJAX login endpoint. |
| `HOMEWORK_SOURCE_HOMEWORK_PAGE` | Path of the homework page. |
| `HOMEWORK_SOURCE_USERNAME` | Login username/email. |
| `HOMEWORK_SOURCE_PASSWORD` | Login password. |
| `HOMEWORK_SOURCE_REMEMBER_FIELD` | Name of the "remember me" form field (default `remember_me`). |
| `HOMEWORK_SOURCE_LOGIN_SUBMIT` | Submit button value sent with the login form (default `Login`). |

The login flow expects the login endpoint to return JSON
`{ url: string | false, message?, doubleAuth? }` (AJAX login). If your source
behaves differently, adjust `src/lib/scraper/source.ts`.

> **Two-factor auth:** if the source account has SMS 2FA enabled, the scraper
> cannot log in. Disable 2FA on that account or add a 2FA step to the scraper.

## Google Cloud setup

1. Configure the **OAuth consent screen** (External, Testing mode) and add your
   family emails as test users. Testing mode needs no verification.
2. Create an **OAuth client ID** (Web application) and add redirect URIs:
   - `http://localhost:3000/api/auth/callback`
   - `https://<your-domain>/api/auth/callback`
4. Copy the client ID/secret into `.env`.

Google is used only for sign-in. The app does not access or sync Google Calendar.

## Roles

- `PARENT_EMAILS` determines who is a parent; everyone else is a kid.
- If `PARENT_EMAILS` is empty, the **first** user to sign in becomes parent.

## Debugging the scraper

```bash
SCRAPER_DEBUG=1 pnpm scrape
```

This logs in, fetches the homework and assessments pages, dumps their HTML to `./data/debug`, and
prints the parsed items. Tune the selectors in `src/lib/scraper/parse.ts` if
parsing returns nothing or the wrong fields.

## Run with Docker

```bash
docker compose up --build -d
```

The container runs `next start` (standalone). Data (SQLite DB + uploads) lives in
the `app-data` volume at `/data`. Set all env vars in `.env` (compose reads it
via `env_file`).

## Project structure

- `src/lib/db.ts` — SQLite singleton (creates schema on startup)
- `src/lib/schema.ts` — SQL schema
- `src/lib/repo.ts` — typed data-access functions
- `src/lib/scraper/` — source login + fetch (`source.ts`, `cookie-jar.ts`), parser (`parse.ts`), orchestration (`run.ts`)
- `src/lib/auth.ts` — cookie-based session (JWT)
- `src/lib/scheduler.ts` — cron schedule
- `src/app/api/` — route handlers (auth, homework, scrape, upload)
- `src/app/` + `src/components/` — UI (parent dashboard, kid view, settings)
- `src/i18n/` — Lithuanian + English strings

### Guided exercise retries

The homework API derives exercise results from the saved model readings. Each model
stores up to 100 individual checks. An omitted or ambiguous reading stays
unverified. A focused check has a separate 60-second budget and is identified by
submission, photo revision, exercise and attempt number. It can complete the
worksheet when both original readings list the same full assignment and every
required exercise has an independently confirmed correct answer.

The parent endpoint `/api/homework/quality` reports `focusedRetries.attempts`,
`focusedRetries.resolved` (confirmed correct or incorrect), and
`worksheetResubmissions.count` over the report period. Full photo submissions
after the first count separately from focused checks and task-text edits.
