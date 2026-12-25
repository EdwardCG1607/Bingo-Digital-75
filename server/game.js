const { randomInt, randomBytes } = require('node:crypto');

const LETTERS = 'BINGO';
const SPIN_DURATION_MS = 2000;
const LABELS = {
  horizontal: 'Línea horizontal', vertical: 'Línea vertical', diagonal: 'Diagonal',
  corners: 'Cuatro esquinas', x: 'Letra X', t: 'Letra T', l: 'Letra L',
  cross: 'Cruz', frame: 'Marco', full: 'Cartón lleno', custom: 'Figura personalizada'
};
const indices = (predicate) => Array.from({ length: 25 }, (_, i) => i).filter((i) => predicate(Math.floor(i / 5), i % 5));

function patternsFor(config) {
  const row = (r) => indices((y) => y === r);
  const col = (c) => indices((_, x) => x === c);
  const diagonalA = indices((y, x) => y === x);
  const diagonalB = indices((y, x) => y + x === 4);
  switch (config.figure) {
    case 'horizontal': return Array.from({ length: 5 }, (_, i) => row(i));
    case 'vertical': return Array.from({ length: 5 }, (_, i) => col(i));
    case 'diagonal': return [diagonalA, diagonalB];
    case 'corners': return [[0, 4, 20, 24]];
    case 'x': return [[...new Set([...diagonalA, ...diagonalB])]];
    case 't': return [[...new Set([...row(0), ...col(2)])]];
    case 'l': return [[...new Set([...col(0), ...row(4)])]];
    case 'cross': return [[...new Set([...row(2), ...col(2)])]];
    case 'frame': return [indices((y, x) => y === 0 || y === 4 || x === 0 || x === 4)];
    case 'full': return [indices(() => true)];
    case 'custom': return [indices((y, x) => config.custom[y * 5 + x])];
    default: throw new Error('Figura no válida.');
  }
}

function cleanConfig(input = {}) {
  if (!input || typeof input !== 'object') throw new Error('Configuración no válida.');
  const figure = Object.hasOwn(LABELS, input.figure) ? input.figure : 'horizontal';
  const custom = Array.isArray(input.custom) && input.custom.length === 25
    ? input.custom.map(Boolean) : Array(25).fill(false);
  if (figure === 'custom' && !custom.some(Boolean)) throw new Error('Dibuja al menos una casilla.');
  const price = input.price === '' || input.price == null ? '' : String(input.price).trim().slice(0, 32);
  const timeLimit = Number(input.timeLimit) || 0;
  if (!Number.isInteger(timeLimit) || timeLimit < 0 || timeLimit > 300) throw new Error('El límite debe estar entre 0 y 300 segundos.');
  return {
    figure, custom, prize: String(input.prize || '').trim().slice(0, 70),
    price, timeLimit, multiWin: Boolean(input.multiWin), interval: [0, 5, 8, 12, 15].includes(Number(input.interval)) ? Number(input.interval) : 0
  };
}

function shuffled(values) {
  const result = [...values];
  for (let i = result.length - 1; i > 0; i--) {
    const j = randomInt(i + 1);
    [result[i], result[j]] = [result[j], result[i]];
  }
  return result;
}

function newCard(used) {
  for (let attempt = 0; attempt < 100; attempt++) {
    const cells = Array(25).fill(null);
    for (let c = 0; c < 5; c++) {
      const picks = shuffled(Array.from({ length: 15 }, (_, n) => c * 15 + n + 1)).slice(0, 5);
      for (let r = 0; r < 5; r++) cells[r * 5 + c] = picks[r];
    }
    cells[12] = null;
    const signature = cells.join(',');
    if (!used.has(signature)) {
      used.add(signature);
      return { id: randomBytes(8).toString('hex'), cells, marks: new Set(), won: false, disqualified: false };
    }
  }
  throw new Error('No se pudo generar un cartón único.');
}

class Game {
  constructor() {
    this.players = new Map();
    this.usedCards = new Set();
    this.config = cleanConfig();
    this.status = 'waiting';
    this.called = [];
    this.claims = [];
    this.awards = [];
    this.tiebreak = null;
    this.deadlineAt = null;
    this.remainingMs = null;
    this.claimWindowUntil = null;
    this.closedDrawIndex = null;
    this.spin = null;
    this.round = 1;
  }

  addPlayer(name, count, token) {
    if (token && this.players.has(token)) return this.players.get(token);
    if (token && !name) throw new Error('Tu sesión ya no está en la sala. Vuelve a unirte.');
    if (this.status !== 'waiting') throw new Error('La partida ya comenzó. Espera la próxima ronda.');
    const cleanName = String(name || '').trim().replace(/\s+/g, ' ').slice(0, 28);
    const amount = Number(count);
    if (cleanName.length < 2) throw new Error('Ingresa un nombre de al menos 2 caracteres.');
    if (!Number.isInteger(amount) || amount < 1 || amount > 12) throw new Error('Elige entre 1 y 12 cartones.');
    const player = { id: randomBytes(8).toString('hex'), token: randomBytes(24).toString('hex'), name: cleanName, cards: [], sockets: new Set(), seenAt: new Map() };
    for (let i = 0; i < amount; i++) player.cards.push(newCard(this.usedCards));
    this.players.set(player.token, player);
    return player;
  }

  isOnline(player) {
    return [...player.sockets].some((id) => Date.now() - (player.seenAt.get(id) || 0) < 18000);
  }

  kickPlayer(id) {
    const player = [...this.players.values()].find((item) => item.id === id);
    if (!player) throw new Error('Jugador no encontrado.');
    if (['review', 'tiebreak'].includes(this.status) && this.claims.some((claim) =>
      claim.playerToken === player.token && (claim.drawIndex === this.called.length || this.tiebreak?.candidates.includes(claim.id)))) {
      throw new Error('Resuelve el reclamo de este jugador antes de expulsarlo.');
    }
    this.players.delete(player.token);
    return player;
  }

  setConfig(input) {
    if (this.status !== 'waiting') throw new Error('La configuración se cambia antes de iniciar.');
    this.config = cleanConfig(input);
  }

  start() {
    if (this.status !== 'waiting') throw new Error('La partida ya está iniciada.');
    this.status = 'running';
  }

  pause() {
    if (this.status !== 'running') throw new Error('Solo puedes pausar una partida en curso.');
    if (this.deadlineAt) this.remainingMs = Math.max(0, this.deadlineAt - Date.now());
    this.deadlineAt = null;
    this.spin = null;
    this.status = 'paused';
  }

  resume() {
    if (this.status !== 'paused') throw new Error('La partida no está pausada.');
    if (this.remainingMs !== null) this.deadlineAt = Date.now() + this.remainingMs;
    this.remainingMs = null;
    this.status = 'running';
  }

  checkDrawAllowed() {
    if (this.status !== 'running' && this.status !== 'tiebreak') throw new Error('Inicia o reanuda antes de sacar otra bola.');
    if (this.called.length === 75) throw new Error('Ya salieron los 75 números.');
    if (this.status === 'tiebreak' && this.tiebreak.candidates.length === 1) throw new Error('Confirma el resultado del desempate.');
    if (this.spin) throw new Error('La tómbola ya está girando.');
  }

  beginDraw(now = Date.now()) {
    this.checkDrawAllowed();
    this.spin = { startedAt: now, revealAt: now + SPIN_DURATION_MS };
  }

  revealDraw(now = Date.now()) {
    if (!this.spin || now < this.spin.revealAt) return null;
    this.spin = null;
    return this.draw(now);
  }

  draw(now = Date.now()) {
    this.checkDrawAllowed();
    const remaining = Array.from({ length: 75 }, (_, i) => i + 1).filter((n) => !this.called.includes(n));
    const number = remaining[randomInt(remaining.length)];
    this.called.push(number);
    this.closedDrawIndex = null;
    this.deadlineAt = this.status === 'running' && this.config.timeLimit ? now + this.config.timeLimit * 1000 : null;
    this.remainingMs = null;
    if (this.status === 'tiebreak') {
      const matching = this.tiebreak.candidates.filter((id) => {
        const claim = this.claims.find((item) => item.id === id);
        return claim && this.getCard(claim.playerToken, claim.cardId).cells.includes(number);
      });
      if (matching.length) this.tiebreak.candidates = matching;
      this.tiebreak.lastNumber = number;
    }
    return number;
  }

  getCard(token, cardId) {
    const player = this.players.get(token);
    const card = player?.cards.find((item) => item.id === cardId);
    if (!card) throw new Error('Cartón no encontrado.');
    return card;
  }

  mark(token, cardId, index) {
    if (!['running', 'paused', 'review'].includes(this.status)) throw new Error('No puedes marcar en este momento.');
    const card = this.getCard(token, cardId);
    if (this.status === 'review' && this.claims.some((item) => item.cardId === cardId && item.drawIndex === this.called.length)) throw new Error('El cartón reclamado queda congelado durante la revisión.');
    const cell = index;
    if (!Number.isInteger(cell) || cell < 0 || cell > 24 || cell === 12) throw new Error('Casilla no válida.');
    if (card.marks.has(cell)) card.marks.delete(cell); else card.marks.add(cell);
  }

  claim(token, cardId, observedDraw) {
    const player = this.players.get(token);
    const card = this.getCard(token, cardId);
    if (observedDraw && (observedDraw.round !== this.round || observedDraw.drawIndex !== this.called.length)) {
      throw new Error('La bola cambió. Revisa la última bola e inténtalo de nuevo.');
    }
    if (!this.called.length) throw new Error('Espera a que salga el primer número.');
    if (this.status !== 'running' && this.status !== 'review') throw new Error('No se aceptan cantos en este momento.');
    if (card.won && !this.config.multiWin) throw new Error('Este cartón ya ganó un premio.');
    if (card.disqualified) throw new Error('Este cartón fue descalificado para esta ronda.');
    if (this.deadlineAt && Date.now() > this.deadlineAt) throw new Error('El tiempo para cantar bingo terminó.');
    if (this.status === 'review' && Date.now() > this.claimWindowUntil) throw new Error('La ventana de empate terminó.');
    const drawIndex = this.called.length;
    if (this.closedDrawIndex === drawIndex) throw new Error('La verificación de esta bola terminó. Espera la próxima.');
    if (this.claims.some((item) => item.cardId === cardId && item.drawIndex === drawIndex)) throw new Error('Este cartón ya cantó bingo con esta bola.');
    const claim = { id: randomBytes(8).toString('hex'), playerToken: token, playerName: player.name, cardId, drawIndex, number: this.called.at(-1), decision: null, at: Date.now() };
    this.claims.push(claim);
    if (this.status === 'running') {
      this.spin = null;
      this.status = 'review';
      this.claimWindowUntil = Math.min(claim.at + 5000, this.deadlineAt ?? Infinity);
    }
    return claim;
  }

  evaluation(claim) {
    const card = this.getCard(claim.playerToken, claim.cardId);
    const called = new Set(this.called.slice(0, claim.drawIndex));
    const markedCalled = [...card.marks].filter((i) => called.has(card.cells[i]));
    const markedUncalled = [...card.marks].filter((i) => !called.has(card.cells[i]));
    const completed = patternsFor(this.config).filter((pattern) => pattern.every((i) => i === 12 || (card.marks.has(i) && called.has(card.cells[i]))));
    return { cells: card.cells, marks: [...card.marks], markedCalled, markedUncalled, completed, valid: completed.length > 0 };
  }

  decide(claimId, decision) {
    if (this.status !== 'review') throw new Error('No hay reclamos en revisión.');
    const claim = this.claims.find((item) => item.id === claimId && item.drawIndex === this.called.length);
    if (!claim) throw new Error('Reclamo no encontrado.');
    if (claim.decision) throw new Error('Este reclamo ya fue revisado.');
    if (!['confirmed', 'rejected', 'disqualified'].includes(decision)) throw new Error('Decisión no válida.');
    claim.decision = decision;
    if (decision === 'disqualified') this.getCard(claim.playerToken, claim.cardId).disqualified = true;
  }

  settle() {
    if (this.status !== 'review' || this.tiebreak) throw new Error('No hay revisión para cerrar.');
    if (Date.now() < this.claimWindowUntil) throw new Error('Espera a que cierre la ventana de empate.');
    const current = this.claims.filter((item) => item.drawIndex === this.called.length);
    if (current.some((item) => !item.decision)) throw new Error('Revisa todos los reclamos primero.');
    const winners = current.filter((item) => item.decision === 'confirmed');
    this.closedDrawIndex = this.called.length;
    this.claimWindowUntil = null;
    this.deadlineAt = null;
    if (winners.length > 1) {
      this.tiebreak = { candidates: winners.map((item) => item.id), lastNumber: null, pendingChoice: true };
      return;
    }
    if (winners.length === 1) this.award(winners);
    this.status = winners.length ? 'paused' : 'running';
  }

  award(winners) {
    for (const claim of winners) {
      this.getCard(claim.playerToken, claim.cardId).won = true;
      this.awards.push({ playerName: claim.playerName, cardId: claim.cardId, prize: this.config.prize || 'Premio de la ronda', number: claim.number, at: Date.now() });
    }
  }

  resolveTie(choice) {
    if (!this.tiebreak) throw new Error('No hay empate por resolver.');
    if (choice === 'split') {
      this.spin = null;
      this.award(this.claims.filter((item) => this.tiebreak.candidates.includes(item.id)));
      this.tiebreak = null;
      this.status = 'paused';
    } else if (choice === 'tiebreak') {
      if (!this.tiebreak.pendingChoice) throw new Error('El desempate ya comenzó.');
      if (this.called.length === 75) throw new Error('No quedan bolas para desempatar. Divide el premio.');
      this.tiebreak.pendingChoice = false;
      this.status = 'tiebreak';
    } else throw new Error('Opción de empate no válida.');
  }

  confirmTiebreak() {
    if (this.status !== 'tiebreak' || this.tiebreak.candidates.length !== 1 || !this.tiebreak.lastNumber) throw new Error('Saca bolas hasta que quede un solo candidato.');
    const winner = this.claims.find((item) => item.id === this.tiebreak.candidates[0]);
    this.award([winner]);
    this.closedDrawIndex = this.called.length;
    this.tiebreak = null;
    this.status = 'paused';
  }

  finish() {
    if (!['running', 'paused'].includes(this.status)) throw new Error('Solo puedes finalizar una partida en curso o en pausa.');
    this.spin = null;
    this.status = 'finished';
    this.deadlineAt = null;
  }

  restart() {
    this.round++;
    this.usedCards.clear();
    for (const player of this.players.values()) player.cards = player.cards.map(() => newCard(this.usedCards));
    this.status = 'waiting';
    this.called = [];
    this.claims = [];
    this.awards = [];
    this.tiebreak = null;
    this.deadlineAt = null;
    this.remainingMs = null;
    this.claimWindowUntil = null;
    this.closedDrawIndex = null;
    this.spin = null;
  }

  publicState() {
    return {
      status: this.status, round: this.round, config: this.config, current: this.called.at(-1) || null,
      lastFive: this.called.slice(-5).reverse(), calledCount: this.called.length,
      spin: this.spin, serverNow: Date.now(), closedDrawIndex: this.closedDrawIndex,
      deadlineAt: this.deadlineAt, claimWindowUntil: this.claimWindowUntil,
      players: [...this.players.values()].map((p) => ({ id: p.id, name: p.name, cards: p.cards.length, online: this.isOnline(p) })),
      awards: this.awards,
      history: ['review', 'finished', 'tiebreak'].includes(this.status) ? this.called : null,
      claimsCount: this.claims.filter((c) => c.drawIndex === this.called.length).length,
      tiebreak: this.tiebreak ? { pendingChoice: this.tiebreak.pendingChoice, candidates: this.tiebreak.candidates.length, lastNumber: this.tiebreak.lastNumber } : null
    };
  }

  hostState() {
    const current = this.status === 'tiebreak' && this.tiebreak
      ? this.claims.filter((c) => this.tiebreak.candidates.includes(c.id))
      : this.status === 'review' ? this.claims.filter((c) => c.drawIndex === this.called.length) : [];
    return {
      ...this.publicState(),
      claims: current.map((c) => ({ ...c, evaluation: this.evaluation(c), inTiebreak: this.tiebreak?.candidates.includes(c.id) || false })),
      history: ['review', 'finished', 'tiebreak'].includes(this.status) ? this.called : null
    };
  }

  playerState(token) {
    const player = this.players.get(token);
    return {
      ...this.publicState(), player: { name: player.name, token: player.token,
        cards: player.cards.map((c) => ({ id: c.id, cells: c.cells, marks: [...c.marks], won: c.won, disqualified: c.disqualified })) },
      myClaims: this.claims.filter((c) => c.playerToken === token).map((c) => ({ id: c.id, cardId: c.cardId, drawIndex: c.drawIndex, decision: c.decision }))
    };
  }
}

module.exports = { Game, LETTERS, LABELS, patternsFor, newCard };
