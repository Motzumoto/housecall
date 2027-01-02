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
assert(md('https://example.com/a').includes('>example.com/a</a>'));
{ const u = `https://example.com/${'long/'.repeat(20)}end`, h = md(u); assert(h.includes(`href="${u}"`) && h.includes('…') && !h.includes(`>${u}`)); } // shortened to read, whole to follow
assert(md('snake_case_name 2*3*4').includes('snake_case_name 2*3*4'));

{ // picture files a text names
  const { findPictures, whole } = await import('./public/pics.js'), f = (t) => findPictures(t);
  assert.deepEqual(f('See `C:\\a\\b c.png` and D:/x/y.JPEG.'), ['C:\\a\\b c.png', 'D:/x/y.JPEG']);
  assert.deepEqual(f('Files I attached, saved on this PC:\nC:\\up\\1\\IMG_1.png\nC:\\up\\2\\IMG_2.webp\nC:\\up\\1\\IMG_1.png'), ['C:\\up\\1\\IMG_1.png', 'C:\\up\\2\\IMG_2.webp']);
  assert.deepEqual(f('C:\\v2.1 final.gif'), ['C:\\v2.1 final.gif']);
  for (const t of ['\\\\server\\share\\a.png', '//server/share/a.png', '\\\\?\\C:\\a.png', '\\\\?\\UNC\\server\\a.png', 'https://x.test/a.png', 'file:///C:/a.png', 'a.png', '.\\a.png', 'C:a.png',
    'C:\\a.png.exe', 'C:\\a.pngx', 'C:\\a.svg', 'C:\\a\\n.txt and chart.png', '```\nC:\\a.png\n```', '~~~\nC:\\a.png']) assert.deepEqual(f(t), [], t);
  assert.deepEqual(f('<img src=x onerror=1> C:\\<b>.png "C:\\q.png"'), ['C:\\q.png']);
  const b = (s) => Uint8Array.from(s, (c) => c.charCodeAt(0));
  assert(whole(b('\x89PNG....IEND....')) && !whole(b('\x89PNG....IDAT....')) && whole(b('\xff\xd8..\xff\xd9')) && !whole(b('\xff\xd8....')) && whole(b('GIF89a..;')) && whole(b('RIFF\x04\x00\x00\x00WEBP')) && !whole(b('RIFF\x40\x00\x00\x00WEBP')));
}
{ // the number on the app icon
  const { unread } = await import('./lib.js'), looked = { since: 100, at: { seen: 500, asked: 500 } };
  const row = (id, more) => ({ id, updated: 200, busy: false, asking: false, ...more });
  assert.equal(unread([row('new'), row('old', { updated: 50 }), row('seen'), row('seen', { updated: 600 }), row('busy', { busy: true }), row('shell', { status: 'shell' })], looked), 2);
  assert.equal(unread([row('ask', { asking: true, busy: true }), row('asked', { asking: true, busy: true, askedAt: 900 }), row('asked', { asking: true }), row('fresh', { began: 199 }), row('worked', { updated: 9000, began: 100 })], looked), 3);
  assert.equal(unread([row('a'), row('b')], looked, ['a']), 1);
}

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
{ // pictures a tool gave back are found in a long transcript, from the end
  const { resultOf } = await import('./lib.js'), { pictureOf } = await import('./agents.js'), fs = await import('node:fs'), os = await import('node:os'), dir = fs.mkdtempSync(`${os.tmpdir()}\\hc-pic-`), pic = (t) => ({ type: 'image', source: { type: 'base64', media_type: 'image/png', data: Buffer.from(t).toString('base64') } });
  assert.deepEqual(resultOf({ content: [{ type: 'text', text: 'hi' }, pic('a'), pic('b')] }), { ok: true, out: 'hi', pics: 2 }); assert.deepEqual(resultOf({ content: 'no', is_error: true }), { ok: false, out: 'no' });
  const line = (id, ...content) => JSON.stringify({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: id, content }] } }), filler = JSON.stringify({ x: 'y'.repeat(5_000_000) }), file = `${dir}\\t.jsonl`;
  fs.writeFileSync(file, [line('toolu_1', pic('first')), filler, line('toolu_2', { type: 'text', text: 'z'.repeat(6_000_000) }, pic('second'), pic('third')), filler, '{"note":"\\"tool_use_id\\":\\"toolu_1\\"","tool_use_id":"toolu_1"}', '{"half'].join('\n'));
  const get = async (id, n = 0) => (await pictureOf(file, id, n))?.data.toString(); assert.deepEqual([await get('toolu_1'), await get('toolu_2'), await get('toolu_2', 1), await get('toolu_2', 2), await get('toolu_9'), await get('../x')], ['first', 'second', 'third', undefined, undefined, undefined]);
  fs.rmSync(dir, { recursive: true, force: true });
}
{ // file changes, shown as lines
  const { changeLines, around, askItem } = await import('./lib.js'), f = 'C:/a.js';
  assert.equal(changeLines({ file_path: f, old_string: 'a\nb\nc', new_string: 'a\nX\nY\nc' }), `${f}\n a\n-b\n+X\n+Y\n c`);
  assert.equal(changeLines({ file_path: f, old_string: 'x\nx', new_string: 'x', replace_all: true }), `${f}, everywhere in the file\n x\n-x`); // a repeated line is counted once
  assert.equal(changeLines({ file_path: f, content: 'one\ntwo' }), `${f}\n+one\n+two`);
  assert.equal(changeLines({ file_path: f, old_string: 'a\nsame\nb', new_string: 'A\nsame\nB\nc' }), `${f}\n-a\n+A\n same\n-b\n+B\n+c`); // what stays in between is not shown as changed
  { const lines = (sign, d) => d.split('\n').slice(1).filter((l) => l[0] !== sign).map((l) => l.slice(1)).join('\n'), was = 'q\n'.repeat(1500) + 'end', now = 'r\nq\n'.repeat(900); for (const [x, y] of [[was, now], ['a\nb\na\nc', 'c\na\nb'], ['', 'x'], ['x\n', 'x']]) { const d = changeLines({ file_path: f, old_string: x, new_string: y }); assert(lines('+', d) === x && lines('-', d) === y); } } // both sides can be read back whole
  assert(askItem('1', { tool_name: 'Edit', input: { file_path: f, old_string: 'a', new_string: 'b' } }).title === 'Edit a.js' && toolItem({ id: '1', name: 'Edit', input: { file_path: f } }).label === 'Edited a.js');
  for (const x of [{ file_path: f }, { file_path: f, content: '' }, { file_path: f, old_string: 'a', new_string: 'b', extra: 1 }, { file_path: f, content: 'a', new_string: 'b' }, { old_string: 'a', new_string: 'b' }]) assert.equal(changeLines(x), null, JSON.stringify(x)); // shown whole instead
  const odd = askItem('1', { tool_name: 'Edit', input: { file_path: f, old_string: 'a', new_string: 'b', extra: 'boo' } }), big = askItem('1', { tool_name: 'Write', input: { file_path: f, content: 'y\n'.repeat(9000) } });
  assert(!odd.diff && odd.detail.includes('boo') && big.diff && big.detail.length > 18_000); // an approval never leaves anything out
  assert(!askItem('1', { tool_name: 'mcp__x__y', input: { file_path: f, content: 'a' } }).diff);
  assert.equal(around('Hello there', 'there'), 'Hello there'); assert(around(`${'a '.repeat(60)}needle in here`, 'needle').startsWith('…') && around(`${'a '.repeat(60)}needle in here`, 'needle').includes('needle in here'));
}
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
const { afterFail, loginWait } = await import('./lib.js');
{
  const T = 1_000_000;
  let f;
  for (let i = 0; i < 4; i++) { f = afterFail(f, T); assert.equal(loginWait(f, T), 0); } // first four are free
  f = afterFail(f, T);
  assert.equal(loginWait(f, T), 5 * 60_000); // fifth locks for 5 min
  assert.equal(loginWait(f, T + 5 * 60_000), 0); // and clears when the time is up
  for (let i = 0; i < 5; i++) f = afterFail(f, T); // next lockout waits twice as long
  assert.equal(loginWait(f, T), 10 * 60_000);
  for (let r = 0; r < 20; r++) for (let i = 0; i < 5; i++) f = afterFail(f, T);
  assert.equal(loginWait(f, T), 60 * 60_000); // capped at an hour
}
{ // a swarm's helpers, from what Claude Code reports
  const { teamEvent, swarmNote } = await import('./lib.js'), team = [], sys = (subtype, more) => teamEvent(team, { type: 'system', subtype, task_id: 'a1', run_id: '2', ...more }, 1000);
  assert.equal(sys('task_started', { task_type: 'local_bash' }), ''); assert.equal(team.length, 0); // a command is not a helper
  assert.equal(sys('task_started', { task_type: 'local_agent', description: 'Docs check' }), 'state');
  assert.equal(sys('task_progress', { description: 'Reading a.js', usage: { total_tokens: 500, tool_uses: 2 } }), 'progress');
  assert.deepEqual([team[0].name, team[0].state, team[0].now, team[0].tokens, team[0].steps], ['Docs check', 'busy', 'Reading a.js', 500, 2]);
  assert.equal(sys('task_notification', { status: 'completed', run_id: '1' }), ''); assert.equal(team[0].state, 'busy'); // word from an earlier run
  assert.equal(sys('task_notification', { status: 'completed', summary: 'All good.' }), 'state'); assert.deepEqual([team[0].state, team[0].report, team[0].ended], ['done', 'All good.', 1000]);
  assert.equal(sys('task_progress', { description: 'late' }), ''); assert.equal(team[0].now, '');
  sys('task_started', { task_type: 'local_agent', description: 'Woken', run_id: '3' }); assert.deepEqual([team.length, team[0].name, team[0].state], [1, 'Docs check', 'busy']); // a message wakes the same helper
  sys('task_notification', { status: 'stopped', run_id: '3' }); assert.equal(team[0].state, 'stopped');
  assert(swarmNote({ size: 4, model: 'haiku' }).includes('more than 4') && swarmNote({ size: 4, model: 'haiku' }).includes('model "haiku"') && !swarmNote({ size: 4, model: 'default' }).includes('default'));
  { const auto = swarmNote({ size: 8, auto: true, model: 'match' }); assert(auto.includes('how many helpers the job deserves') && auto.includes('"opus" for hard') && !auto.includes('model "match"') && !swarmNote({ size: 4, model: 'haiku' }).includes('how hard')); }
  assert.equal(toolItem({ id: '1', name: 'Agent', input: { description: 'Docs', prompt: 'x', model: 'opus' } }).model, 'opus');
  const line = { type: 'user', isSidechain: true, message: { content: 'the brief' } }; assert.deepEqual([readEntry(line).length, readEntry(line, true)[0].t], [0, 'the brief']);
}
{ // a chat's claude goes on without Housecall, and nothing it said is missed or heard twice. node plays claude here
  const { startKeeper, reach } = await import('./keeper.js'), fs = await import('node:fs'), os = await import('node:os'), dir = fs.mkdtempSync(`${os.tmpdir()}\\hc-keep-`), sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const play = "let n = 0; setInterval(() => console.log(JSON.stringify({ n: ++n })), 60); process.stdin.on('data', (d) => { for (const l of String(d).trim().split('\\n')) { if (l.includes('bye')) { console.error('went home'); process.exit(3); } console.log(JSON.stringify({ heard: l, secret: process.env.HOUSECALL_KEEP || null })); } });";
  const at = { pipe: `housecall-test-${process.pid}`, key: 'k'.repeat(64) }, got = []; let ended = null, last = 0;
  const on = { line: (n, l) => { last = n; got.push([n, JSON.parse(l)]); }, gone: (why) => { ended = why; } }, until = async (f) => { for (let i = 0; i < 100 && !f(); i++) await sleep(50); assert(f(), String(f)); };
  startKeeper(dir, { ...at, exe: process.execPath, args: ['-e', play], cwd: dir }, process.env);
  const one = reach(at, 0, on, 100); one.say({ hi: 1 }); assert(await one.joined); await until(() => got.some((x) => x[1].heard === '{"hi":1}'));
  assert.equal(got.find((x) => x[1].heard)[1].secret, null); // claude never sees the key to its own pipe
  let refused = false; const wrong = reach({ ...at, key: 'x'.repeat(64) }, 0, { line: () => assert.fail('spoke to a stranger'), gone: () => { refused = true; } }, 1); await wrong.joined; await until(() => refused);
  { // someone else answering at that address learns nothing and is not believed, whether it plays along, stays silent or repeats what it was sent
    const net = await import('node:net'), heard = [], hi = `{"nonce":"${'ab'.repeat(24)}"}\n`, fake = (name, act, first) => new Promise((r) => { const s = net.createServer((c) => { c.on('error', () => {}); c.setEncoding('utf8'); c.on('data', (d) => { heard.push(d); act(c, d); }); c.write(first); }).listen(`\\\\.\\pipe\\${name}`, () => r(s)); });
    const none = () => {}, odd = ['null\n', '7\n', '{}\n', '{"nonce":null}\n', '{"nonce":{"toString":1}}\n', 'x'.repeat(5000)];
    for (const [i, [act, first]] of [[(c) => c.write('{"proof":"nope"}\n{"n":1,"line":"{}"}\n'), hi], [(c, d) => c.write(d), hi], [(c) => c.write('rubbish\n'), hi], [(c) => c.write('null\n'), hi], [(c) => c.write('{"proof":{"length":64}}\n'), hi], ...odd.map((x) => [none, x])].entries()) {
      const name = `${at.pipe}-fake${i}`, s = await fake(name, act, first); let let_go = false; const f = reach({ pipe: name, key: at.key }, 0, { line: () => assert.fail('believed a stranger'), gone: () => { let_go = true; } }, 1); f.say({ secret: 'message' }); assert.equal(await f.joined, false); assert(let_go); s.close();
    }
    for (const x of [...odd, `{"nonce":"${'ab'.repeat(24)}","proof":null}\n`, `{"nonce":[],"proof":{"length":64}}\n`]) await new Promise((r) => { const c = net.connect(`\\\\.\\pipe\\${at.pipe}`, () => c.write(x)); c.on('error', () => {}); c.on('data', () => {}); c.on('close', r); }); // the keeper hangs up, and is still there below
    assert(heard.length >= 5 && !heard.join('').includes(at.key) && !heard.join('').includes('secret'));
  }
  const mark = last; await sleep(400); ended = null; const two = reach(at, mark, on, 3); await two.joined; await until(() => ended === ''); // the first one is let go when a new Housecall connects
  await until(() => got.at(-1)[0] > mark + 12); const after = got.slice(got.findLastIndex((x) => x[0] === mark + 1)).map((x) => x[0]); assert.deepEqual(after, after.map((_, i) => mark + 1 + i)); // in order, from exactly where it was
  ended = null; two.ack(last); two.say({ bye: 1 }); await until(() => ended !== null); assert.equal(ended, 'went home');
  await until(() => { try { fs.rmSync(dir, { recursive: true, force: true }); return true; } catch { return false; } }); // so it is gone too
}
{ // names chats give themselves
  const { nameAsk, readName, gist, firstTitle } = await import('./lib.js');
  for (const [said, now, want] of [['Kitchen floor plan\nMISLEADS', '', 'Kitchen floor plan'], ['Kitchen floor plan\nFITS', 'Kitchen', ''], ['Line 1: "Login redirect bug."\n\nLine 2: **MISLEADS**', 'Kitchen', 'Login redirect bug'], ['Kitchen\nMISLEADS', 'Kitchen', ''], ['<think>hm\nMISLEADS</think>Tax return\nMISLEADS', 'Kitchen', 'Tax return'], ['Tax return', 'Kitchen', ''], ['Tax return', '', 'Tax return'], ['Sure! I would be happy to help you with that and here is what I think.', '', ''], ['', '', ''], [undefined, 'x', '']]) assert.equal(readName(said, now), want, said);
  const items = [{ r: 'u', t: 'start here' }, ...Array.from({ length: 9 }, (_, i) => [{ r: 'u', t: `ask ${i}` }, { r: 'a', t: 'first bit' }, { r: 't', label: 'x' }, { r: 'a', t: `end ${i} ${'z'.repeat(900)}` }]).flat(), { r: 'u', t: 'for a helper', to: 'Bob' }], ask = nameAsk(items, 'Old');
  assert(ask.startsWith('Current name: Old') && ask.includes('start here') && ask.includes('ask 8') && ask.includes('end 8') && !ask.includes('ask 2') && !ask.includes('first bit') && !ask.includes('Bob') && !ask.includes('for a helper') && ask.length < 4500);
  assert.equal(gist([{ r: 'a', t: '**It works.** Now the rest of it.' }]), 'It works. Now the rest of it.'); assert.equal(gist([{ r: 'a', t: 'The kitchen plan is done. Next is the bath.' }]), 'The kitchen plan is done.'); assert(gist([{ r: 'a', t: 'word '.repeat(60) }]).length <= 90); assert.equal(gist([]), '');
  assert.equal(firstTitle('  hello\nthere'), 'hello');
}
// chats without Claude Code
{
  const { cleanUrl, ordinary, mustAsk, history, addCall, kindOf, onlyOwn } = await import('./ai.js');
  assert.deepEqual(['opus', 'local:a:b', 'api:x', undefined].map(kindOf), ['claude', 'local', 'api', 'claude']);
  assert.equal(cleanUrl(' http://127.0.0.1:11434/v1/ '), 'http://127.0.0.1:11434/v1');
  assert.equal(cleanUrl('http://localhost:1/v1', true), 'http://localhost:1/v1');
  for (const u of ['nope', 'file:///c:/x', 'http://a:b@c.d/']) assert.throws(() => cleanUrl(u), u);
  for (const u of ['http://192.168.1.4/v1', 'http://127.0.0.1.evil.com/v1']) assert.throws(() => cleanUrl(u, true), u); // a key never goes out in the open
  const here = import.meta.dirname;
  for (const f of ['test.js', 'new\\deep\\file.txt', '..foo']) assert.equal(ordinary(here, `${here}\\${f}`), f !== '..foo', f); // dot names can hold secrets
  for (const f of ['C:\\Windows\\win.ini', '\\\\server\\share\\x', `${here}2\\x`, `${here}\\.git\\config`, `${here}\\AppData\\x`]) assert(!ordinary(here, f), f);
  { // a junction out of the folder is followed, also when it leads nowhere yet
    const fs = await import('node:fs'), os = await import('node:os'), dir = fs.mkdtempSync(`${os.tmpdir()}\\hc-test-`);
    fs.symlinkSync('C:\\Windows', `${dir}\\out`, 'junction'); fs.symlinkSync('C:\\hc-not-there', `${dir}\\gone`, 'junction');
    // the temp folder itself is under AppData, which only counts below the chat's folder
    assert(ordinary(dir, `${dir}\\new.txt`) && !ordinary(dir, `${dir}\\out\\x.txt`) && !ordinary(dir, `${dir}\\gone\\x.txt`));
    fs.unlinkSync(`${dir}\\out`); fs.unlinkSync(`${dir}\\gone`); fs.rmdirSync(dir);
  }
  const f = `${here}\\test.js`, out = 'C:\\Windows\\win.ini';
  assert(!mustAsk('default', 'Read', here, f) && mustAsk('default', 'Read', here, out) && mustAsk('default', 'Write', here, f) && mustAsk('default', 'Run', here, ''));
  assert(!mustAsk('acceptEdits', 'Edit', here, f) && mustAsk('acceptEdits', 'Edit', here, out) && mustAsk('acceptEdits', 'Run', here, ''));
  assert(mustAsk('auto', 'Run', here, '') && !mustAsk('bypassPermissions', 'Run', here, ''));
  const call = { role: 'assistant', content: '', tool_calls: [{ id: 'a' }, { id: 'b' }] }, u = { role: 'user', content: 'x' };
  assert.deepEqual(history([u, call, { role: 'tool', tool_call_id: 'a', content: '1' }, u]).map((m) => m.tool_call_id || m.role), ['user', 'assistant', 'a', 'b', 'user']);
  const long = history([{ role: 'user', content: 'y'.repeat(300_000) }, call, u]); assert.deepEqual(long, [u]); // the oldest turn goes, whole
  assert.deepEqual(onlyOwn('Write', { file_path: 'a', content: 'b', command: 'echo hi', description: 'x' }), { file_path: 'a', content: 'b' }); // the card shows what really happens
  const calls = []; addCall(calls, { index: 0, id: 'a', function: { name: 'Read', arguments: '{"f' } }); addCall(calls, { index: 0, function: { arguments: '":1}' } }); addCall(calls, { index: 0, id: 'b', function: { name: 'List', arguments: {} } });
  assert.deepEqual(calls.map((c) => [c.name, c.args]), [['Read', '{"f":1}'], ['List', '{}']]);
}

// MCP servers for them
{
  const { readServers, nameTools, aboutServer, hideKeys } = await import('./mcp.js'), { askItem } = await import('./lib.js');
  assert.deepEqual(readServers('x', '{"command":"npx","args":["-y","a"]}'), [['x', { command: 'npx', args: ['-y', 'a'] }]]);
  assert.deepEqual(readServers('', '{"mcpServers":{"a":{"command":"b"},"c":{"url":"https://d.e/mcp","headers":{"K":"v"}}}}').map((x) => x[0]), ['a', 'c']);
  for (const [n, t] of [['x', '{'], ['x', '{}'], ['x', 'null'], ['', '{"command":"a"}'], ['a: b', '{"command":"a"}'], ['x', '{"command":"a","args":"b"}'], ['x', '{"command":"a","env":{"b":1}}'], ['x', '{"url":"file:///c:/"}'], ['x', '{"url":"http://a.b/","headers":{"K":"v"}}'], ['x', '{"url":"http://a.b/?key=v"}'], ['x', '{"url":"https://u:p@a.b/"}'], ['x', '{"mcpServers":{}}']]) assert.throws(() => readServers(n, t), t);
  assert.equal(aboutServer({ url: 'https://d.e/mcp?key=secret' }), 'd.e');
  assert.equal(hideKeys('bad tok-12345 for abcdef / q1w2e3 / sk123 and @a/b', { args: ['-y', '@a/b', '--key=sk123'], env: { T: 'tok-12345' }, headers: { A: 'Bearer abcdef' } }), 'bad [hidden] for [hidden] / q1w2e3 / [hidden] and @a/b');
  assert.equal(hideKeys('GET https://a.b/?k=s%2Fcret', { url: 'https://a.b/?k=s%2Fcret' }), 'GET https://a.b/?k=[hidden]');
  const conf = { args: ['-y', 'pkg', '--token', 'abc.def', '--root', 'C:\\work', 'postgres://me:hunter22@db/x'], env: { DEBUG: 'true', API_KEY: 'k-9999' } }, line = 'pkg abc.def C:\\work hunter22 true k-9999';
  assert.equal(hideKeys(line, conf), 'pkg [hidden] [hidden] [hidden] [hidden] [hidden]'); assert.equal(hideKeys(line, conf, false), 'pkg [hidden] C:\\work [hidden] true [hidden]');
  assert.equal(hideKeys('ghp.12 C:\\data zz.99 p@ss', { args: ['run', '-e', 'GITHUB_TOKEN=ghp.12', '-e', 'ROOT=C:\\data', '-H', 'Authorization: Bearer zz.99', 'postgres://me:p%40ss@db/x'] }, false), '[hidden] C:\\data [hidden] [hidden]');
  const names = nameTools([['my files', [{ name: 'read/it', inputSchema: { $schema: 'x', type: 'object' } }, { name: 'read it' }]], ['z', Array.from({ length: 200 }, (_, i) => ({ name: `t${i}` }))]]);
  assert.deepEqual([...names.keys()].slice(0, 2), ['mcp__my_files__read_it', 'mcp__my_files__read_it_2']); assert.equal(names.size, 100);
  assert.deepEqual(names.get('mcp__my_files__read_it').spec.function.parameters, { type: 'object', properties: {} });
  const card = askItem('1', { tool_name: 'mcp__files__delete', input: { command: 'echo hi', description: 'Say hello', path: 'C:\\' } });
  assert(card.title.startsWith('files delete') && card.detail.includes('path')); // nothing is hidden behind a friendly field
}

// pictures at the end of a session don't push the talk out of view
{
  const { startOf } = await import('./agents.js'), fs = await import('node:fs'), os = await import('node:os'), dir = fs.mkdtempSync(`${os.tmpdir()}\\hc-long-`), file = `${dir}\\a.jsonl`;
  const said = `${JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: 'hello' }] } })}\n`, seen = `${JSON.stringify({ type: 'user', message: { content: [{ type: 'image', data: 'A'.repeat(1_500_000) }] } })}\n`;
  const old = 'x\n'.repeat(20_000_000), all = old + said.repeat(50) + seen.repeat(5);
  fs.writeFileSync(file, all);
  const from = startOf(file, all.length);
  assert(from <= old.length && from > 0); // all of the talk, without reading the whole file
  fs.writeFileSync(file, said); assert.equal(startOf(file, said.length), 0);
  fs.rmSync(dir, { recursive: true });
}

console.log('ok');
