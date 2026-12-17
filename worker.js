// The Trial on Cloudflare Workers. Each room lives in its own Durable Object.
// The game rules match server.js, which still runs the game locally with Node.js.
import { DurableObject } from 'cloudflare:workers';
import page from './index.html';

const roomLifetime = 6 * 60 * 60 * 1000;
const pollHold = 20_000;
const codePattern = /^[0-9A-F]{10}$/;

function fail(status, message) {
  throw Object.assign(new Error(message), { status });
}

function randomHex(bytes) {
  const values = crypto.getRandomValues(new Uint8Array(bytes));
  return Array.from(values, value => value.toString(16).padStart(2, '0')).join('');
}

function randomInt(max) {
  const limit = Math.floor(0x100000000 / max) * max;
  const value = new Uint32Array(1);
  do crypto.getRandomValues(value); while (value[0] >= limit);
  return value[0] % max;
}

function checkName(input) {
  const name = typeof input.name === 'string' ? input.name.trim() : '';
  if (!name || name.length > 24) fail(400, 'Enter a name from 1 to 24 characters.');
  return name;
}

function addPlayer(room, name) {
  const player = { id: randomHex(8), name };
  room.players.push(player);
  const token = randomHex(24);
  room.tokens.set(token, player.id);
  return token;
}

function startRound(room) {
  room.featured = room.players[room.round].id;
  room.submissions = new Map();
  room.notes = [];
  room.noteIndex = 0;
  room.phase = 'writing';
}

function shuffleNotes(submissions) {
  const notes = [...submissions.values()].filter(Boolean);
  for (let index = notes.length - 1; index > 0; index--) {
    const other = randomInt(index + 1);
    [notes[index], notes[other]] = [notes[other], notes[index]];
  }
  return notes;
}

function viewRoom(room, player) {
  const reading = room.phase === 'reading';
  return {
    code: room.code,
    phase: room.phase,
    match: room.match,
    round: room.round + 1,
    players: room.players,
    me: player.id,
    host: room.players[0].id,
    featured: room.featured,
    submitted: room.submissions.has(player.id),
    note: reading ? room.notes[room.noteIndex] : null,
    noteNumber: reading ? room.noteIndex + 1 : null,
    noteCount: reading ? room.notes.length : null,
    version: room.version,
  };
}

function applyMove(room, player, input) {
  switch (input.action) {
    case 'start':
      if (room.players[0].id !== player.id || !['lobby', 'finished'].includes(room.phase)) {
        fail(409, 'The host can start a match from the lobby or after the game ends.');
      }
      if (room.players.length < 3) fail(409, 'Invite at least three players in total.');
      room.match++;
      room.round = 0;
      startRound(room);
      break;
    case 'note':
    case 'pass': {
      if (room.phase !== 'writing' || room.featured === player.id || room.submissions.has(player.id)) {
        fail(409, 'You cannot submit feedback right now.');
      }
      const note = typeof input.note === 'string' ? input.note.trim() : '';
      if (input.action === 'note' && (!note || note.length > 500)) {
        fail(400, 'Enter feedback from 1 to 500 characters.');
      }
      room.submissions.set(player.id, input.action === 'note' ? note : null);
      if (room.submissions.size === room.players.length - 1) {
        room.notes = shuffleNotes(room.submissions);
        room.submissions.clear();
        room.phase = room.notes.length ? 'ready' : 'round-end';
      }
      break;
    }
    case 'reveal':
      if (room.featured !== player.id || room.phase !== 'ready') fail(409, 'The featured player opens the notes.');
      room.phase = 'reading';
      break;
    case 'next-note':
      if (room.featured !== player.id || room.phase !== 'reading' || input.noteNumber !== room.noteIndex + 1) {
        fail(409, 'The featured player advances the current note.');
      }
      room.noteIndex++;
      if (room.noteIndex === room.notes.length) room.phase = 'round-end';
      break;
    case 'next-round':
      if (room.featured !== player.id || room.phase !== 'round-end') fail(409, 'The featured player ends the round.');
      if (room.round + 1 === room.players.length) {
        room.notes = [];
        room.phase = 'finished';
      } else {
        room.round++;
        startRound(room);
      }
      break;
    default:
      fail(400, 'Unknown action.');
  }
}

export class Room extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.room = null;
    this.waiters = new Set();
    ctx.blockConcurrencyWhile(async () => {
      this.room = (await ctx.storage.get('room')) || null;
    });
  }

  // The only method the Worker calls. Returns { status, body } so errors keep their HTTP status.
  async handle({ action, input, token, since, code }) {
    try {
      if (action === 'create' && this.room) return { status: 409, body: { taken: true } };
      return { status: 200, body: await this.#run(action, input, token, since, code) };
    } catch (error) {
      if (!error.status) console.error(error);
      return { status: error.status || 500, body: { error: error.status ? error.message : 'Server error.' } };
    }
  }

  async #run(action, input, token, since, code) {
    if (action === 'create' || action === 'join') {
      const name = checkName(input);
      if (action === 'create') {
        this.room = {
          code, players: [], tokens: new Map(), submissions: new Map(),
          phase: 'lobby', match: 0, round: 0, version: 0, updatedAt: Date.now(),
        };
      } else {
        const room = this.room;
        if (!room) fail(404, 'Room not found. Check the invite code.');
        if (room.phase !== 'lobby') fail(409, 'This match has already started.');
        if (room.players.length >= 8) fail(409, 'This room already has eight players.');
      }
      if (this.room.players.some(player => player.name.toLowerCase() === name.toLowerCase())) {
        fail(409, 'That name is already in use in this room.');
      }
      const newToken = addPlayer(this.room, name);
      await this.#save();
      return { token: newToken, state: viewRoom(this.room, this.#player(newToken)) };
    }

    if (!this.room) fail(404, 'This room has expired or the server restarted.');
    let player = this.#player(token);
    if (!player) fail(401, 'Your seat could not be restored.');
    if (input) {
      const room = this.room;
      if (input.match !== room.match || input.round !== room.round + 1) fail(409, 'This round has already changed.');
      applyMove(room, player, input);
      await this.#save();
    } else if (since === this.room.version) {
      // Long poll: hold the request until the room changes, so idle tabs send few requests.
      await new Promise(resolve => {
        const done = () => { clearTimeout(timer); this.waiters.delete(done); resolve(); };
        const timer = setTimeout(done, pollHold);
        this.waiters.add(done);
      });
      if (!this.room) fail(404, 'This room has expired or the server restarted.');
      player = this.#player(token);
      if (!player) fail(401, 'Your seat could not be restored.');
    }
    return { state: viewRoom(this.room, player) };
  }

  #player(token) {
    const id = typeof token === 'string' ? this.room.tokens.get(token) : undefined;
    return id ? this.room.players.find(player => player.id === id) : undefined;
  }

  async #save() {
    const room = this.room;
    room.version++;
    room.updatedAt = Date.now();
    await this.ctx.storage.put('room', room);
    await this.ctx.storage.setAlarm(room.updatedAt + roomLifetime);
    this.#wake();
  }

  #wake() {
    for (const done of [...this.waiters]) done();
  }

  // Rooms clear after six hours without a game action, as in server.js.
  async alarm() {
    if (this.room && Date.now() - this.room.updatedAt < roomLifetime) {
      await this.ctx.storage.setAlarm(this.room.updatedAt + roomLifetime);
      return;
    }
    this.room = null;
    await this.ctx.storage.deleteAll();
    this.#wake();
  }
}

async function readBody(request) {
  const buffer = await request.arrayBuffer();
  if (buffer.byteLength > 4096) fail(413, 'Request too large.');
  let body;
  try { body = JSON.parse(new TextDecoder().decode(buffer)); }
  catch { fail(400, 'Invalid request.'); }
  if (!body || typeof body !== 'object' || Array.isArray(body)) fail(400, 'Invalid request.');
  return body;
}

function send(status, value) {
  return new Response(JSON.stringify(value), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
  });
}

function roomFor(env, code) {
  return env.ROOMS.get(env.ROOMS.idFromName(code));
}

export default {
  async fetch(request, env) {
    try {
      const url = new URL(request.url);
      if (request.method === 'GET' && url.pathname === '/') {
        return new Response(page, { headers: { 'Content-Type': 'text/html; charset=utf-8' } });
      }
      if (url.pathname !== '/api/room' || !['GET', 'POST'].includes(request.method)) fail(404, 'Page not found.');
      const input = request.method === 'POST' ? await readBody(request) : null;

      if (input?.action === 'create') {
        checkName(input);
        for (let attempt = 0; attempt < 5; attempt++) {
          const code = randomHex(5).toUpperCase();
          const result = await roomFor(env, code).handle({ action: 'create', input, code });
          if (!result.body.taken) return send(result.status, result.body);
        }
        fail(503, 'The server is busy. Try again.');
      }

      if (input?.action === 'join') {
        checkName(input);
        const code = typeof input.code === 'string' ? input.code.trim().toUpperCase() : '';
        if (!codePattern.test(code)) fail(404, 'Room not found. Check the invite code.');
        const result = await roomFor(env, code).handle({ action: 'join', input });
        return send(result.status, result.body);
      }

      const code = url.searchParams.get('code') || '';
      if (!codePattern.test(code)) fail(404, 'This room has expired or the server restarted.');
      const token = request.headers.get('Authorization')?.slice(7) || '';
      const sinceParam = url.searchParams.get('since');
      const since = !input && /^\d{1,9}$/.test(sinceParam || '') ? Number(sinceParam) : null;
      const result = await roomFor(env, code).handle({ action: 'play', input, token, since });
      return send(result.status, result.body);
    } catch (error) {
      if (!error.status) console.error(error);
      return send(error.status || 500, { error: error.status ? error.message : 'Server error.' });
    }
  },
};
