// The certificate behind Housecall's https address. Let's Encrypt checks a DNS record, so nothing here has to be reachable from the internet.
import fs from 'node:fs';
import path from 'node:path';
import acme from 'acme-client';

const API = 'https://api.cloudflare.com/client/v4';

/** Gets a certificate for one name. put(host, value) adds the TXT record that proves it is ours, drop() removes it. */
export async function issue({ name, account, put, drop, directoryUrl = acme.directory.letsencrypt.production }) {
  const accountKey = account || String(await acme.crypto.createPrivateEcdsaKey());
  const [key, csr] = await acme.crypto.createCsr({ altNames: [name] }, await acme.crypto.createPrivateEcdsaKey('P-384'));
  const cert = await new acme.Client({ directoryUrl, accountKey }).auto({
    csr, termsOfServiceAgreed: true, challengePriority: ['dns-01'],
    challengeCreateFn: (a, c, value) => put(`_acme-challenge.${a.identifier.value}`, value),
    challengeRemoveFn: () => drop(),
  });
  return { name, account: accountKey, key: String(key), cert, ...dates(cert) };
}
function dates(cert) { const i = acme.crypto.readCertificateInfo(cert); return { from: i.notBefore.getTime(), until: i.notAfter.getTime() }; }
export const due = (h, now = Date.now()) => h.until - now < (h.until - h.from) / 3; // certificates keep getting shorter, so no fixed number of days

async function cloudflare(token, method, at, data) {
  let r; try { r = await fetch(API + at, { method, headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: data && JSON.stringify(data), signal: AbortSignal.timeout(20_000) }); } catch { throw Object.assign(new Error("Couldn't reach Cloudflare."), { code: 502 }); }
  const out = await r.json().catch(() => ({}));
  if (!r.ok || !out.success) throw Object.assign(new Error(`Cloudflare said no: ${out.errors?.[0]?.message || r.status}`), { code: 502 });
  return out.result;
}

/** The saved certificate, its first setup and its renewals. fresh() is called with each new one. */
export function keepCertificate(dir, fresh, get = issue) {
  const file = path.join(dir, 'home.json'), keyFile = path.join(dir, 'cloudflare.txt');
  let home = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : null, problem = '', running = null;
  const token = () => (fs.existsSync(keyFile) ? fs.readFileSync(keyFile, 'utf8').trim() : '');
  const bad = (message, code = 400) => Object.assign(new Error(message), { code });
  const looksRight = (t) => { if (!/^[\w-]{20,200}$/.test(t)) throw bad("That doesn't look like a Cloudflare key."); };
  async function make(t, name, zone, account) {
    let id;
    const got = await get({
      name, account,
      put: async (host, value) => { id = (await cloudflare(t, 'POST', `/zones/${zone}/dns_records`, { type: 'TXT', name: host, content: `"${value}"`, ttl: 60 })).id; },
      drop: () => id && cloudflare(t, 'DELETE', `/zones/${zone}/dns_records/${id}`),
    });
    home = { ...got, zone };
    fs.writeFileSync(`${file}.tmp`, JSON.stringify(home)); fs.renameSync(`${file}.tmp`, file);
    fresh(); console.log(`${new Date().toISOString()} new certificate until ${new Date(home.until).toISOString()}`);
  }
  async function renew() { const t = token(); if (home && t && due(home)) await make(t, home.name, home.zone, home.account); }
  const check = () => { running ??= renew().then(() => { problem = ''; }, (e) => { problem = e.message; console.error(new Date().toISOString(), 'certificate:', e.message); }).finally(() => { running = null; }); return running; };
  setTimeout(check, 60_000).unref(); setInterval(check, 12 * 3_600_000).unref();
  return {
    get name() { return home?.name; }, get tls() { return { key: home.key, cert: home.cert }; },
    status: () => (home ? { name: home.name, until: home.until, key: Boolean(token()), problem } : {}),
    /** First setup: finds the domain at Cloudflare, points the name at this PC, gets the certificate. */
    async setUp({ name, key, address }) {
      if (home) throw bad('A secure address is already set up.', 409);
      if (running) throw bad('Already working on it.', 409);
      if (name.length > 253 || !/^([a-z\d]([a-z\d-]{0,61}[a-z\d])?\.)+[a-z][a-z\d-]*[a-z\d]$/.test(name)) throw bad('Type a full name, like home.example.com.');
      looksRight(key);
      running = (async () => {
        let zone; for (let p = name.split('.'); !zone && p.length > 1; p = p.slice(1)) zone = (await cloudflare(key, 'GET', `/zones?name=${p.join('.')}`))[0]?.id;
        if (!zone) throw bad("That key can't see a domain with this name at Cloudflare.");
        const now = await cloudflare(key, 'GET', `/zones/${zone}/dns_records?name=${name}`), at = now.filter((r) => ['A', 'AAAA', 'CNAME'].includes(r.type));
        if (at.some((r) => r.type !== 'A' || r.content !== address)) throw bad(`${name} is already used for something else. Pick another name.`, 409);
        if (!at.length) await cloudflare(key, 'POST', `/zones/${zone}/dns_records`, { type: 'A', name, content: address, proxied: false, ttl: 300, comment: 'Housecall' });
        fs.writeFileSync(keyFile, key);
        await make(key, name, zone);
      })().finally(() => { running = null; });
      try { await running; } catch (e) { if (e.code >= 400) throw e; console.error(new Date().toISOString(), 'certificate:', e); throw bad(`Couldn't get the certificate. ${e.message}`, 502); }
    },
    async setKey(t) {
      looksRight(t);
      // adding and removing a record is the only sure way to know the key can do its job
      const r = await cloudflare(t, 'POST', `/zones/${home.zone}/dns_records`, { type: 'TXT', name: `_housecall-check.${home.name}`, content: '"checking the key"', ttl: 60 });
      await cloudflare(t, 'DELETE', `/zones/${home.zone}/dns_records/${r.id}`);
      fs.writeFileSync(keyFile, t); check();
    },
  };
}
