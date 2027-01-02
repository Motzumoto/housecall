// The part of Housecall that faces the network. Runs as its own Windows account with no special rights, before anyone signs in.
// It checks the password, serves the page, passes chat requests to server.js, and connects the phone to the screen host.
import http from 'node:http';
import https from 'node:https';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import dgram from 'node:dgram';
import { randomBytes, scryptSync, timingSafeEqual, createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { isHomeAddress, isLoopback, isTailscale, hostAllowed, httpCode, loginWait, afterFail } from './lib.js';
import { openScreen, closeScreen } from './rtc.js';
import { keepCertificate } from './cert.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.HOUSECALL_PORT || 8470);
const TLS = Number(process.env.HOUSECALL_TLS || 443);
const BACK = Number(process.env.HOUSECALL_BACK || PORT + 1);
const DATA = process.env.HOUSECALL_FRONT_DATA || path.join(process.env.ProgramData, 'Housecall', 'private');
const LINK = process.env.HOUSECALL_LINK || path.join(process.env.ProgramData, 'Housecall', 'link.txt');
const AUTH = path.join(DATA, 'auth.json');
const SESSION_MS = 30 * 86_400_000;
fs.mkdirSync(DATA, { recursive: true });
const link = fs.readFileSync(LINK, 'utf8').trim();

// ---------- sign-in ----------
let auth = fs.existsSync(AUTH) ? JSON.parse(fs.readFileSync(AUTH, 'utf8')) : null;
const fails = new Map();
const sha = (s) => createHash('sha256').update(s).digest('hex');
const hash = (password, salt) => scryptSync(password, Buffer.from(salt, 'hex'), 64);
function saveAuth(tries = 20) { try { fs.writeFileSync(`${AUTH}.tmp`, JSON.stringify(auth)); fs.renameSync(`${AUTH}.tmp`, AUTH); } catch (e) { if (tries) setTimeout(saveAuth, 250, tries - 1); else console.error('could not save sign-ins:', e.code); } }
function startSession(req, res) {
  const token = randomBytes(32).toString('hex'), now = Date.now();
  for (const [k, end] of Object.entries(auth.sessions)) if (end < now) delete auth.sessions[k];
  auth.sessions[sha(token)] = now + SESSION_MS;
  saveAuth();
  res.setHeader('Set-Cookie', `housecall=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${SESSION_MS / 1000}${req.socket.encrypted ? '; Secure' : ''}`);
}
function sessionKey(req) {
  const m = /(?:^|;\s*)housecall=([0-9a-f]{64})(?:;|$)/.exec(req.headers.cookie || '');
  return m && sha(m[1]);
}
const signedIn = (req) => Boolean(auth && auth.sessions[sessionKey(req)] > Date.now());

// ---------- Tailscale, off until someone turns it on ----------
const TAIL = path.join(DATA, 'tailscale.txt');
let tailscale = fs.existsSync(TAIL);
const far = new Set(); // connections that came in over it
const reachable = (a) => isHomeAddress(a) || (tailscale && isTailscale(a));
const tailAddress = () => Object.values(os.networkInterfaces()).flat().find((a) => a.family === 'IPv4' && isTailscale(a.address))?.address || '';
const tailStatus = () => { const at = tailAddress(); return { on: tailscale, address: at && `http://${at}:${PORT}` }; };
function setTailscale(on) {
  if (on) fs.writeFileSync(TAIL, 'on'); else fs.rmSync(TAIL, { force: true });
  tailscale = on;
  if (!on) { closeScreen(); setTimeout(() => { if (!tailscale) for (const s of far) s.destroy(); }, 500); } // half a second, so whoever turned it off gets the answer
}

// ---------- page ----------
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2', '.webmanifest': 'application/manifest+json' };
const FILES = new Map();
(function walk(dir, base) {
  for (const f of fs.readdirSync(dir, { withFileTypes: true })) {
    if (f.isDirectory()) walk(path.join(dir, f.name), `${base}${f.name}/`); else FILES.set(base + f.name, path.join(dir, f.name));
  }
})(path.join(HERE, 'public'), '/');
FILES.set('/', FILES.get('/index.html'));

const json = (res, code, body) => { res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(body)); };
// the address this PC uses on its network. Nothing is sent: connecting a UDP socket only picks the route.
const ownAddress = () => new Promise((yes) => { const s = dgram.createSocket('udp4'), end = (a) => { s.close(); yes(a); }; s.once('error', () => end('')); s.connect(53, '1.1.1.1', () => end(s.address().address)); });
const refuse = (code, message) => Object.assign(new Error(message), { code });
async function body(req) {
  let s = '';
  for await (const d of req) { s += d; if (s.length > 200_000) throw refuse(413, 'That is too long.'); }
  try { return Object(JSON.parse(s)); } catch { throw refuse(400, 'Bad request.'); }
}

const passing = new Set(); // { res, key }: what each sign-in has open, so signing it out also ends what it was watching
function passOn(req, res) {
  const one = { res, key: sessionKey(req) }; passing.add(one);
  const headers = { ...req.headers, 'x-housecall': link }; delete headers.cookie;
  const out = http.request({ host: '127.0.0.1', port: BACK, path: req.url, method: req.method, headers }, (r) => { res.writeHead(r.statusCode, r.headers); r.pipe(res); });
  out.on('error', () => { if (!res.headersSent) json(res, 503, { error: "Chats and files start once someone signs in to Windows. You can do that from Screen.", away: true }); else res.destroy(); });
  res.on('close', () => { passing.delete(one); out.destroy(); });
  req.pipe(out);
}

async function handle(req, res) {
  const url = new URL(req.url, 'http://x'), from = req.socket.remoteAddress, post = req.method === 'POST', safe = Boolean(req.socket.encrypted);
  res.setHeader('Content-Security-Policy', "default-src 'self'; img-src 'self' blob:; media-src 'self' blob: mediastream:; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  // stops other websites from reaching this page through the visitor's browser
  const here = safe ? req.headers.host === home.name + (TLS === 443 ? '' : `:${TLS}`) : hostAllowed(req.headers.host, PORT, os.hostname(), tailscale);
  if (!here) return json(res, 403, { error: 'Open Housecall by its address on your home network.' });
  if (req.method !== 'GET' && req.headers.origin !== `http${safe ? 's' : ''}://${req.headers.host}`) return json(res, 403, { error: 'Blocked.' });
  if (req.method === 'GET' && FILES.has(url.pathname)) {
    const f = FILES.get(url.pathname);
    res.writeHead(200, { 'Content-Type': TYPES[path.extname(f)] || 'application/octet-stream', 'Cache-Control': f.endsWith('.woff2') ? 'max-age=31536000' : 'no-cache' });
    return fs.createReadStream(f).pipe(res);
  }
  const canSetUp = !auth && isLoopback(from);
  if (url.pathname === '/api/me') return json(res, 200, { signedIn: signedIn(req), needsSetup: !auth, canSetUp, ...(signedIn(req) && { others: Object.entries(auth.sessions).filter(([k, end]) => end > Date.now() && k !== sessionKey(req)).length }) });
  if (url.pathname === '/api/setup' && post) {
    if (!canSetUp) return json(res, 403, { error: 'Choose the password on the PC itself.' });
    const { password } = await body(req);
    if (typeof password !== 'string' || password.length < 10) return json(res, 400, { error: 'Use at least 10 characters.' });
    const salt = randomBytes(16).toString('hex');
    auth = { salt, hash: hash(password, salt).toString('hex'), sessions: {} };
    startSession(req, res);
    return json(res, 200, {});
  }
  if (url.pathname === '/api/login' && post) {
    const { password } = await body(req);
    // nothing below waits, so tries sent side by side are still counted one by one
    const now = Date.now(), wait = loginWait(fails.get(from), now);
    if (wait > 0) return json(res, 429, { error: `Too many tries. Wait ${Math.ceil(wait / 60_000)} min.` });
    if (!auth || typeof password !== 'string' || !timingSafeEqual(hash(password, auth.salt), Buffer.from(auth.hash, 'hex'))) {
      fails.set(from, afterFail(fails.get(from), now));
      if (fails.size > 1000) for (const [k, v] of fails) if (loginWait(v, now) === 0 && v.n === 0) fails.delete(k); // keep the map from growing without bound
      return json(res, 401, { error: 'That password is not right.' });
    }
    fails.delete(from);
    startSession(req, res);
    return json(res, 200, {});
  }
  if (!signedIn(req)) return json(res, 401, { error: 'Sign in first.' });
  if (url.pathname === '/api/logout' && post) { // this device, or every other one
    const mine = sessionKey(req), others = (await body(req)).others === true, out = Object.keys(auth.sessions).filter((k) => (k !== mine) === others);
    for (const k of out) delete auth.sessions[k];
    saveAuth(); closeScreen();
    for (const p of passing) if (out.includes(p.key)) p.res.destroy();
    return json(res, 200, {});
  }
  if (url.pathname === '/api/tailscale' && !post) return json(res, 200, tailStatus());
  if (url.pathname === '/api/tailscale' && post) {
    const { on } = await body(req); if (typeof on !== 'boolean') throw refuse(400, 'Bad request.');
    setTailscale(on);
    return json(res, 200, tailStatus());
  }
  if (url.pathname === '/api/home' && !post) return json(res, 200, { ...home.status(), safe, canSetUp: isLoopback(from), keySafe: safe || isLoopback(from) || isTailscale(from) });
  if (url.pathname === '/api/home/setup' && post) {
    if (!isLoopback(from)) return json(res, 403, { error: `Set this up on the PC itself, at http://localhost:${PORT}, so the key isn't sent in the open.` });
    const b = await body(req), address = await ownAddress();
    if (isLoopback(address) || !isHomeAddress(address)) return json(res, 409, { error: "This PC isn't on a home network right now." });
    await home.setUp({ name: String(b.name || '').trim().toLowerCase(), key: String(b.key || '').trim(), address });
    return json(res, 200, { ...home.status(), safe });
  }
  if (url.pathname === '/api/home/key' && post) {
    if (!home.name || !(safe || isLoopback(from))) return json(res, 400, { error: `Open Housecall at its https address first, so the key isn't sent in the open.` });
    await home.setKey(String((await body(req)).key || '').trim());
    return json(res, 200, { ...home.status(), safe });
  }
  if (url.pathname === '/api/screen/open' && post) return json(res, 200, await openScreen(reachable));
  if (url.pathname === '/api/screen/answer' && post) { const { id, sdp } = await body(req); return json(res, 200, { ok: closeScreen.answer(id, String(sdp)) }); }
  if (['/api/ai/key', '/api/ai/server'].includes(url.pathname) && post && !(safe || isLoopback(from) || isTailscale(from))) return json(res, 403, { error: `Add the key on the PC itself, at http://localhost:${PORT}, or over https, so it isn't sent in the open.` });
  if (url.pathname.startsWith('/api/')) return passOn(req, res);
  return json(res, 404, { error: 'Not found.' });
}

const answer = (req, res) => {
  handle(req, res).catch((e) => {
    const code = httpCode(e); if (!code) console.error(new Date().toISOString(), e);
    if (!res.headersSent) json(res, code || 500, { error: code ? e.message : 'Something broke on the PC.' });
  });
};
function serve(server, port) {
  server.requestTimeout = 0; // large uploads over a phone connection take a while
  // Hamachi, the internet, and Tailscale while it is off are dropped before they can say anything.
  // A Tailscale address only counts when it also arrived on this PC's own Tailscale address.
  server.on('connection', (sock) => {
    if (isHomeAddress(sock.remoteAddress)) return;
    if (!tailscale || !isTailscale(sock.remoteAddress) || !isTailscale(sock.localAddress)) return sock.destroy();
    far.add(sock); sock.on('close', () => far.delete(sock));
  });
  server.listen(port, '0.0.0.0', () => console.log(`${new Date().toISOString()} Housecall on port ${port}`));
  return server;
}
serve(http.createServer(answer), PORT);
let secure = null;
const home = keepCertificate(DATA, startSecure);
function startSecure() {
  if (secure) return secure.setSecureContext(home.tls);
  secure = serve(https.createServer(home.tls, answer), TLS);
  secure.on('error', (e) => console.error(new Date().toISOString(), 'https:', e.message)); // the plain address keeps working
}
if (home.name) startSecure();
