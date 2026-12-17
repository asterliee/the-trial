# The Trial

A browser game for 3–8 friends. Everyone joins on their own device. Use your usual group voice call to read the notes aloud and respond.

1. Create a room, send the invite link, and start when everyone has joined.
2. Each round features one player. Everyone else writes how they feel about that player or passes.
3. The featured player reveals the shuffled notes one at a time, reads each aloud, and responds before moving on. The game displays each revealed note to the room without author names.
4. Everyone gets one turn. The host can start another game at the end.

## Run locally

Install Node.js 22 or later, then run `node server.js` from this directory. Open <http://localhost:3000> in three separate tabs, use a different name in each tab, and join the same room.

## Put it online

1. Extract the ZIP and upload its files to the root of a GitHub repository.
2. On [Render](https://render.com/), create a **Web Service** and connect that repository.
3. Select **Node**. Set the build command to `node --check server.js` and the start command to `node server.js`. Deploy one instance.
4. Open the service URL, create a room, and share the invite link with your friends.

[Render Web Service guide](https://render.com/docs/web-services)

The multiplayer server needs a running Node.js process. GitHub Pages serves static files only. Room data lives in memory and clears when the server restarts or after six hours without a game action. Reloading a game tab restores its seat while the room is available.
