// Notifications to phones that asked for them. The text is encrypted for that phone, so Apple only passes it along.
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import * as webpush from 'web-push';

const WANT = ['needs', 'all'];
const bad = (m) => Object.assign(new Error(m), { code: 400 });

export function pushTo(dir, writeJson, subject) {
  const file = path.join(dir, 'push.json');
  const saved = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : { keys: webpush.generateVAPIDKeys(), phones: [] };
  const save = () => { if (!writeJson(file, saved)) setTimeout(save, 1000).unref(); };
  if (!fs.existsSync(file)) save();

  async function one(p, msg) {
    try {
      await webpush.sendNotification(p.sub, JSON.stringify(msg), {
        vapidDetails: { subject, publicKey: saved.keys.publicKey, privateKey: saved.keys.privateKey }, TTL: 12 * 3600, urgency: 'high', timeout: 15_000,
        ...(msg.id && { topic: createHash('sha256').update(msg.id).digest('base64url').slice(0, 32) }), // a newer one replaces an undelivered older one
      });
      return true;
    } catch (e) {
      if (e.statusCode === 404 || e.statusCode === 410) { saved.phones = saved.phones.filter((x) => x !== p); save(); } else console.error('notification:', e.statusCode || '', e.body || e.message);
      return false;
    }
  }
  return {
    any: () => saved.phones.length > 0,
    status: () => ({ key: saved.keys.publicKey, phones: saved.phones.map((p) => ({ endpoint: p.sub.endpoint, want: p.want })) }),
    async set({ sub, want }) {
      if (!/^https:\/\//.test(sub?.endpoint || '')) throw bad('Bad request.');
      const had = saved.phones.some((p) => p.sub.endpoint === sub.endpoint);
      saved.phones = saved.phones.filter((p) => p.sub.endpoint !== sub.endpoint);
      if (want !== 'off') {
        if (!WANT.includes(want) || !sub.keys?.p256dh || !sub.keys?.auth) throw bad('Bad request.');
        const p = { sub: { endpoint: sub.endpoint, keys: { p256dh: sub.keys.p256dh, auth: sub.keys.auth } }, want };
        saved.phones = [...saved.phones, p].slice(-10);
        if (!had && !await one(p, { title: 'Notifications are on', body: 'You will hear from your agents here.' })) { saved.phones = saved.phones.filter((x) => x !== p); save(); throw Object.assign(new Error("The test notification didn't go through."), { code: 502 }); }
      }
      save();
    },
    tell: (msg, needs) => Promise.all(saved.phones.filter((p) => needs || p.want === 'all').map((p) => one(p, msg))),
  };
}
