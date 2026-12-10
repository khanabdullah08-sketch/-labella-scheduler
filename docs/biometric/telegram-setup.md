# Telegram alerts: one-time setup (free, about 5 minutes)

Telegram bots are free; there is no recurring cost. You keep the bot token; nobody else needs to see it.

## 1. Create the bot (on your phone)
1. In Telegram search for **@BotFather** (blue tick) and open it. Send `/newbot`.
2. Name: `Cognitive Alerts`. Username: anything ending in `bot`, e.g. `cognitive_alerts_xyz_bot`.
3. BotFather replies with a **token** like `123456789:AA…`. Treat it like a password: do not paste it into chats,
   email, documents or the repository.
4. Optional hardening in BotFather: `/setjoingroups` → Disable (the bot cannot be added to groups).

## 2. Put the secrets in Netlify (you, in the browser)
Netlify → project **cognitiveadms** → Project configuration → Environment variables → Add a variable:
- `TELEGRAM_BOT_TOKEN` = the BotFather token. Tick **"Contains secret values"**, scope **Functions** only.
- `RECEIVER_ADMIN_TOKEN` → Options → Edit → replace the value with the contents of the private file on your Mac
  (`pbcopy < ~/.cognitive/receiver-admin-token` copies it without showing it), tick "Contains secret values".
  This lets the setup and the remote tests run from this Mac without the token ever being displayed.
Then a redeploy is needed (environment changes apply only after a deploy): the assistant triggers it.

## 3. Link your chat (no redeploy)
1. The assistant requests a one-time code (`POST /admin/telegram/link-code`) and gives you the bot name and a code
   like `link-482913`.
2. Open your bot in Telegram, press **Start**, send exactly that code.
3. The assistant calls `POST /admin/telegram/link`: your chat is stored privately and a **TEST** message arrives.
   Changing the chat later: repeat step 3 (no redeploy).

## What you will receive
OFFLINE / RECOVERED, PUBLIC IP CHANGED, REQUESTS REJECTED, DATABASE FORWARDING FAILED, ATTENDANCE PENDING,
NETWORK CHANGED, MONITORING STOPPED / RESTORED, BRANCH CONFIRMED NETWORK, and a DAILY RELIABILITY summary after
midnight. Messages never contain staff names or IDs, secrets, IP or MAC addresses.

## If the token leaks
BotFather → `/revoke` → pick the bot → new token → replace `TELEGRAM_BOT_TOKEN` in Netlify → redeploy.
