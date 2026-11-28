# Retro IRC-Style Chat

Self-contained prototype for an adult-oriented site chat.

## Features
- Retro terminal look (green-on-black)
- Forced registration / login
- Multiple channels: #general #toys #reviews #offtopic
- Message history (saved to db.json)
- Private messages (`/pm nickname message`)
- Block / unblock (blocks hide online status from each other)
- IP logging on register + last IP / last seen
- Simple admin JSON endpoint: `/admin/users`

## Run
```bash
npm install
node server.js
```
Open http://localhost:3000

## Commands in chat
- Normal message → public in current room
- `/pm nickname text` → private message
- `/block nickname`
- `/unblock nickname`
- Click a user in the online list to start a PM

## Notes
- Database is a simple `db.json` file (fine for prototype; switch to PostgreSQL/SQLite for production).
- Admin endpoint is open for the prototype — protect it in real use.
- Change the session secret in `server.js`.
- For production: HTTPS, rate limiting, age gate, proper password rules, etc.

IP addresses are logged for abuse handling as requested.
