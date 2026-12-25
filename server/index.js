const express = require('express');
const http = require('node:http');
const path = require('node:path');
const os = require('node:os');
const { randomBytes } = require('node:crypto');
const { Server } = require('socket.io');
const QRCode = require('qrcode');
const { Game } = require('./game');

const app = express();
const server = http.createServer(app);
const io = new Server(server);
const game = new Game();
const port = Number(process.env.PORT) || 3000;
const hostToken = process.env.HOST_TOKEN || randomBytes(24).toString('hex');
let nextAutoAt = null;
let presenceFingerprint = '';

const addresses = [...new Set(Object.values(os.networkInterfaces()).flat()
  .filter((item) => item && item.family === 'IPv4' && !item.internal)
  .map((item) => item.address))];
const defaultAddress = addresses.find((address) => /^(192\.168\.|10\.|172\.(1[6-9]|2\d|3[01])\.)/.test(address)) || addresses[0] || 'localhost';

app.use(express.static(path.join(__dirname, '..', 'public')));
app.get('/play', (_req, res) => res.sendFile(path.join(__dirname, '..', 'public', 'index.html')));
app.get('/api/access', async (req, res) => {
  const address = addresses.includes(String(req.query.address)) ? String(req.query.address) : defaultAddress;
  const playerUrl = `http://${address}:${port}/play`;
  try {
    const qr = await QRCode.toDataURL(playerUrl, { errorCorrectionLevel: 'M', margin: 1, width: 280, color: { dark: '#102421ff', light: '#ffffffff' } });
    res.json({ addresses: addresses.length ? addresses : ['localhost'], address, playerUrl, qr });
  } catch {
    res.status(500).json({ error: 'No se pudo generar el código QR.' });
  }
});

function emitStates() {
  const hostState = game.hostState();
  presenceFingerprint = JSON.stringify(hostState.players.map((player) => [player.id, player.online]));
  io.to('hosts').emit('state', hostState);
  for (const token of game.players.keys()) emitPlayerState(token);
}

function emitPlayerState(token) {
  const player = game.players.get(token);
  const playerState = game.playerState(token);
  for (const id of player.sockets) io.to(id).emit('state', playerState);
}

function reply(ack, payload) {
  if (typeof ack === 'function') ack(payload);
}

function run(socket, ack, fn, broadcast = true) {
  try {
    const result = fn();
    if (broadcast) emitStates();
    reply(ack, { ok: true, result });
  } catch (error) {
    reply(ack, { ok: false, error: error.message || 'Operación no válida.' });
  }
}

function requireHost(socket) {
  if (!socket.data.host) throw new Error('Acceso de anfitrión requerido.');
}

function requirePlayer(socket) {
  if (!socket.data.playerToken) throw new Error('Únete como jugador primero.');
  return socket.data.playerToken;
}

function resetAuto() {
  const canDraw = game.status === 'running' && !game.spin && game.called.length < 75;
  nextAutoAt = canDraw && game.config.interval
    ? Math.max(Date.now() + game.config.interval * 1000, game.deadlineAt ?? 0) : null;
}

io.on('connection', (socket) => {
  socket.on('host:join', (payload, ack) => run(socket, ack, () => {
    if (payload?.token !== hostToken) throw new Error('Clave de anfitrión incorrecta.');
    socket.data.host = true;
    socket.join('hosts');
    return true;
  }));

  socket.on('player:join', (payload, ack) => run(socket, ack, () => {
    const player = game.addPlayer(payload?.name, payload?.count, payload?.token);
    if (socket.data.playerToken && socket.data.playerToken !== player.token) {
      const previous = game.players.get(socket.data.playerToken);
      previous?.sockets.delete(socket.id);
      previous?.seenAt.delete(socket.id);
    }
    socket.data.playerToken = player.token;
    player.sockets.add(socket.id);
    player.seenAt.set(socket.id, Date.now());
    return { token: player.token };
  }));

  socket.on('player:heartbeat', () => {
    const player = game.players.get(socket.data.playerToken);
    if (!player?.sockets.has(socket.id)) return;
    const wasOnline = game.isOnline(player);
    player.seenAt.set(socket.id, Date.now());
    if (!wasOnline) emitStates();
  });
  socket.on('player:inactive', () => {
    const player = game.players.get(socket.data.playerToken);
    if (!player?.sockets.has(socket.id)) return;
    player.seenAt.delete(socket.id);
    emitStates();
  });

  socket.on('player:mark', (payload, ack) => run(socket, ack, () => {
    const token = requirePlayer(socket);
    game.mark(token, payload?.cardId, payload?.index);
    emitPlayerState(token);
  }, false));
  socket.on('player:claim', (payload, ack) => run(socket, ack, () => {
    const observedDraw = payload?.drawIndex === undefined ? undefined : payload;
    game.claim(requirePlayer(socket), payload?.cardId, observedDraw);
    nextAutoAt = null;
  }));

  socket.on('host:config', (payload, ack) => run(socket, ack, () => {
    requireHost(socket);
    game.setConfig(payload);
    resetAuto();
  }));
  socket.on('host:action', (payload, ack) => run(socket, ack, () => {
    requireHost(socket);
    switch (payload?.type) {
      case 'start': game.start(); break;
      case 'draw': game.beginDraw(); break;
      case 'pause': game.pause(); break;
      case 'resume': game.resume(); break;
      case 'finish': game.finish(); break;
      case 'restart': game.restart(); break;
      case 'settle': game.settle(); break;
      case 'split': game.resolveTie('split'); break;
      case 'tiebreak': game.resolveTie('tiebreak'); break;
      case 'confirmTiebreak': game.confirmTiebreak(); break;
      default: throw new Error('Acción no válida.');
    }
    resetAuto();
  }));
  socket.on('host:decide', (payload, ack) => run(socket, ack, () => {
    requireHost(socket);
    game.decide(payload?.claimId, payload?.decision);
  }));
  socket.on('host:kick', (payload, ack) => run(socket, ack, () => {
    requireHost(socket);
    const player = game.kickPlayer(payload?.playerId);
    for (const id of player.sockets) {
      const client = io.sockets.sockets.get(id);
      if (client) {
        client.data.playerToken = null;
        client.emit('player:kicked', { message: 'El anfitrión te expulsó de la sala.' });
      }
    }
    return { name: player.name };
  }));

  socket.on('disconnect', () => {
    const player = game.players.get(socket.data.playerToken);
    if (player) {
      player.sockets.delete(socket.id);
      player.seenAt.delete(socket.id);
      emitStates();
    }
  });
});

setInterval(() => {
  try {
    const now = Date.now();
    if (game.revealDraw(now) !== null) {
      resetAuto();
      emitStates();
    } else if (nextAutoAt && now >= nextAutoAt) {
      game.beginDraw(now);
      resetAuto();
      emitStates();
    }
  } catch (error) {
    nextAutoAt = null;
    console.error('No se pudo completar la extracción:', error.message);
  }
}, 50);

setInterval(() => {
  const current = JSON.stringify(game.publicState().players.map((player) => [player.id, player.online]));
  if (current !== presenceFingerprint) emitStates();
}, 3000);

server.listen(port, '0.0.0.0', () => {
  console.log(`\nBINGO LAN · Ronda lista`);
  console.log(`Anfitrión: http://localhost:${port}/?host=${hostToken}`);
  console.log(`Jugadores: http://${defaultAddress}:${port}/play`);
  if (addresses.length > 1) console.log(`Otras IP: ${addresses.join(', ')}`);
  console.log('Abre la URL de anfitrión en esta computadora. Comparte solo el QR con los jugadores.\n');
});
