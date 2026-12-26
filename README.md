# QuizArena — Live Two-Team Quiz Competition

A real-time two-team quiz web app with a sleek landing page, passcode join dashboard, admin-paced **7-second, 4-option MCQ** rounds, live Server-Sent Events (SSE) sync, a hidden admin portal, and **Supabase Postgres** persistence.

Zero npm dependencies (runs on Node.js 18+).

## Local Setup

1. Copy `.env.example` to `.env` and fill in your values:
   - `ADMIN_ROUTE` — secret URL path for the host console (e.g. `my-secret-console`)
   - `ADMIN_EMAIL` & `ADMIN_PASSWORD` — host login credentials
   - `SUPABASE_URL` & `SUPABASE_SERVICE_ROLE_KEY` — from Supabase **Project Settings → API Keys**
2. Apply `supabase/schema.sql` in the Supabase SQL Editor (creates `quiz_rooms`, `quiz_questions`, `quiz_teams`, `quiz_answers` with RLS enabled).
3. Start the server:
   ```bash
   node server.js
   ```
   - Public site (players only): `http://localhost:3000`
   - Hidden host console: `http://localhost:3000/<ADMIN_ROUTE>`

If Supabase env vars are omitted, the server automatically falls back to local `data/state.json`.

## Deploy to Render (Free Tier + Supabase)

1. Push your code to GitHub (this repo includes `render.yaml`).
2. Go to [render.com](https://render.com) → **New +** → **Web Service** (or **Blueprint** to auto-read `render.yaml`).
3. Connect `SAADI773/quiz-Management-system` and select branch `test_project` (or `main` once merged).
4. Set:
   - **Build Command:** `npm install --omit=dev` (or leave blank — zero dependencies)
   - **Start Command:** `node server.js`
   - **Health Check Path:** `/api/health`
5. Add these **Environment Variables** in Render:
   - `ADMIN_ROUTE`
   - `ADMIN_EMAIL`
   - `ADMIN_PASSWORD`
   - `SUPABASE_URL`
   - `SUPABASE_SERVICE_ROLE_KEY`
   - `SUPABASE_USE_AUTH` = `false`
6. Click **Deploy Web Service**.

## Deploy to Railway (Alternative)

1. Go to [railway.com](https://railway.com) → **New Project** → **Deploy from GitHub Repo**.
2. Select `SAADI773/quiz-Management-system` (branch `test_project`). Railway automatically detects `railway.json` and runs `node server.js` with `/api/health`.
3. Add the same environment variables listed above under **Variables**.

## Security Notes

- Never commit `.env` or `data/state.json` (both are in `.gitignore`).
- Keep `SUPABASE_SERVICE_ROLE_KEY` strictly on the server (Render/Railway env vars); it is never sent to browsers.
- All 4 Supabase tables have RLS enabled with `anon` and `authenticated` access revoked.
