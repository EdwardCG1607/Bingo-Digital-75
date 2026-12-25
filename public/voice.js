const columnNames = ['Be', 'I', 'Ene', 'Ge', 'O'];
const smallNumbers = [
  '', 'uno', 'dos', 'tres', 'cuatro', 'cinco', 'seis', 'siete', 'ocho', 'nueve',
  'diez', 'once', 'doce', 'trece', 'catorce', 'quince', 'dieciséis', 'diecisiete', 'dieciocho', 'diecinueve',
  'veinte', 'veintiuno', 'veintidós', 'veintitrés', 'veinticuatro', 'veinticinco', 'veintiséis',
  'veintisiete', 'veintiocho', 'veintinueve'
];
const tens = ['', '', '', 'treinta', 'cuarenta', 'cincuenta', 'sesenta', 'setenta'];

function spokenBall(number) {
  if (!Number.isInteger(number) || number < 1 || number > 75) throw new RangeError('Bola fuera de rango');
  const column = columnNames[Math.floor((number - 1) / 15)];
  const units = smallNumbers[number % 10];
  const words = smallNumbers[number] || tens[Math.floor(number / 10)] + (units ? ' y ' + units : '');
  return `${column}, ${words}.`;
}

class BingoVoice {
  constructor(browser, onError) {
    this.synth = browser.speechSynthesis;
    this.Utterance = browser.SpeechSynthesisUtterance;
    this.onError = onError;
    this.active = null;
    this.synth?.getVoices(); // Algunos navegadores cargan la lista de forma asíncrona.
  }

  stop() {
    if (!this.active) return;
    this.active = null;
    this.synth.cancel();
  }

  speak(number) {
    this.stop();
    if (!this.synth || !this.Utterance) {
      this.onError('Este navegador no admite voz.');
      return;
    }
    const voices = this.synth.getVoices().filter(v => /^es([-_]|$)/i.test(v.lang));
    const selected = voices.find(v => v.localService && v.default)
      || voices.find(v => v.localService) || voices[0];
    const speech = new this.Utterance(number ? spokenBall(number) : 'Voz activada.');
    speech.lang = selected?.lang || 'es-MX';
    if (selected) speech.voice = selected;
    speech.onend = () => {
      if (this.active === speech) this.active = null;
    };
    speech.onerror = () => {
      if (this.active !== speech) return;
      this.active = null;
      this.onError('No se pudo hablar. Comprueba que tu dispositivo tenga una voz en español.');
    };
    this.active = speech;
    try {
      this.synth.speak(speech);
    } catch {
      speech.onerror();
    }
  }
}

if (typeof module !== 'undefined') module.exports = { BingoVoice, spokenBall };
