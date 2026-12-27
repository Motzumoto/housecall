// node test.js
import assert from 'node:assert/strict';
import { isHomeAddress, isLoopback, isTailscale, hostAllowed, toolItem } from './lib.js';
import { md } from './public/md.js';

for (const a of ['127.0.0.1', '::1', '::ffff:192.168.1.7', '10.8.0.2', '172.16.0.1', '172.31.9.9']) assert(isHomeAddress(a), a);
for (const a of ['100.64.0.1', '25.1.2.3', '8.8.8.8', '172.32.0.1', '192.169.0.1', 'fe80::1', undefined]) assert(!isHomeAddress(a), a);
assert(!isLoopback('192.168.1.20'));
assert(hostAllowed('192.168.1.20:8470', 8470, 'PC') && hostAllowed('localhost:8470', 8470, 'PC') && hostAllowed('pc.local:8470', 8470, 'PC'));
assert(!hostAllowed('evil.com:8470', 8470, 'PC') && !hostAllowed('192.168.1.20.evil.com:8470', 8470, 'PC') && !hostAllowed(undefined, 8470, 'PC'));

for (const a of ['100.64.0.1', '100.127.255.254', '::ffff:100.101.2.3']) assert(isTailscale(a), a);
for (const a of ['100.63.0.1', '100.128.0.1', '10.0.0.1', '100.64.0.1.evil.com', undefined]) assert(!isTailscale(a), a);
for (const h of ['100.101.2.3:8470', 'my-pc.tail1234.ts.net:8470']) assert(hostAllowed(h, 8470, 'PC', true) && !hostAllowed(h, 8470, 'PC'), h); // only while it is on
assert(!hostAllowed('my-pc.tail1234.ts.net.evil.com:8470', 8470, 'PC', true) && !hostAllowed('evil.com:8470', 8470, 'PC', true));

assert.equal(toolItem({ id: '1', name: 'Read', input: { file_path: 'C:\\a\\b.txt' } }).label, 'Read b.txt');
assert.equal(toolItem({ id: '1', name: 'Bash', input: { command: 'ls', description: 'List files' } }).label, 'List files');

assert(!/<(script|img)/.test(md('<script>x</script> <img onerror=1> `<script>`')));
assert(!md('[x](javascript:alert(1))').includes('<a'));
assert(!/href="[^"]*"[^>]*onx/.test(md('[x](https://a.b/"onx=1)')));
assert.equal(md('**a** and *b* `c*d*`'), '<p><strong>a</strong> and <em>b</em> <code>c*d*</code></p>');
assert.equal(md('- a\n  - b\n- c'), '<ul><li>a<ul><li>b</li></ul></li><li>c</li></ul>');
assert(md('1. a\n\n2. b').startsWith('<ol><li>a</li><li>b'));
assert(md('|a|b|\n|-|-|\n|1|2|').includes('<td>2</td>'));
assert(md('```js\na<b').includes('a&#60;b')); // still streaming, fence not closed
assert(md('snake_case_name 2*3*4').includes('snake_case_name 2*3*4'));

const { readEntry } = await import('./lib.js');
const user = (content, more) => readEntry({ type: 'user', message: { content }, ...more });
assert.deepEqual(user('hi <system-reminder>secret</system-reminder>'), [{ r: 'u', t: 'hi' }]);
assert.deepEqual(user('x', { isMeta: true }), []);
assert.deepEqual(user('raw', { isMeta: true, origin: { kind: 'peer', name: 'Bob', body: 'yo' } }), [{ r: 'peer', from: 'Bob', t: 'yo' }]);
assert.deepEqual(user('<command-name>/goal</command-name><command-args>win</command-args>'), [{ r: 'u', t: '/goal win' }]);
assert.equal(readEntry({ type: 'assistant', isSidechain: true, message: { content: 'x' } }).length, 0);

const { changes, lastWords } = await import('./lib.js');
{
  const seen = new Map(), at = (now, status, more) => changes(seen, [{ id: 'a', busy: status === 'busy', asking: status === 'waiting', status, ...more }], now).map((x) => x.needs);
  assert.deepEqual(at(0, 'idle'), []); // already idle when first seen
  assert.deepEqual([at(1, 'busy'), at(2, 'idle'), at(3000, 'busy'), at(4000, 'idle'), at(9000, 'idle')].flat(), []); // short pauses
  assert.deepEqual([at(12_001, 'idle'), at(30_000, 'idle')].flat(), [false]); // finished, told once
  assert.deepEqual([at(31_000, 'waiting'), at(33_000, 'waiting'), at(40_000, 'waiting')].flat(), [true]);
  assert.deepEqual([at(41_000, 'busy'), at(42_000, 'shell'), at(99_000, 'shell')].flat(), []);
}
assert.equal(lastWords([{ r: 'a', t: '**Done!** See [it](https://x.y).\n\n```\ncode\n```' }]), 'Done! See it.');
assert.equal(lastWords([{ r: 'a', t: 'x' }, { r: 'note', t: 'Stopped.' }]), '');
assert.equal(lastWords([{ r: 't', label: 'Tea or coffee?' }], true), 'Tea or coffee?');
const { due } = await import('./cert.js');
assert(!due({ from: 0, until: 90 }, 59) && due({ from: 0, until: 90 }, 61));
{
  const seen = new Map(), a = { id: 'a', agent: true, busy: true }, go = (now, ...all) => changes(seen, all, now).map((x) => Boolean(x.closed));
  assert.deepEqual([go(0, a), go(1000), go(2000, { ...a, busy: false }), go(10_001, { ...a, busy: false })].flat(), [false]); // blinked out for one look, then finished
  assert.deepEqual([go(20_000, a), go(21_000), go(31_000), go(40_000)].flat(), [true]); // closed mid-work
}
const { httpCode } = await import('./lib.js');
assert.deepEqual([httpCode({ code: 413 }), httpCode({ code: 23 }), httpCode({ code: 'ENOENT' }), httpCode({})], [413, 0, 0, 0]);
{
  // first https setup, with Cloudflare and Let's Encrypt played by stand-ins
  const { keepCertificate } = await import('./cert.js'), fs = await import('node:fs'), os = await import('node:os'), path = await import('node:path');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'housecall-')), real = globalThis.fetch, calls = []; let taken = [], fresh = 0;
  globalThis.fetch = async (url, { method, body }) => {
    const at = url.replace(/.*client\/v4/, ''), b = body && JSON.parse(body); calls.push(`${method} ${at}${b ? ` ${b.type} ${b.name} ${b.content}` : ''}`);
    return Response.json({ success: true, result: at.startsWith('/zones?') ? (at.endsWith('=example.com') ? [{ id: 'z' }] : []) : method === 'GET' ? taken : { id: 'r' } });
  };
  const issue = async ({ name, put, drop }) => { await put(`_acme-challenge.${name}`, 'v'); await drop(); return { name, account: 'a', key: 'k', cert: 'c', from: 0, until: 8e15 }; };
  const home = keepCertificate(dir, () => { fresh++; }, issue), key = 'x'.repeat(40), go = (name, k = key) => home.setUp({ name, key: k, address: '192.168.1.20' });
  try {
    assert.deepEqual(home.status(), {});
    await assert.rejects(go('nope'), { code: 400 }); await assert.rejects(go('home.example.com', 'short'), { code: 400 }); await assert.rejects(go('home.other.org'), { code: 400 });
    taken = [{ type: 'A', content: '203.0.113.9' }]; await assert.rejects(go('home.example.com'), { code: 409 }); // never takes over a name in use
    assert(!calls.some((c) => c.startsWith('POST')) && !fs.existsSync(path.join(dir, 'cloudflare.txt')));
    taken = []; await go('home.example.com');
    assert(calls.includes('POST /zones/z/dns_records A home.example.com 192.168.1.20') && calls.at(-1) === 'DELETE /zones/z/dns_records/r');
    assert.equal(fresh, 1); assert.equal(home.status().name, 'home.example.com'); assert(home.status().key);
    await assert.rejects(go('two.example.com'), { code: 409 });
    assert.equal(keepCertificate(dir, () => {}, issue).name, 'home.example.com'); // still there after a restart
  } finally { globalThis.fetch = real; fs.rmSync(dir, { recursive: true, force: true }); }
}
console.log('ok');
