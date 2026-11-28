# Retro IRC-Style Chat

Ready for Render.com

## Features
- Retro terminal look
- Registration / login
- Multiple channels
- Message history
- Private messages
- Block / unblock (hides online status)
- IP logging

## Deploy on Render (easiest)

1. Go to [render.com](https://render.com) and sign up (free).
2. Click **New** → **Blueprint**.
3. Connect your GitHub (or upload the files as a repo).
4. Render will detect `render.yaml` and deploy automatically.

**Or manual:**
1. New → Web Service
2. Connect the repo
3. Build command: `npm install`
4. Start command: `node server.js`
5. Choose Free plan

## Important notes
- On the free plan the disk is temporary — the `db.json` file (users, messages) resets when the service restarts or redeploys. Fine for testing.
- For permanent data later we can switch to a free PostgreSQL database on Render.

## Local run
```bash
npm install
node server.js
```
Open http://localhost:3000
