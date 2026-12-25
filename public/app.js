(() => {
  const app = document.getElementById('app');
  const announcement = document.getElementById('draw-announcement');
  const toastEl = document.getElementById('toast');
  const hostToken = new URLSearchParams(location.search).get('host');
  const isHost = Boolean(hostToken);
  const socket = io();
  const FIGURES = {
    horizontal: 'Línea horizontal', vertical: 'Línea vertical', diagonal: 'Diagonal',
    corners: 'Cuatro esquinas', x: 'Letra X', t: 'Letra T', l: 'Letra L',
    cross: 'Cruz', frame: 'Marco', full: 'Cartón lleno', custom: 'Figura personalizada'
  };
  const STATUS = { waiting: 'Esperando jugadores', running: 'Partida en vivo', paused: 'Partida en pausa', review: 'Verificando bingo', tiebreak: 'Desempate', finished: 'Partida finalizada' };
  let state = null;
  let access = null;
  let lanAccess = null;
  let draft = null;
  let selectedCard = 0;
  let connected = false;
  let hostError = false;
  let rulesOpen = false;
  let markerStyle = localStorage.getItem('bingo-marker-style') || 'classic';
  if (!['classic', 'bean', 'rice'].includes(markerStyle)) markerStyle = 'classic';
  let serverOffset = 0;
  let revealKey = null;
  let revealedAt = 0;
  let toastTimer;
  const soundFiles = { spin: 'tombola.wav', ball: 'bola.wav', win: 'bingo.wav' };
  let soundContext;
  let soundBuffers;
  let activeSound;
  let soundEnabled = false;
  let soundLoading = false;
  let soundState;
  let voiceEnabled = false;
  const voice = new BingoVoice(window, message => {
    setVoiceEnabled(false);
    toast(message, true);
  });

  const h = (value) => String(value ?? '').replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);
  const letter = (n) => 'BINGO'[Math.floor((n - 1) / 15)];
  const ball = (n) => n ? `${letter(n)}-${n}` : '—';
  const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

  function soundButtonLabel() {
    if (soundLoading) return 'Cargando sonido';
    return soundEnabled ? 'Silenciar efectos de sonido' : 'Activar efectos de sonido';
  }

  function voiceLabel() {
    return voiceEnabled ? 'Desactivar voz de las bolas' : 'Activar voz de las bolas';
  }

  function setVoiceEnabled(enabled) {
    voiceEnabled = enabled;
    const button = app.querySelector('[data-voice]');
    if (button) {
      button.setAttribute('aria-pressed', String(enabled));
      button.setAttribute('aria-label', voiceLabel());
      button.title = voiceLabel();
    }
    if (!enabled) voice.stop();
    else voice.speak(state?.spin ? null : state?.current);
  }

  function repeatButton() {
    return `<button class="repeat-ball" type="button" data-repeat aria-label="Volver a escuchar ${ball(state.current)}"><span aria-hidden="true">↻</span> Repetir</button>`;
  }

  function soundButtonMarkup() {
    return `<button class="icon-btn sound-toggle" type="button" data-sound
      aria-pressed="${soundEnabled}" aria-label="${soundButtonLabel()}" title="${soundButtonLabel()}" ${soundLoading ? 'disabled' : ''}>
      <span data-sound-icon aria-hidden="true">${soundEnabled ? '🔊' : '🔇'}</span><span class="sound-text">Sonido</span>
    </button>
    <button class="icon-btn voice-toggle" data-voice type="button" aria-pressed="${voiceEnabled}" aria-label="${voiceLabel()}" title="${voiceLabel()}">
      <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-linecap="round" stroke-width="2.2" aria-hidden="true">
        <path d="M3 10v4m4.5-8v12M12 3v18m4.5-14v10M21 10v4"/>
        <path class="voice-off" d="M3 3l18 18"/>
      </svg>Voz
    </button>`;
  }

  function updateSoundButton() {
    const button = app.querySelector('[data-sound]');
    if (!button) return;
    button.disabled = soundLoading;
    button.setAttribute('aria-pressed', String(soundEnabled));
    button.setAttribute('aria-label', soundButtonLabel());
    button.title = soundButtonLabel();
    button.querySelector('[data-sound-icon]').textContent = soundEnabled ? '🔊' : '🔇';
  }

  function stopSound() {
    if (!activeSound) return;
    const { source } = activeSound;
    activeSound = null;
    source.stop();
  }

  function stopAudio() {
    stopSound();
    voice.stop();
  }

  function playSound(name, offset = 0) {
    const buffer = soundBuffers?.[name];
    if (!soundEnabled || document.hidden || soundContext.state !== 'running' || !buffer || offset >= buffer.duration) return;

    stopSound();
    const source = soundContext.createBufferSource();
    source.buffer = buffer;
    source.connect(soundContext.destination);
    source.onended = () => {
      source.disconnect();
      if (activeSound?.source === source) activeSound = null;
    };
    source.start(0, offset);
    activeSound = { source, name };
  }

  async function toggleSound() {
    if (soundLoading) return;
    if (soundEnabled) {
      soundEnabled = false;
      stopSound();
      updateSoundButton();
      return;
    }

    const Audio = window.AudioContext || window.webkitAudioContext;
    if (!Audio) {
      toast('Este navegador no admite los efectos de sonido.', true);
      return;
    }
    soundLoading = true;
    updateSoundButton();
    try {
      soundContext ??= new Audio();
      await soundContext.resume();
      soundBuffers ??= Object.fromEntries(await Promise.all(Object.entries(soundFiles).map(async ([name, file]) => {
        const response = await fetch(`/audio/${file}`);
        if (!response.ok) throw new Error(`No se pudo cargar ${file}.`);
        return [name, await soundContext.decodeAudioData(await response.arrayBuffer())];
      })));
      soundEnabled = true;
      if (state?.spin) {
        playSound('spin', Math.max(0, Date.now() - serverOffset - state.spin.startedAt) / 1000);
      }
    } catch {
      toast('No se pudo activar el sonido.', true);
    } finally {
      soundLoading = false;
      updateSoundButton();
    }
  }

  function syncGameSound(next) {
    const previous = soundState;
    soundState = next;
    if (!previous || previous.round !== next.round) {
      stopAudio();
      return;
    }

    if (!next.spin && activeSound?.name === 'spin') stopSound();
    if (next.awards.length > previous.awards.length) {
      voice.stop();
      playSound('win');
    } else if (next.calledCount > previous.calledCount) {
      playSound('ball');
      if (voiceEnabled && !document.hidden) voice.speak(next.current);
    } else if (next.spin && next.spin.startedAt !== previous.spin?.startedAt) {
      playSound('spin', Math.max(0, Date.now() - serverOffset - next.spin.startedAt) / 1000);
    } else if (next.status === 'finished' && previous.status !== next.status) stopAudio();
  }

  function toast(message, error = false) {
    toastEl.textContent = message;
    toastEl.className = `show${error ? ' error' : ''}`;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { toastEl.className = ''; }, 3600);
  }

  function send(event, payload) {
    if (!socket.connected) {
      toast('Sin conexión. Espera a que se restablezca.', true);
      return Promise.resolve(null);
    }
    return new Promise((resolve) => socket.emit(event, payload, (result) => {
      if (!result?.ok) {
        toast(result?.error || 'No se pudo completar la acción.', true);
        resolve(null);
      } else resolve(result.result ?? true);
    }));
  }

  async function loadAccess(address) {
    try {
      const url = `/api/access${address ? `?address=${encodeURIComponent(address)}` : ''}`;
      const response = await fetch(url);
      lanAccess = await response.json();
      await refreshOnlineAccess();
      render();
    } catch { toast('No se pudo cargar el código QR.', true); }
  }

  async function refreshOnlineAccess() {
    if (!lanAccess) return;
    let online = null;
    try {
      const response = await fetch('/online.json', { cache: 'no-store' });
      if (response.ok) online = await response.json();
    } catch {}
    const fresh = online?.active && Number(online.port ?? 3000) === Number(location.port || 3000)
      && Date.now() - online.updatedAt < 30000
      && /^https:\/\/[a-z0-9-]+\.trycloudflare\.com\/play$/i.test(online.playerUrl)
      && typeof online.qr === 'string' && online.qr.startsWith('data:image/png;base64,');
    const next = fresh ? { ...lanAccess, online: true, playerUrl: online.playerUrl, qr: online.qr } : lanAccess;
    if (access?.playerUrl !== next.playerUrl || access?.address !== next.address || access?.online !== next.online) {
      access = next;
      render();
    }
  }

  setInterval(() => { if (isHost) refreshOnlineAccess(); }, 10000);

  socket.on('connect', async () => {
    connected = true;
    if (isHost) {
      hostError = !(await send('host:join', { token: hostToken }));
    } else {
      const token = localStorage.getItem('bingo-player-token');
      if (token) {
        const result = await send('player:join', { token });
        if (!result) { localStorage.removeItem('bingo-player-token'); state = null; render(); }
      }
    }
    render();
  });
  socket.on('disconnect', () => {
    connected = false;
    soundState = null;
    stopAudio();
    render();
  });
  socket.on('player:kicked', (payload) => {
    localStorage.removeItem('bingo-player-token');
    state = null;
    selectedCard = 0;
    soundState = null;
    stopAudio();
    render();
    toast(payload?.message || 'El anfitrión te expulsó de la sala.', true);
  });
  socket.on('state', (next) => {
    if (Number.isFinite(next.serverNow)) serverOffset = Date.now() - next.serverNow;
    syncGameSound(next);
    if (next.current && state?.round === next.round && state.calledCount !== next.calledCount) {
      revealKey = `${next.round}:${next.calledCount}`;
      revealedAt = performance.now();
      announcement.textContent = `Bola ${letter(next.current)} ${next.current}`;
    } else if (next.spin && state && !state.spin) {
      announcement.textContent = 'La tómbola está girando.';
    }
    if (isHost && (!draft || (state?.round !== next.round && next.status === 'waiting'))) draft = { ...next.config, custom: [...next.config.custom] };
    state = next;
    if (next.player && selectedCard >= next.player.cards.length) selectedCard = 0;
    render();
  });
  setInterval(() => {
    if (!isHost && socket.connected && state?.player && !document.hidden) socket.emit('player:heartbeat');
  }, 6000);
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) stopAudio();
    if (isHost || !socket.connected || !state?.player) return;
    socket.emit(document.hidden ? 'player:inactive' : 'player:heartbeat');
  });
  window.addEventListener('pagehide', () => socket.disconnect());
  window.addEventListener('pageshow', () => { if (!socket.connected) socket.connect(); });

  function badge() {
    const status = state?.status || 'waiting';
    const cls = status === 'running' ? 'live' : status === 'review' || status === 'tiebreak' ? 'review' : status === 'paused' ? 'paused' : '';
    return `<span class="pill ${cls}">${h(STATUS[status] || STATUS.waiting)}</span>`;
  }

  function brand() {
    const subtitle = isHost ? '<div class="brand-sub">La suerte nos reúne</div>'
      : `<span class="connection ${connected ? '' : 'off'}">${connected ? '● Conectado' : '○ Sin conexión'}</span>`;
    return `<div class="brand"><div class="brand-mark">B</div><div><div class="brand-title">BINGO<span style="color:#e8b971">75</span></div>${subtitle}</div></div>`;
  }

  function playerHeader() {
    const fullscreenLabel = document.fullscreenElement ? 'Salir de pantalla completa' : 'Pantalla completa';
    return `<header class="mobile-head">${brand()}<div class="player-head-actions">${soundButtonMarkup()}<button class="icon-btn mobile-fullscreen" type="button" data-fullscreen aria-label="${fullscreenLabel}" title="${fullscreenLabel}">⛶</button></div></header>`;
  }

  function rulesMarkup(config) {
    const descriptions = {
      horizontal: 'una fila horizontal',
      vertical: 'una columna vertical',
      diagonal: 'una de las dos diagonales',
      corners: 'las cuatro esquinas',
      x: 'las dos diagonales que forman una X',
      t: 'la fila de arriba y la columna del centro',
      l: 'la columna izquierda y la fila de abajo',
      cross: 'la fila y la columna del centro',
      frame: 'todas las casillas del borde',
      full: 'todas las casillas del cartón',
      custom: 'las casillas doradas del dibujo'
    };
    const figure = config?.figure;
    const goal = figure
      ? `<p class="rules-goal"><strong>Figura de esta ronda:</strong> ${h(FIGURES[figure])}. Completa ${h(descriptions[figure])}.</p>`
      : '<p class="rules-goal">El anfitrión elegirá la figura antes de comenzar.</p>';
    const custom = figure === 'custom'
      ? `<div class="rules-shape" aria-label="Figura personalizada">${config.custom.map((on, i) => `<span class="${on ? 'active' : ''}">${i === 12 ? '★' : ''}</span>`).join('')}</div>`
      : '';
    const limit = config?.timeLimit
      ? `Tienes ${config.timeLimit} segundos desde la última bola para cantar.`
      : 'No hay límite de tiempo para cantar.';
    return `<details id="player-rules" class="panel rules-panel" ${rulesOpen ? 'open' : ''}><summary><span>📖 Reglas rápidas</span><span class="rules-hint">${rulesOpen ? 'Ocultar ▴' : 'Toca para ver ▾'}</span></summary><div class="rules-content">${goal}${custom}<ol><li>Activa <strong>Voz</strong> para escuchar cada bola. Pulsa <strong>Repetir</strong> si se te pasó. Toca el número en tu cartón para marcarlo a mano.</li><li>La estrella ★ del centro es <strong>libre</strong>: ya cuenta para la figura.</li><li>Cuando completes la figura con números que hayan salido, pulsa <strong>¡BINGO!</strong> ${limit}</li><li>El anfitrión revisa tu cartón y confirma el premio. Si tienes varios cartones, cambia de pestaña para ver cada uno.</li></ol></div></details>`;
  }

  function markerIcon(style) {
    if (style === 'bean') return '<svg class="grain-icon bean-icon" viewBox="0 0 64 64" aria-hidden="true"><path d="M47 11c-15-3-30 5-33 19-3 13 6 25 20 25 13 0 23-10 22-21-1-8-9-7-13-5-5 2-10-2-9-7 1-5 7-8 13-11Z" fill="#87432d" stroke="#552719" stroke-width="3"/><path d="M21 36c4 11 17 15 25 8" fill="none" stroke="#c5825d" stroke-width="3" stroke-linecap="round"/></svg>';
    if (style === 'rice') return '<svg class="grain-icon rice-icon" viewBox="0 0 64 64" aria-hidden="true"><ellipse cx="32" cy="32" rx="10" ry="24" transform="rotate(35 32 32)" fill="#fff9df" stroke="#c7ba8f" stroke-width="3"/><path d="M23 43c7-7 13-15 17-24" fill="none" stroke="#e1d7b4" stroke-width="2" stroke-linecap="round"/></svg>';
    return '<span class="classic-icon" aria-hidden="true">●</span>';
  }

  function markerPicker() {
    const choices = [['classic', 'Clásico'], ['bean', 'Frijol'], ['rice', 'Arroz']];
    return `<div class="marker-picker"><span class="label">Sello al marcar</span><div class="marker-options">${choices.map(([key, label]) => `<button type="button" class="marker-option ${markerStyle === key ? 'active' : ''}" data-marker="${key}" aria-pressed="${markerStyle === key}">${markerIcon(key)}<span>${label}</span></button>`).join('')}</div></div>`;
  }

  function cardMarkup(card, options = {}) {
    const marks = new Set(card.marks || []);
    const yes = new Set(options.markedCalled || []);
    const no = new Set(options.markedUncalled || []);
    const complete = new Set((options.completed || []).flat());
    const cells = card.cells.map((n, i) => {
      const free = i === 12;
      let cls = 'card-cell';
      if (free) cls += ' free';
      if (marks.has(i)) cls += ' marked';
      if (options.audit && no.has(i)) cls += ' false';
      if (options.audit && yes.has(i)) cls += ' marked';
      if (options.audit && complete.has(i)) cls += ' needed';
      if (options.clickable && !free) cls += ' clickable';
      const decorated = options.player && marks.has(i) && markerStyle !== 'classic';
      if (decorated) cls += ` marker-${markerStyle}`;
      const label = free ? 'Casilla libre' : `Casilla ${letter(n)} ${n}${marks.has(i) ? ', marcada' : ''}`;
      const content = free ? '★' : decorated ? `<span class="cell-number">${n}</span>${markerIcon(markerStyle)}` : n;
      return `<button type="button" class="${cls}" ${options.clickable && !free ? `data-mark="${i}" data-card-id="${h(card.id)}"` : 'disabled'} aria-label="${h(label)}">${content}</button>`;
    }).join('');
    return `<div class="bingo-card"><div class="card-top"><span class="card-id">CARTÓN · ${h(card.id.slice(0, 6).toUpperCase())}</span>${card.won ? '<span class="verdict good">GANADOR</span>' : ''}${card.disqualified ? '<span class="verdict bad">DESCALIFICADO</span>' : ''}</div><div class="card-grid">${'BINGO'.split('').map((c) => `<div class="card-letter">${c}</div>`).join('')}${cells}</div></div>`;
  }

  function historyMarkup() {
    if (!state?.history) return '';
    const order = new Map(state.history.map((n, i) => [n, i + 1]));
    return `<section class="panel board-panel"><div class="section-head"><h2 class="side-heading">Tablero completo</h2><span class="section-note">${plural(state.calledCount, 'bola extraída', 'bolas extraídas')}</span></div><div class="history-grid">${Array.from({ length: 75 }, (_, i) => {
      const n = i + 1;
      return `<div class="history-cell ${order.has(n) ? 'hit' : ''}" title="${h(ball(n))}${order.has(n) ? ` · Salió #${order.get(n)}` : ''}"><small>${letter(n)}</small>${n}</div>`;
    }).join('')}</div></section>`;
  }

  function configMarkup() {
    const c = draft || state?.config;
    if (!c) return '';
    if (state.status !== 'waiting') {
      return `<section class="panel side-panel"><div class="section-head"><h2 class="side-heading">Figura activa</h2><span class="eyebrow">EN JUEGO</span></div><div style="font-size:25px;font-weight:950;color:#e7ba79">${h(FIGURES[c.figure])}</div><div class="meta-row" style="flex-wrap:wrap;margin-top:13px"><span class="pill">${c.timeLimit ? `${c.timeLimit} s para cantar` : 'Sin límite de canto'}</span><span class="pill">${c.interval ? `Automático cada ${c.interval} s` : 'Extracción manual'}</span></div>${c.figure === 'custom' ? `<div class="custom-picker">${c.custom.map((v) => `<div class="custom-cell ${v ? 'selected' : ''}"></div>`).join('')}</div>` : ''}</section>`;
    }
    return `<section class="panel side-panel"><div class="section-head"><h2 class="side-heading">Preparar la ronda</h2><span class="eyebrow">CONFIGURACIÓN</span></div><div class="field-group"><label class="label" for="figure">Figura ganadora</label><select class="field" id="figure" data-config="figure">${Object.entries(FIGURES).map(([key, value]) => `<option value="${key}" ${c.figure === key ? 'selected' : ''}>${value}</option>`).join('')}</select></div>${c.figure === 'custom' ? `<div class="custom-picker" aria-label="Dibuja la figura personalizada">${c.custom.map((v, i) => `<button type="button" class="custom-cell ${v ? 'selected' : ''}" data-custom="${i}" aria-label="${v ? 'Quitar' : 'Agregar'} casilla ${i + 1}">${i === 12 ? '★' : v ? '●' : ''}</button>`).join('')}</div>` : ''}<div class="field-grid"><div class="field-group"><label class="label" for="prize">Premio (opcional)</label><input class="field" id="prize" data-config="prize" maxlength="70" value="${h(c.prize)}" placeholder="Ej. Canasta sorpresa"></div><div class="field-group"><label class="label" for="price">Precio por cartón</label><input class="field" id="price" data-config="price" maxlength="32" value="${h(c.price)}" placeholder="Ej. $2.000"></div><div class="field-group"><label class="label" for="timeLimit">Tiempo para cantar (s)</label><input class="field" id="timeLimit" data-config="timeLimit" type="number" min="0" max="300" value="${h(c.timeLimit)}"></div><div class="field-group"><label class="label" for="interval">Extracción automática</label><select class="field" id="interval" data-config="interval">${[0, 5, 8, 12, 15].map((n) => `<option value="${n}" ${Number(c.interval) === n ? 'selected' : ''}>${n ? `Cada ${n} s` : 'Manual'}</option>`).join('')}</select></div></div><label class="checkline"><input type="checkbox" data-config="multiWin" ${c.multiWin ? 'checked' : ''}> Permitir que un mismo cartón gane varios premios</label><button class="ghost-btn" data-save-config style="width:100%">Guardar configuración</button></section>`;
  }

  function controlsMarkup() {
    const s = state.status;
    const button = (type, label, cls = 'ghost-btn', disabled = false) => `<button class="${cls}" data-action="${type}" ${disabled ? 'disabled' : ''}>${label}</button>`;
    const actions = [];
    const spinning = Boolean(state.spin);
    const drawLabel = spinning ? 'Mezclando bolas…' : '◉ Sacar número';
    if (s === 'waiting') actions.push(button('start', '▶ Iniciar partida', 'primary-btn'));
    if (s === 'running') {
      actions.push(button('draw', drawLabel, 'gold-btn', spinning || state.calledCount === 75));
      actions.push(button('pause', 'Ⅱ Pausar'));
    }
    if (s === 'paused') actions.push(button('resume', '▶ Reanudar', 'primary-btn'));
    if (s === 'tiebreak') {
      if (state.tiebreak?.candidates === 1) {
        actions.push(button('confirmTiebreak', '✓ Confirmar desempate', 'primary-btn'));
      } else {
        actions.push(button('draw', spinning ? drawLabel : '◉ Sacar bola de desempate', 'gold-btn', spinning || state.calledCount === 75));
        actions.push(button('split', 'Dividir premio', 'ghost-btn', spinning));
      }
    }
    if (['running', 'paused'].includes(s)) actions.push(button('finish', 'Finalizar ronda'));
    if (['running', 'paused', 'finished'].includes(s)) actions.push(button('restart', '↻ Reiniciar ronda'));
    return `<section class="panel side-panel"><div class="section-head"><h2 class="side-heading">Control de tómbola</h2><span class="section-note">Ronda ${state.round}</span></div><div class="control-row">${actions.join('')}</div>${state.deadlineAt && s === 'running' ? '<p class="minor">Tiempo para cantar: <strong data-deadline="draw"></strong></p>' : ''}${s === 'review' ? '<p class="minor">La tómbola se pausó para revisar los reclamos.</p>' : ''}${s === 'tiebreak' ? `<p class="minor">Quedan ${plural(state.tiebreak.candidates, 'cartón candidato', 'cartones candidatos')}. Si una bola aparece en uno o más, solo esos continúan. El anfitrión confirma al final.</p>` : ''}</section>`;
  }

  function drumMarkup() {
    const elapsed = state.spin
      ? Math.max(0, Date.now() - serverOffset - state.spin.startedAt) : 0;
    return `<div class="draw-machine ${state.spin ? 'is-spinning' : ''}" style="--spin-delay: -${elapsed}ms" aria-hidden="true">
      <div class="machine-stand"></div>
      <div class="machine-axle"></div>
      <div class="machine-cage">
        <div class="machine-balls">${Array.from({ length: 8 }, (_, i) => `<i style="--i:${i}"></i>`).join('')}</div>
        <div class="machine-lattice"></div>
        <div class="machine-wheel"></div>
      </div>
      <div class="machine-crank"></div>
      <div class="machine-base"></div>
    </div>`;
  }

  function drawStageMarkup() {
    const number = state.current;
    const spinning = Boolean(state.spin);
    const elapsed = performance.now() - revealedAt;
    const reveal = revealKey === `${state.round}:${state.calledCount}` && elapsed < 680;
    const caption = spinning
      ? 'Mezclando las bolas…'
      : number ? `Bola ${state.calledCount} de 75 · ${STATUS[state.status]}` : 'La tómbola está lista';
    return `<div class="ball-zone ${spinning || !number ? 'machine-zone' : ''}">
      <div class="orbit" aria-hidden="true"></div>
      ${spinning || !number ? drumMarkup() : `<div class="ball ${reveal ? 'new' : ''}" style="animation-delay:-${elapsed}ms"><span class="letter">${letter(number)}</span><span class="number">${number}</span></div>`}
      <div class="draw-caption">${h(caption)} ${number && !spinning ? repeatButton() : ''}</div>
    </div>`;
  }

  function reviewMarkup() {
    if (!['review', 'tiebreak'].includes(state.status)) return '';
    const claims = state.claims || [];
    const undecided = claims.some((item) => !item.decision);
    const decision = state.tiebreak?.pendingChoice;
    return `<section class="panel review-panel ${state.status === 'review' ? 'modal' : ''}"><div class="section-head"><div><div class="eyebrow">VERIFICACIÓN ASISTIDA</div><h2 class="side-heading">${state.status === 'tiebreak' ? 'Cartones en desempate' : plural(claims.length, 'reclamo', 'reclamos')}</h2></div>${state.status === 'review' && !decision ? `<span class="pill review">Empates hasta <strong data-deadline="claim"></strong></span>` : ''}</div><div class="review-list">${claims.map((claim) => {
      const e = claim.evaluation;
      const verdict = e.valid ? '<span class="verdict good">FIGURA COMPLETA</span>' : '<span class="verdict bad">FIGURA INCOMPLETA</span>';
      const decisionText = claim.decision ? `<span class="verdict ${claim.decision === 'confirmed' ? 'good' : 'bad'}">${{ confirmed: 'CONFIRMADO', rejected: 'RECHAZADO', disqualified: 'DESCALIFICADO' }[claim.decision]}</span>` : '<span class="verdict pending">PENDIENTE</span>';
      return `<article class="claim-card"><div class="claim-top"><div><div class="claim-name">${h(claim.playerName)}</div><div class="claim-meta">Cantó con ${ball(claim.number)} · cartón ${h(claim.cardId.slice(0, 6).toUpperCase())}</div></div>${decisionText}</div>${cardMarkup({ id: claim.cardId, cells: e.cells, marks: e.marks }, { audit: true, markedCalled: e.markedCalled, markedUncalled: e.markedUncalled, completed: e.completed })}<p class="audit">${verdict} · <strong>${e.markedCalled.length}</strong> marcas válidas · <strong>${e.markedUncalled.length}</strong> sin salir. Las casillas rojas aún no salieron.</p>${!claim.decision && state.status === 'review' && !decision ? `<div class="decision-row"><button class="primary-btn" data-decide="confirmed" data-claim-id="${claim.id}">Confirmar</button><button class="ghost-btn" data-decide="rejected" data-claim-id="${claim.id}">Rechazar</button><button class="danger-btn" data-decide="disqualified" data-claim-id="${claim.id}">Descalificar</button></div>` : ''}</article>`;
    }).join('')}</div><div class="control-row">${state.status === 'review' && !decision ? `<button class="gold-btn" data-action="settle" ${undecided ? 'disabled' : ''}>Cerrar verificación</button>` : ''}${decision ? '<button class="gold-btn" data-action="split">Dividir premio</button><button class="primary-btn" data-action="tiebreak">Ir a desempate</button>' : ''}</div>${state.status === 'review' && !decision ? '<p class="minor">Se admiten cantos del mismo número durante 5 segundos desde el primer reclamo. Después de revisar todos, cierra la verificación.</p>' : ''}${state.status === 'review' ? historyMarkup() : ''}</section>`;
  }

  function renderHost() {
    if (!state) {
      app.innerHTML = `<main class="shell"><div class="topbar">${brand()}</div><section class="panel waiting-box"><div class="big">◉</div><h2>${hostError ? 'Acceso de anfitrión denegado' : 'Conectando la tómbola'}</h2><p>Usa la URL privada que se muestra en la terminal del servidor.</p></section></main>`;
      return;
    }
    app.innerHTML = `<main class="shell"><header class="topbar">${brand()}<div class="top-actions">${badge()}<span class="pill">${plural(state.players.length, 'jugador', 'jugadores')}</span>${soundButtonMarkup()}<button class="icon-btn" data-fullscreen>⛶ Pantalla completa</button></div></header><div class="host-grid"><div><section class="panel stage"><div class="stage-top"><div class="stage-title">TÓMBOLA EN VIVO</div><span class="round-label">RONDA ${state.round} · ${state.calledCount}/75</span></div>${drawStageMarkup()}<div class="last-wrap"><div class="section-head"><span class="section-title">Últimos 5 números</span><span class="section-note">En orden de salida</span></div><div class="recent">${state.lastFive.length ? state.lastFive.map((x) => `<span class="recent-ball"><small>${letter(x)}</small>${x}</span>`).join('') : '<span class="empty-note">Aún no se ha sacado ninguna bola.</span>'}</div></div></section>${state.awards.length ? `<div class="awards" style="margin-top:15px">${state.awards.map((a) => `<span class="award-chip">★ ${h(a.playerName)} · ${h(a.prize)}</span>`).join('')}</div>` : ''}</div><aside class="sidebar"><div class="prize-banner"><div><div class="eyebrow">PREMIO ACTIVO</div><strong>${h(state.config.prize || 'La gloria del bingo')}</strong></div><small>${state.config.price ? `${h(state.config.price)} / cartón` : '¡Buena suerte!'}</small></div>${controlsMarkup()}${configMarkup()}<section class="panel side-panel"><div class="section-head"><h2 class="side-heading">Sala de jugadores</h2><span class="section-note">${state.players.filter((p) => p.online).length} en línea</span></div><div class="player-list">${state.players.length ? state.players.map((p) => `<div class="player-line"><span class="player-name"><span class="dot ${p.online ? 'on' : ''}"></span>${h(p.name)}</span><span class="player-actions"><span class="player-count">${plural(p.cards, 'cartón', 'cartones')} · ${p.online ? 'En línea' : 'Desconectado'}</span><button class="small-btn kick-btn" data-kick="${h(p.id)}" data-player-name="${h(p.name)}" aria-label="Expulsar a ${h(p.name)}">Expulsar</button></span></div>`).join('') : '<span class="empty-note">Comparte el QR para llenar la sala.</span>'}</div><div class="mini-divider"></div><div class="section-head"><span class="section-title">${access?.online ? 'Unirse desde cualquier lugar' : 'Unirse desde el móvil'}</span>${access?.online ? '<span class="pill live">EN INTERNET</span>' : ''}</div><div class="qr-row">${access?.qr ? `<div class="qr-box"><img src="${access.qr}" alt="Código QR para unirse"></div>` : '<div class="qr-box"></div>'}<div><a class="join-url" href="${h(access?.playerUrl || '#')}" target="_blank" rel="noopener noreferrer">${h(access?.playerUrl || 'Cargando enlace...')}</a><p class="minor">${access?.online ? 'Comparte este QR o enlace. Funciona también fuera de tu Wi-Fi.' : 'Misma red Wi-Fi o LAN. Escanea el QR o abre esta dirección.'}</p></div></div>${!access?.online && access?.addresses?.length > 1 ? `<div class="field-group"><label class="label" for="address">Dirección de red</label><select id="address" class="field" data-address>${access.addresses.map((a) => `<option ${a === access.address ? 'selected' : ''}>${h(a)}</option>`).join('')}</select></div>` : ''}</section></aside></div><div class="below">${reviewMarkup()}${state.status === 'review' ? '' : historyMarkup()}</div></main>`;
    tick();
  }

  function renderPlayer() {
    const player = state?.player;
    if (!player) {
      app.innerHTML = `<main class="player-shell">${playerHeader()}<section class="panel join-hero"><span class="join-icon">✦</span><div class="eyebrow">BIENVENIDO A LA SALA</div><h1>Tu suerte empieza aquí.</h1><p>Elige tus cartones antes de que el anfitrión inicie la partida. Márcalos a mano y canta cuando completes la figura.</p><form class="join-form" id="join-form"><div class="field-group"><label class="label" for="name">Tu nombre</label><input class="field" id="name" name="name" required minlength="2" maxlength="28" autocomplete="name" placeholder="¿Cómo te llamas?"></div><div class="field-group"><label class="label" for="count">Número de cartones</label><input class="field" id="count" name="count" type="number" min="1" max="12" value="1" required></div><button class="primary-btn" type="submit">Unirme a la partida →</button></form></section>${rulesMarkup()}<div class="intro-points"><div class="intro-point"><b>01</b>Elige cartones</div><div class="intro-point"><b>02</b>Marca a mano</div><div class="intro-point"><b>03</b>¡Canta bingo!</div></div></main>`;
      return;
    }
    const card = player.cards[selectedCard];
    const claim = state.myClaims?.findLast((item) => item.cardId === card.id);
    const claimedThisBall = claim?.drawIndex === state.calledCount;
    const canMark = ['running', 'paused', 'review'].includes(state.status) && !(state.status === 'review' && claimedThisBall);
    const canClaim = ['running', 'review'].includes(state.status) && state.calledCount > 0
      && state.closedDrawIndex !== state.calledCount && !claimedThisBall && !card.disqualified
      && (!card.won || state.config.multiWin);
    app.innerHTML = `<main class="player-shell">${playerHeader()}<section class="panel player-status"><div class="section-head"><span class="eyebrow">HOLA, ${h(player.name.toUpperCase())}</span>${badge()}</div><h1>${h(FIGURES[state.config.figure])}</h1><p>${state.config.prize ? `Premio: ${h(state.config.prize)} · ` : ''}${state.config.price ? `${h(state.config.price)} por cartón · ` : ''}${state.config.timeLimit ? `${state.config.timeLimit} s para cantar` : 'Sin límite para cantar'}${state.deadlineAt ? ' · <strong data-deadline="draw"></strong>' : ''}</p><div class="number-strip"><div class="number-now"><div class="number-mini ${state.current ? '' : 'empty'}">${state.current ? ball(state.current) : '?'}</div><span class="minor">${state.spin ? '<span class="player-spin">Girando…</span>' : state.current ? repeatButton() : 'ÚLTIMA<br>BOLA'}</span></div><div class="last-inline">${state.lastFive.slice(1).map((n) => `<span>${ball(n)}</span>`).join('')}</div></div></section>${rulesMarkup(state.config)}${state.status === 'waiting' ? `<section class="panel waiting-box" style="margin-bottom:14px"><div class="big">⌛</div><h2>Esperando al anfitrión</h2><p>Ya tienes ${plural(player.cards.length, 'cartón', 'cartones')}. La partida comenzará en esta pantalla.</p></section>` : ''}<section class="panel card-section"><div class="section-head"><h2 class="side-heading">Mis cartones</h2><span class="section-note">${selectedCard + 1} / ${player.cards.length}</span></div><div class="tabbar">${player.cards.map((c, i) => `<button class="tab ${i === selectedCard ? 'active' : ''}" data-tab="${i}">Cartón ${i + 1}${c.won ? ' ★' : ''}</button>`).join('')}</div>${markerPicker()}${cardMarkup(card, { player: true, clickable: canMark && connected })}<button class="gold-btn bingo-action" data-bingo="${h(card.id)}" ${canClaim && connected ? 'data-claim-ready' : 'disabled'}>✦ ¡BINGO! ✦</button><p class="helper">${state.status === 'review' ? 'La tómbola está pausada para verificar los cantos.' : 'Toca cada número para marcarlo manualmente. La estrella central es libre.'}</p>${claim ? `<p class="helper">Tu último canto: <strong>${h({ confirmed: 'confirmado', rejected: 'rechazado', disqualified: 'descalificado' }[claim.decision] || 'en revisión')}</strong></p>` : ''}</section>${state.awards.length ? `<div class="awards player-awards">${state.awards.map((a) => `<span class="award-chip">★ ${h(a.playerName)} · ${h(a.prize)}</span>`).join('')}</div>` : ''}${state.history ? `<div style="margin-top:15px">${historyMarkup()}</div>` : ''}</main>`;
    tick();
  }

  function render() { if (isHost) renderHost(); else renderPlayer(); }

  function tick() {
    const now = Date.now() - serverOffset;
    document.querySelectorAll('[data-deadline]').forEach((element) => {
      const time = element.dataset.deadline === 'claim' ? state?.claimWindowUntil : state?.deadlineAt;
      const seconds = Math.max(0, Math.ceil(((time || 0) - now) / 1000));
      element.textContent = `${seconds} s`;
    });
    const claimButton = app.querySelector('[data-claim-ready]');
    if (claimButton) {
      const deadline = state.status === 'review' ? state.claimWindowUntil : state.deadlineAt;
      claimButton.disabled = deadline != null && now > deadline;
    }
  }
  setInterval(tick, 250);

  app.addEventListener('toggle', (event) => {
    if (event.target.id === 'player-rules') {
      rulesOpen = event.target.open;
      event.target.querySelector('.rules-hint').textContent = rulesOpen ? 'Ocultar ▴' : 'Toca para ver ▾';
    }
  }, true);
  document.addEventListener('fullscreenchange', () => {
    document.querySelectorAll('[data-fullscreen]').forEach((button) => {
      const label = document.fullscreenElement ? 'Salir de pantalla completa' : 'Pantalla completa';
      button.setAttribute('aria-label', label);
      button.title = label;
      if (button.classList.contains('mobile-fullscreen')) button.textContent = document.fullscreenElement ? '⤡' : '⛶';
      else button.textContent = document.fullscreenElement ? '⤡ Salir de pantalla completa' : '⛶ Pantalla completa';
    });
  });

  app.addEventListener('input', (event) => {
    const key = event.target.dataset.config;
    if (!key || !draft) return;
    draft[key] = event.target.type === 'checkbox' ? event.target.checked : event.target.value;
  });
  app.addEventListener('change', (event) => {
    const key = event.target.dataset.config;
    if (key && draft) {
      draft[key] = event.target.type === 'checkbox' ? event.target.checked : event.target.value;
      if (key === 'figure') render();
    }
    if (event.target.matches('[data-address]')) loadAccess(event.target.value);
  });
  app.addEventListener('submit', async (event) => {
    if (event.target.id !== 'join-form') return;
    event.preventDefault();
    const form = new FormData(event.target);
    const button = event.target.querySelector('button[type="submit"]');
    if (button.disabled) return;
    button.disabled = true;
    const result = await send('player:join', { name: form.get('name'), count: Number(form.get('count')) });
    button.disabled = false;
    if (result?.token) {
      localStorage.setItem('bingo-player-token', result.token);
      toast('¡Ya estás dentro!');
    }
  });
  app.addEventListener('click', async (event) => {
    const target = event.target.closest('button');
    if (!target) return;
    if (target.hasAttribute('data-sound')) {
      await toggleSound();
    } else if (target.hasAttribute('data-voice')) {
      setVoiceEnabled(!voiceEnabled);
    } else if (target.hasAttribute('data-repeat')) {
      if (state?.current && !state.spin) voice.speak(state.current);
    } else if (target.hasAttribute('data-fullscreen')) {
      try {
        if (document.fullscreenElement) await document.exitFullscreen();
        else if (document.documentElement.requestFullscreen) await document.documentElement.requestFullscreen();
        else toast('Este navegador no permite pantalla completa.', true);
      } catch { toast('Este navegador no permite pantalla completa.', true); }
    } else if (target.hasAttribute('data-marker')) {
      markerStyle = target.dataset.marker;
      localStorage.setItem('bingo-marker-style', markerStyle);
      render();
    } else if (target.hasAttribute('data-custom')) {
      const index = Number(target.dataset.custom);
      draft.custom[index] = !draft.custom[index];
      render();
    } else if (target.hasAttribute('data-save-config')) {
      const result = await send('host:config', draft);
      if (result) toast('Configuración guardada.');
    } else if (target.hasAttribute('data-kick')) {
      if (!window.confirm(`¿Expulsar a ${target.dataset.playerName} de la sala?`)) return;
      const result = await send('host:kick', { playerId: target.dataset.kick });
      if (result) toast(`${result.name} salió de la sala.`);
    } else if (target.hasAttribute('data-action')) {
      const type = target.dataset.action;
      if (type === 'restart' && !window.confirm('¿Preparar una ronda nueva? Se generarán cartones nuevos.')) return;
      await send('host:action', { type });
    } else if (target.hasAttribute('data-decide')) {
      await send('host:decide', { claimId: target.dataset.claimId, decision: target.dataset.decide });
    } else if (target.hasAttribute('data-tab')) {
      selectedCard = Number(target.dataset.tab);
      render();
    } else if (target.hasAttribute('data-mark')) {
      await send('player:mark', { cardId: target.dataset.cardId, index: Number(target.dataset.mark) });
    } else if (target.hasAttribute('data-bingo')) {
      const result = await send('player:claim', { cardId: target.dataset.bingo, round: state.round, drawIndex: state.calledCount });
      if (result) toast('¡BINGO cantado! El anfitrión revisará tu cartón.');
    }
  });

  if (isHost) loadAccess();
  render();
})();
