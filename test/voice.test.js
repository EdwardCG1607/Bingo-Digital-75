const test = require('node:test');
const assert = require('node:assert/strict');
const { BingoVoice, spokenBall } = require('../public/voice');

test('las 75 bolas se cantan en español y cambian de letra cada 15 números', () => {
  const names = ['Be', 'I', 'Ene', 'Ge', 'O'];
  const readings = Array.from({ length: 75 }, (_, index) => spokenBall(index + 1));
  assert.equal(new Set(readings).size, 75);
  for (const [index, reading] of readings.entries()) {
    assert.equal(reading.split(',')[0], names[Math.floor(index / 15)]);
    assert.match(reading, /^[A-Za-z]+, [a-záéíóú]+( y [a-z]+)?\.$/);
  }
  for (const [n, expected] of [
    [1, 'Be, uno.'], [12, 'Be, doce.'], [15, 'Be, quince.'], [16, 'I, dieciséis.'],
    [22, 'I, veintidós.'], [30, 'I, treinta.'], [31, 'Ene, treinta y uno.'],
    [45, 'Ene, cuarenta y cinco.'], [46, 'Ge, cuarenta y seis.'], [60, 'Ge, sesenta.'],
    [61, 'O, sesenta y uno.'], [75, 'O, setenta y cinco.']
  ]) assert.equal(spokenBall(n), expected);
  for (const n of [0, -1, 76, 1.5, null]) assert.throws(() => spokenBall(n), RangeError);
});

test('la voz prefiere español local y cancela lecturas anteriores sin desactivar la siguiente', () => {
  const events = [];
  const voices = [];
  const browser = {
    speechSynthesis: {
      getVoices: () => voices,
      speak: speech => events.push(speech),
      cancel: () => events.push('cancel')
    },
    SpeechSynthesisUtterance: class { constructor(text) { this.text = text; } }
  };
  const caller = new BingoVoice(browser, assert.fail);
  voices.push({ lang: 'en-US', localService: true, default: true },
    { lang: 'es-ES', localService: false }, { lang: 'es-MX', localService: true });
  caller.speak(12);
  caller.speak(75);
  assert.equal(events[0].voice, voices[2]);
  assert.equal(events[1], 'cancel');
  assert.equal(events[2].text, 'O, setenta y cinco.');
  events[0].onerror();
  events[0].onend();
  caller.stop();
  caller.stop();
  assert.equal(events[3], 'cancel');
  assert.equal(events.length, 4);
});

test('avisa si el navegador no admite síntesis de voz', () => {
  let message;
  new BingoVoice({}, error => { message = error; }).speak(12);
  assert.match(message, /no admite voz/);
});
