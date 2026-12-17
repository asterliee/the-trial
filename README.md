# The Trial

A browser game for 3–8 friends. Everyone joins on their own device. Use your usual group voice call to read the notes aloud and respond.

1. Create a room, send the invite link, and start when everyone has joined.
2. Each round features one player. Everyone else writes how they feel about that player or passes.
3. The featured player reveals the shuffled notes one at a time, reads each aloud, and responds before moving on. The game displays each revealed note to the room without author names.
4. Everyone gets one turn. The host can start another game at the end.

## Play online

Live at <https://the-trial.asterliee5526.workers.dev>. Create a room there and share the invite link.

It runs on Cloudflare Workers: `worker.js` serves `index.html` and gives each room its own Durable Object, which keeps the room's state in sync for every player. The rules are the same as in `server.js`. A room clears after six hours without a game action. Reloading a game tab restores its seat while the room is available.

Idle tabs wait up to 20 seconds for the room to change before asking again, so a game uses few requests. This keeps play within the Workers Free plan.

## Deploy changes

Install Node.js 22 or later, then run `npx wrangler deploy` from this directory. `wrangler.jsonc` holds the Worker name, the Durable Object binding and its migration.

## Run locally

Run `npx wrangler dev` and open <http://localhost:8787>. Without Wrangler, `node server.js` runs the same game on <http://localhost:3000>, with all rooms in memory. Open three separate tabs, use a different name in each tab, and join the same room.
