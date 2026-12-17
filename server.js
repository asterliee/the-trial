'use strict';

const http = require('node:http');
const { randomBytes, randomInt } = require('node:crypto');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');

const page = readFileSync(join(__dirname, 'index.html'));
const rooms = new Map();
const roomLifetime = 6 * 60 * 60 * 1000;
setInterval(() => {
  const cutoff = Date.now() - roomLifetime;
  for (const [code, room] of rooms) {
    if (room.updatedAt < cutoff) rooms.delete(code);
  }
}, 60_000).unref();

function fail(status, message) {
  throw Object.assign(new Error(message), { status });
}

function addPlayer(room, name) {
  const player = { id: randomBytes(8).toString('hex'), name };
  room.players.push(player);
  const token = randomBytes(24).toString('hex');
  room.tokens.set(token, player);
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

function createOrJoin(action, input) {
  const name = typeof input.name === 'string' ? input.name.trim() : '';
  if (!name || name.length > 24) fail(400, 'Enter a name from 1 to 24 characters.');
  let room;
  if (action === 'create') {
    if (rooms.size >= 500) fail(503, 'The server is full. Try again later.');
    let code;
    do { code = randomBytes(5).toString('hex').toUpperCase(); } while (rooms.has(code));
    room = {
      code, players: [], tokens: new Map(), submissions: new Map(),
      phase: 'lobby', match: 0, round: 0, version: 0, updatedAt: Date.now(),
    };
    rooms.set(code, room);
  } else {
    const code = typeof input.code === 'string' ? input.code.trim().toUpperCase() : '';
    room = rooms.get(code);
    if (!room) fail(404, 'Room not found. Check the invite code.');
    if (room.phase !== 'lobby') fail(409, 'This match has already started.');
    if (room.players.length >= 8) fail(409, 'This room already has eight players.');
  }
  if (room.players.some(player => player.name.toLowerCase() === name.toLowerCase())) {
    fail(409, 'That name is already in use in this room.');
  }
  const token = addPlayer(room, name);
  room.version++;
  room.updatedAt = Date.now();
  return { token, state: viewRoom(room, room.tokens.get(token)) };
}

function applyMove(room, player, input) {
  switch (input.action) {
    case 'start':
      if (room.players[0] !== player || !['lobby', 'finished'].includes(room.phase)) {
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
  room.version++;
  room.updatedAt = Date.now();
}

async function readBody(request) {
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > 4096) fail(413, 'Request too large.');
    chunks.push(chunk);
  }
  let body;
  try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')); }
  catch { fail(400, 'Invalid request.'); }
  if (!body || typeof body !== 'object' || Array.isArray(body)) fail(400, 'Invalid request.');
  return body;
}

function send(response, status, value) {
  response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  response.end(JSON.stringify(value));
}

http.createServer(async (request, response) => {
  try {
    const url = new URL(request.url, 'http://localhost');
    if (request.method === 'GET' && url.pathname === '/') {
      response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      response.end(page);
      return;
    }
    if (url.pathname !== '/api/room' || !['GET', 'POST'].includes(request.method)) fail(404, 'Page not found.');
    const input = request.method === 'POST' ? await readBody(request) : null;
    if (input && ['create', 'join'].includes(input.action)) {
      send(response, 200, createOrJoin(input.action, input));
      return;
    }
    const room = rooms.get(url.searchParams.get('code'));
    if (!room) fail(404, 'This room has expired or the server restarted.');
    const player = room.tokens.get(request.headers.authorization?.slice(7));
    if (!player) fail(401, 'Your seat could not be restored.');
    if (input) {
      if (input.match !== room.match || input.round !== room.round + 1) fail(409, 'This round has already changed.');
      applyMove(room, player, input);
    }
    send(response, 200, { state: viewRoom(room, player) });
  } catch (error) {
    if (!error.status) console.error(error);
    if (!response.headersSent) send(response, error.status || 500, { error: error.status ? error.message : 'Server error.' });
  }
}).listen(Number(process.env.PORT || 3000), '0.0.0.0', function () {
  console.log('The Trial is listening on port ' + this.address().port);
});
