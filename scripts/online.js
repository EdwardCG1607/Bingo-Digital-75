const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { Readable } = require('node:stream');
const { pipeline } = require('node:stream/promises');
const QRCode = require('qrcode');

const root = path.join(__dirname, '..');
const port = Number(process.env.PORT) || 3000;
const origin = `http://127.0.0.1:${port}`;
const stateFile = path.join(root, 'public', 'online.json');
const binaryName = process.platform === 'win32' ? 'cloudflared.exe' : 'cloudflared';
const binaryPath = path.join(root, '.tools', binaryName);
const release = 'https://github.com/cloudflare/cloudflared/releases/latest/download/';
const asset = process.platform === 'win32' && process.arch === 'x64' ? 'cloudflared-windows-amd64.exe'
  : process.platform === 'linux' && process.arch === 'x64' ? 'cloudflared-linux-amd64'
  : process.platform === 'linux' && process.arch === 'arm64' ? 'cloudflared-linux-arm64'
  : null;

let serverProcess = null;
let tunnelProcess = null;
let heartbeat = null;
let stopping = false;
let writeQueue = Promise.resolve();

function publish(data) {
  // A Windows file lock must not leave all later heartbeats chained to a rejection.
  const pending = writeQueue.then(async () => {
    const temporary = `${stateFile}.tmp`;
    await fsp.writeFile(temporary, JSON.stringify(data), 'utf8');
    for (let attempt = 0; ; attempt++) {
      try {
        await fsp.rename(temporary, stateFile);
        return;
      } catch (error) {
        if (attempt >= 4 || !['EPERM', 'EBUSY', 'EACCES'].includes(error.code)) throw error;
        await new Promise(resolve => setTimeout(resolve, 100 * (attempt + 1)));
      }
    }
  });
  writeQueue = pending.catch(() => {});
  return pending;
}

async function serverReady() {
  try {
    const response = await fetch(`${origin}/api/access`, { signal: AbortSignal.timeout(1500) });
    if (!response.ok) return false;
    const data = await response.json();
    return typeof data.playerUrl === 'string' && data.playerUrl.endsWith('/play');
  } catch { return false; }
}

async function ensureServer() {
  if (await serverReady()) {
    console.log(`Bingo ya está activo en ${origin}. Se conservará la partida actual.`);
    return;
  }
  console.log('Iniciando Bingo local...');
  serverProcess = spawn(process.execPath, [path.join(root, 'server', 'index.js')], {
    cwd: root, env: { ...process.env, PORT: String(port) }, stdio: 'inherit', windowsHide: true
  });
  for (let attempt = 0; attempt < 50; attempt++) {
    if (await serverReady()) return;
    if (serverProcess.exitCode !== null) break;
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  throw new Error(`No se pudo iniciar Bingo en el puerto ${port}.`);
}

async function findCloudflared() {
  if (fs.existsSync(binaryPath)) return binaryPath;
  if (!asset) throw new Error('Instala cloudflared y agrégalo a PATH en este sistema.');
  await fsp.mkdir(path.dirname(binaryPath), { recursive: true });
  const temporary = `${binaryPath}.download`;
  console.log('Descargando cloudflared desde Cloudflare (solo la primera vez)...');
  try {
    const response = await fetch(release + asset, { signal: AbortSignal.timeout(120000) });
    if (!response.ok || !response.body) throw new Error(`Descarga HTTP ${response.status}`);
    await pipeline(Readable.fromWeb(response.body), fs.createWriteStream(temporary));
    await fsp.rename(temporary, binaryPath);
    if (process.platform !== 'win32') await fsp.chmod(binaryPath, 0o755);
  } catch (error) {
    await fsp.rm(temporary, { force: true });
    throw new Error(`No se pudo descargar cloudflared: ${error.message}`);
  }
  return binaryPath;
}

async function startTunnel(binary) {
  console.log('Creando enlace temporal público...');
  tunnelProcess = spawn(binary, ['tunnel', '--url', origin], {
    cwd: root, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true
  });
  return new Promise((resolve, reject) => {
    let output = '';
    let found = false;
    const timeout = setTimeout(() => reject(new Error('El túnel no entregó una dirección en 90 segundos.')), 90000);
    const receive = (data) => {
      const message = data.toString();
      output = (output + message).slice(-12000);
      const match = output.match(/https:\/\/[a-z0-9-]+\.trycloudflare\.com/i);
      if (match && !found) {
        found = true;
        clearTimeout(timeout);
        resolve(match[0]);
      }
    };
    tunnelProcess.stdout.on('data', receive);
    tunnelProcess.stderr.on('data', receive);
    tunnelProcess.on('error', (error) => { clearTimeout(timeout); reject(error); });
    tunnelProcess.on('exit', (code) => {
      clearTimeout(timeout);
      if (!found) reject(new Error(`cloudflared terminó (${code}). ${output.slice(-700)}`));
      if (!stopping && found) stop(1);
    });
  });
}

async function stop(code = 0) {
  if (stopping) return;
  stopping = true;
  clearInterval(heartbeat);
  try { await publish({ active: false, updatedAt: Date.now() }); } catch {}
  tunnelProcess?.kill();
  serverProcess?.kill();
  process.exit(code);
}

process.once('SIGINT', () => stop());
process.once('SIGTERM', () => stop());

(async () => {
  try {
    await ensureServer();
    const binary = await findCloudflared();
    const publicUrl = await startTunnel(binary);
    const playerUrl = `${publicUrl}/play`;
    const qr = await QRCode.toDataURL(playerUrl, {
      errorCorrectionLevel: 'M', margin: 1, width: 280,
      color: { dark: '#102421ff', light: '#ffffffff' }
    });
    const onlineState = { active: true, port, playerUrl, qr };
    await publish({ ...onlineState, updatedAt: Date.now() });
    heartbeat = setInterval(() => publish({ ...onlineState, updatedAt: Date.now() }).catch(console.error), 10000);
    console.log(`\nBINGO ONLINE: ${playerUrl}`);
    console.log('Comparte el enlace o el QR de la pantalla del anfitrión.');
    console.log('Mantén esta ventana abierta. Ctrl+C apaga el enlace público.\n');
  } catch (error) {
    console.error(error.message);
    await stop(1);
  }
})();
