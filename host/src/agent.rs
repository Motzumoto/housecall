// Runs in the session that owns the screen and serves one viewer at a time over two private pipes.
// Every message is [u32 length][u8 kind][payload]. Kinds out: 1 JSON, 2 video [stream][key][u64 micros][H.264], 3 sound [u64 micros][Opus].
use crate::{audio, input, log, video};
use serde_json::{json, Value};
use std::sync::atomic::{AtomicBool, AtomicU32, Ordering::Relaxed};
use std::sync::mpsc::{sync_channel, SyncSender, TrySendError};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use windows::core::{HSTRING, PCWSTR};
use windows::Win32::Foundation::*;
use windows::Win32::Security::Authorization::{ConvertStringSecurityDescriptorToSecurityDescriptorW, SDDL_REVISION_1};
use windows::Win32::Security::{PSECURITY_DESCRIPTOR, SECURITY_ATTRIBUTES};
use windows::Win32::Storage::FileSystem::*;
use windows::Win32::System::Pipes::*;
use windows::Win32::System::Power::*;

struct Pipe(HANDLE);
unsafe impl Send for Pipe {}
unsafe impl Sync for Pipe {}
impl Drop for Pipe { fn drop(&mut self) { unsafe { let _ = CloseHandle(self.0); } } }

/// `who` is the only account allowed to connect, besides the system itself.
fn pipe(name: &str, access: FILE_FLAGS_AND_ATTRIBUTES, who: &str) -> windows::core::Result<Pipe> {
    unsafe {
        let mut sd = PSECURITY_DESCRIPTOR::default();
        ConvertStringSecurityDescriptorToSecurityDescriptorW(&HSTRING::from(format!("D:P(A;;GA;;;SY)(A;;GRGW;;;{who})")), SDDL_REVISION_1, &mut sd, None)?;
        let sa = SECURITY_ATTRIBUTES { nLength: size_of::<SECURITY_ATTRIBUTES>() as u32, lpSecurityDescriptor: sd.0, bInheritHandle: false.into() };
        // "first instance" fails if another program is squatting on the name, so keystrokes can't be handed to an impostor
        let h = CreateNamedPipeW(&HSTRING::from(name), access | FILE_FLAG_FIRST_PIPE_INSTANCE, PIPE_TYPE_BYTE | PIPE_READMODE_BYTE | PIPE_WAIT | PIPE_REJECT_REMOTE_CLIENTS, 1, 4 << 20, 1 << 20, 0, Some(&sa));
        let _ = LocalFree(Some(HLOCAL(sd.0)));
        if h.is_invalid() { Err(windows::core::Error::from_win32()) } else { Ok(Pipe(h)) }
    }
}
fn read(p: &Pipe, b: &mut [u8]) -> bool { let mut at = 0; while at < b.len() { let mut n = 0; if unsafe { ReadFile(p.0, Some(&mut b[at..]), Some(&mut n), None) }.is_err() || n == 0 { return false; } at += n as usize; } true }
fn write(p: &Pipe, b: &[u8]) -> bool { let mut at = 0; while at < b.len() { let mut n = 0; if unsafe { WriteFile(p.0, Some(&b[at..]), Some(&mut n), None) }.is_err() { return false; } at += n as usize; } true }
fn pack(kind: u8, parts: &[&[u8]]) -> Vec<u8> { let n: usize = parts.iter().map(|p| p.len()).sum(); let mut v = Vec::with_capacity(n + 5); v.extend((n as u32 + 1).to_le_bytes()); v.push(kind); for p in parts { v.extend_from_slice(p); } v }

struct Stream { knobs: Arc<video::Knobs>, thread: std::thread::JoinHandle<()> }

fn start_stream(id: u8, w: video::Wanted, kbps: u32, tx: SyncSender<Vec<u8>>, start: Instant) -> Stream {
    let knobs = Arc::new(video::Knobs { kbps: AtomicU32::new(kbps), keyframe: AtomicBool::new(true), stop: AtomicBool::new(false) });
    let k = knobs.clone();
    let thread = std::thread::spawn(move || {
        let (mut fails, mut skip) = (0u32, false);
        while !k.stop.load(Relaxed) {
            let began = Instant::now();
            k.keyframe.store(true, Relaxed);
            let say = |v: Value| { let _ = tx.try_send(pack(1, &[v.to_string().as_bytes()])); };
            // a thread that has drawn anything can't change desktops, so every attempt gets a new one
            let r = std::thread::scope(|sc| sc.spawn(|| {
              let desk = input::follow_desktop();
              if desk.is_none() { return Err(windows::core::Error::from_win32()); }
              say(json!({ "ev": "desktop", "secure": desk.as_deref().is_some_and(|d| d != "Default") }));
              video::stream(&w, &k, start, &mut |o| match o {
                video::Out::Frame { key, micros, data } => {
                    // if the network side falls behind, drop up to the next keyframe instead of building up delay
                    if skip && !key { k.keyframe.store(true, Relaxed); return; }
                    match tx.try_send(pack(2, &[&[id, key as u8], &micros.to_le_bytes(), data])) { Ok(()) => skip = false, Err(TrySendError::Full(_)) => { skip = true; k.keyframe.store(true, Relaxed); } Err(_) => k.stop.store(true, Relaxed) }
                }
                video::Out::Pointer { visible, x, y } => say(json!({ "ev": "pointer", "s": id, "on": visible, "x": x, "y": y })),
                video::Out::Shape { w, h, hx, hy, rgba } => say(json!({ "ev": "shape", "w": w, "h": h, "hx": hx, "hy": hy, "px": base64(rgba) })),
              })
            }).join()).unwrap_or_else(|_| Err(E_FAIL.into()));
            if let Err(e) = r {
                if began.elapsed() > Duration::from_secs(2) { fails = 0; }
                fails += 1;
                if fails == 6 { log(&format!("screen {}: {e}", w.monitor)); say(json!({ "ev": "trouble", "s": id, "text": "Waiting for Windows to show the screen" })); }
                std::thread::sleep(Duration::from_millis(if fails < 6 { 60 } else { 500 }));
            }
        }
    });
    Stream { knobs, thread }
}
fn base64(b: &[u8]) -> String {
    const T: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    b.chunks(3).flat_map(|c| { let n = (c[0] as u32) << 16 | (*c.get(1).unwrap_or(&0) as u32) << 8 | *c.get(2).unwrap_or(&0) as u32; (0..4).map(move |i| if i > c.len() { '=' } else { T[(n >> (18 - 6 * i) & 63) as usize] as char }) }).collect()
}

fn serve(commands: Pipe, output: Pipe) {
    let start = Instant::now();
    let (tx, rx) = sync_channel::<Vec<u8>>(90);
    let writer = std::thread::spawn(move || { for m in rx { if !write(&output, &m) { break; } } });
    let gone = Arc::new(AtomicBool::new(false));
    // keep the screens on, and wake them if they are off
    unsafe { SetThreadExecutionState(ES_CONTINUOUS | ES_DISPLAY_REQUIRED | ES_SYSTEM_REQUIRED); }
    let sound = { let (tx, gone) = (tx.clone(), gone.clone()); std::thread::spawn(move || audio::listen(&gone, start, &mut |t, d| { let _ = tx.try_send(pack(3, &[&t.to_le_bytes(), d])); })) };
    // tells the viewer when monitors change or the lock screen comes and goes
    let watch = { let (tx, gone) = (tx.clone(), gone.clone()); std::thread::spawn(move || {
        let mut was = (vec![], None, false);
        while !gone.load(Relaxed) {
            let now = (video::monitors(), input::desktop_name(), input::locked());
            if now != was && !now.0.is_empty() { let _ = tx.send(pack(1, &[json!({ "ev": "monitors", "all": now.0, "secure": now.1.as_deref().is_some_and(|d| d != "Default"), "locked": now.2 }).to_string().as_bytes()])); was = now; }
            std::thread::sleep(Duration::from_millis(700));
        }
    }) };
    let hands = Mutex::new(input::Input::default());
    input::follow_desktop();
    let _ = hands.lock().unwrap().run(&json!({ "op": "by", "x": 1, "y": 0 }));
    let mut streams: [Option<Stream>; 4] = [None, None, None, None];
    let halt = |s: &mut Option<Stream>| if let Some(s) = s.take() { s.knobs.stop.store(true, Relaxed); let _ = s.thread.join(); };
    let mut checked = Instant::now();
    loop {
        let mut h = [0u8; 4];
        if !read(&commands, &mut h) { break; }
        let n = u32::from_le_bytes(h) as usize;
        if n > 4 << 20 { break; }
        let mut b = vec![0; n];
        if !read(&commands, &mut b) { break; }
        let Ok(c) = serde_json::from_slice::<Value>(&b) else { continue };
        if checked.elapsed() > Duration::from_millis(150) { checked = Instant::now(); input::follow_desktop(); }
        let i = (c["s"].as_u64().unwrap_or(0) as usize).min(3);
        let num = |k: &str, d: u64| c[k].as_u64().unwrap_or(d) as u32;
        let r = match c["op"].as_str().unwrap_or("") {
            "start" => { halt(&mut streams[i]); streams[i] = Some(start_stream(i as u8, video::Wanted { monitor: c["monitor"].as_str().unwrap_or("").into(), max_w: num("w", 1920), max_h: num("h", 1080), fps: num("fps", 60) }, num("kbps", 15_000).clamp(500, 100_000), tx.clone(), start)); Ok(json!(true)) }
            "stop" => { halt(&mut streams[i]); Ok(json!(true)) }
            "rate" => { if let Some(s) = &streams[i] { s.knobs.kbps.store(num("kbps", 15_000).clamp(500, 100_000), Relaxed); } Ok(json!(true)) }
            "keyframe" => { if let Some(s) = &streams[i] { s.knobs.keyframe.store(true, Relaxed); } Ok(json!(true)) }
            _ => hands.lock().unwrap().run(&c),
        };
        if let Some(id) = c["id_"].as_u64() { let _ = tx.send(pack(1, &[match r { Ok(v) => json!({ "re": id, "ok": v }), Err(e) => json!({ "re": id, "error": e }) }.to_string().as_bytes()])); }
    }
    hands.lock().unwrap().release();
    gone.store(true, Relaxed);
    for s in &mut streams { halt(s); }
    let _ = sound.join(); let _ = watch.join();
    drop(tx); let _ = writer.join();
    unsafe { SetThreadExecutionState(ES_CONTINUOUS); }
}

pub fn run(name: &str, who: &str) {
    let mut said = false;
    loop {
        let (a, b) = (pipe(&format!(r"\\.\pipe\{name}-in"), PIPE_ACCESS_DUPLEX, who), pipe(&format!(r"\\.\pipe\{name}-out"), PIPE_ACCESS_OUTBOUND, who));
        match (a, b) {
            (Ok(i), Ok(o)) => unsafe {
                said = false;
                let joined = |p: &Pipe| ConnectNamedPipe(p.0, None).is_ok() || GetLastError() == ERROR_PIPE_CONNECTED;
                if joined(&i) && joined(&o) { serve(i, o); }
            },
            (Err(e), _) | (_, Err(e)) => { if !said { said = true; log(&format!("pipe: {e}")); } std::thread::sleep(Duration::from_secs(1)); }
        }
    }
}
#[allow(dead_code)]
fn _unused(_: PCWSTR) {}
