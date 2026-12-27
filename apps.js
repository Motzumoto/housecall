// The Start menu's apps, opened as the signed-in user.
import path from 'node:path';
import { spawn, execFile } from 'node:child_process';

const POWERSHELL = path.join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
const bad = (message) => Object.assign(new Error(message), { code: 409 });
const run = (file, args) => new Promise((yes, no) => execFile(file, args, { windowsHide: true, maxBuffer: 5e6, timeout: 30_000 }, (e, out) => (e ? no(e) : yes(out))));
let apps = null;
export async function listApps() {
  const out = await run(POWERSHELL, ['-NoProfile', '-Command', '[Console]::OutputEncoding=[Text.Encoding]::UTF8; Get-StartApps | Select-Object Name,AppID | ConvertTo-Json -Compress']);
  apps = [JSON.parse(out)].flat().map((a) => ({ name: a.Name, id: a.AppID }));
  return apps;
}
export async function openApp(id) {
  if (!(apps || await listApps()).some((a) => a.id === id)) throw bad('That app is not on this PC anymore.');
  spawn('explorer.exe', [`shell:AppsFolder\\${id}`], { detached: true, stdio: 'ignore' }).unref();
}
