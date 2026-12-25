const test = require('node:test');
const assert = require('node:assert/strict');
const { Game, newCard, patternsFor } = require('../server/game');

test('el giro oculta la bola y el plazo para cantar comienza al revelarla', () => {
  const game = new Game();
  game.setConfig({ timeLimit: 7 });
  game.start();
  game.beginDraw(1000);
  assert.deepEqual(game.publicState().spin, { startedAt: 1000, revealAt: 3000 });
  assert.equal(game.publicState().current, null);
  assert.equal(game.deadlineAt, null);
  assert.throws(() => game.beginDraw(1100), /girando/);
  assert.equal(game.revealDraw(2999), null);
  const number = game.revealDraw(3000);
  assert.equal(game.publicState().current, number);
  assert.equal(game.deadlineAt, 10000);
  assert.equal(game.revealDraw(3001), null);
  assert.deepEqual(game.called, [number]);
});

test('pausar, reiniciar o cantar la bola anterior cancela el giro pendiente', () => {
  const game = new Game();
  const player = game.addPlayer('Luz', 1);
  game.start();
  game.beginDraw(1000);
  game.pause();
  assert.equal(game.revealDraw(5000), null);
  game.resume();
  game.draw();
  game.beginDraw(6000);
  assert.throws(() => game.claim(player.token, player.cards[0].id, { round: 1, drawIndex: 0 }), /bola cambió/);
  game.claim(player.token, player.cards[0].id, { round: 1, drawIndex: 1 });
  assert.equal(game.revealDraw(9000), null);
  assert.equal(game.called.length, 1);
  game.restart();
  game.start();
  game.beginDraw(10000);
  game.restart();
  assert.equal(game.revealDraw(13000), null);
  assert.equal(game.called.length, 0);
});

test('genera cartones distintos con rangos BINGO y centro libre', () => {
  const used = new Set();
  const cards = Array.from({ length: 200 }, () => newCard(used));
  assert.equal(used.size, cards.length);
  for (const card of cards) {
    assert.equal(card.cells[12], null);
    for (let i = 0; i < 25; i++) {
      if (i === 12) continue;
      const column = i % 5;
      assert.ok(card.cells[i] >= column * 15 + 1);
      assert.ok(card.cells[i] <= column * 15 + 15);
    }
    assert.equal(new Set(card.cells.filter(Boolean)).size, 24);
  }
});

test('la presencia deja de contar un teléfono sin actividad y el anfitrión puede expulsarlo', () => {
  const game = new Game();
  const player = game.addPlayer('Edward', 2);
  player.sockets.add('socket-1');
  player.seenAt.set('socket-1', Date.now());
  assert.equal(game.isOnline(player), true);
  player.seenAt.set('socket-1', Date.now() - 19000);
  assert.equal(game.isOnline(player), false);
  assert.equal(game.publicState().players[0].online, false);
  game.kickPlayer(player.id);
  assert.equal(game.players.size, 0);
  assert.throws(() => game.kickPlayer(player.id), /no encontrado/);
});

test('un reclamo en revisión se resuelve antes de expulsar al jugador', () => {
  const game = new Game();
  const player = game.addPlayer('Edward', 1);
  game.start();
  game.draw();
  const claim = game.claim(player.token, player.cards[0].id);
  assert.throws(() => game.kickPlayer(player.id), /Resuelve el reclamo/);
  game.decide(claim.id, 'rejected');
  game.claimWindowUntil = 0;
  game.settle();
  assert.doesNotThrow(() => game.kickPlayer(player.id));
  assert.doesNotThrow(() => game.hostState());
});

test('extrae las 75 bolas sin repetir', () => {
  const game = new Game();
  game.start();
  for (let i = 0; i < 75; i++) game.draw();
  assert.equal(game.called.length, 75);
  assert.equal(new Set(game.called).size, 75);
  assert.equal(game.status, 'running');
  assert.throws(() => game.draw());
});

test('la última bola aún permite cantar bingo', () => {
  const game = new Game();
  const player = game.addPlayer('Eva', 1);
  game.start();
  for (let i = 0; i < 75; i++) game.draw();
  assert.doesNotThrow(() => game.claim(player.token, player.cards[0].id));
  assert.equal(game.status, 'review');
});

test('figura personalizada incluye el centro libre y respeta el límite', () => {
  const game = new Game();
  const custom = Array(25).fill(false);
  custom[0] = true;
  custom[12] = true;
  game.setConfig({ figure: 'custom', custom, timeLimit: 10 });
  const a = game.addPlayer('Eva', 1);
  const b = game.addPlayer('Leo', 1);
  game.start();
  game.called = [a.cards[0].cells[0]];
  game.mark(a.token, a.cards[0].id, 0);
  const claim = game.claim(a.token, a.cards[0].id);
  assert.equal(game.evaluation(claim).valid, true);
  game.deadlineAt = Date.now() - 1;
  assert.throws(() => game.claim(b.token, b.cards[0].id), /tiempo/);
});

test('la figura solo vale con marcas manuales de números extraídos', () => {
  const game = new Game();
  const player = game.addPlayer('Ana', 1);
  const card = player.cards[0];
  game.start();
  const row = patternsFor(game.config)[0];
  game.called = row.map((i) => card.cells[i]);
  for (const i of row.slice(0, 4)) game.mark(player.token, card.id, i);
  const first = game.claim(player.token, card.id);
  assert.equal(game.evaluation(first).valid, false);
  assert.throws(() => game.mark(player.token, card.id, row[4]), /congelado/);
  game.decide(first.id, 'rejected');
  game.claimWindowUntil = 0;
  game.settle();
  game.mark(player.token, card.id, row[4]);
  assert.throws(() => game.claim(player.token, card.id), /verificación/);
  game.draw();
  const second = game.claim(player.token, card.id);
  assert.equal(game.evaluation(second).valid, true);
  game.decide(second.id, 'confirmed');
  game.claimWindowUntil = 0;
  game.settle();
  assert.equal(game.awards.length, 1);
});

test('marca falsa visible y descalificación impide otro canto', () => {
  const game = new Game();
  const player = game.addPlayer('Luis', 1);
  const card = player.cards[0];
  game.start();
  game.draw();
  const uncalledIndex = card.cells.findIndex((n, i) => i !== 12 && n !== game.called[0]);
  game.mark(player.token, card.id, uncalledIndex);
  const claim = game.claim(player.token, card.id);
  assert.deepEqual(game.evaluation(claim).markedUncalled, [uncalledIndex]);
  game.decide(claim.id, 'disqualified');
  game.claimWindowUntil = 0;
  game.settle();
  assert.throws(() => game.claim(player.token, card.id), /descalificado/);
});

test('encola cantos del mismo número y permite dividir el premio', () => {
  const game = new Game();
  const a = game.addPlayer('Ana', 1);
  const b = game.addPlayer('Beto', 1);
  game.start();
  game.draw();
  const first = game.claim(a.token, a.cards[0].id);
  const second = game.claim(b.token, b.cards[0].id);
  assert.equal(first.number, second.number);
  game.decide(first.id, 'confirmed');
  game.decide(second.id, 'confirmed');
  game.claimWindowUntil = 0;
  game.settle();
  assert.equal(game.tiebreak.candidates.length, 2);
  game.resolveTie('split');
  assert.equal(game.awards.length, 2);
  assert.equal(game.status, 'paused');
});

test('desempata con otra bola y espera confirmación del anfitrión', () => {
  const game = new Game();
  const a = game.addPlayer('Ana', 1);
  const b = game.addPlayer('Beto', 1);
  const uniqueToA = a.cards[0].cells.find((n) => n && !b.cards[0].cells.includes(n));
  game.start();
  game.called = Array.from({ length: 75 }, (_, i) => i + 1).filter((n) => n !== uniqueToA);
  const first = game.claim(a.token, a.cards[0].id);
  const second = game.claim(b.token, b.cards[0].id);
  game.decide(first.id, 'confirmed');
  game.decide(second.id, 'confirmed');
  game.claimWindowUntil = 0;
  game.settle();
  game.resolveTie('tiebreak');
  assert.equal(game.draw(), uniqueToA);
  assert.deepEqual(game.tiebreak.candidates, [first.id]);
  assert.equal(game.awards.length, 0);
  game.confirmTiebreak();
  assert.equal(game.awards.length, 1);
  assert.equal(game.awards[0].playerName, 'Ana');
});
