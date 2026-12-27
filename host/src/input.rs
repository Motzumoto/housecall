// Mouse, keyboard, clipboard, windows and power, on whichever desktop is showing: normal, admin prompt or lock screen.
use serde_json::{json, Value};
use std::collections::BTreeSet;
use std::time::Duration;
use windows::core::{BOOL, PWSTR, PCWSTR};
use windows::Win32::Foundation::*;
use windows::Win32::Graphics::Dwm::{DwmGetWindowAttribute, DWMWA_CLOAKED};
use windows::Win32::System::DataExchange::*;
use windows::Win32::System::Memory::*;
use windows::Win32::System::StationsAndDesktops::*;
use windows::Win32::System::Threading::*;
use windows::Win32::UI::Input::KeyboardAndMouse::*;
use windows::Win32::UI::WindowsAndMessaging::*;

type R<T> = Result<T, String>;
fn err<E: std::fmt::Display>(e: E) -> String { e.to_string() }

fn name_of(d: HDESK) -> String {
    let mut name = [0u16; 64];
    let _ = unsafe { GetUserObjectInformationW(HANDLE(d.0), UOI_NAME, Some(name.as_mut_ptr() as *mut _), 128, None) };
    String::from_utf16_lossy(&name[..name.iter().position(|c| *c == 0).unwrap_or(0)])
}
/// Which desktop has the screen, without moving to it.
pub fn desktop_name() -> Option<String> { unsafe { let d = OpenInputDesktop(DESKTOP_CONTROL_FLAGS(0), false, DESKTOP_ACCESS_FLAGS(GENERIC_READ.0)).ok()?; let n = name_of(d); let _ = CloseDesktop(d); Some(n) } }

/// True on the lock screen and before anyone has signed in, false for an admin prompt.
pub fn locked() -> bool {
    use windows::Win32::System::RemoteDesktop::*;
    unsafe {
        let (mut p, mut n) = (PWSTR::null(), 0);
        if WTSQuerySessionInformationW(None, WTS_CURRENT_SESSION, WTSSessionInfoEx, &mut p, &mut n).is_err() || p.is_null() { return false; }
        let i = &*(p.0 as *const WTSINFOEXW);
        let l = i.Level == 1 && { let x = &i.Data.WTSInfoExLevel1; x.SessionFlags == WTS_SESSIONSTATE_LOCK as i32 || x.UserName[0] == 0 };
        WTSFreeMemory(p.0 as *mut _);
        l
    }
}

/// Points this thread at the desktop that has the screen right now. Returns its name.
pub fn follow_desktop() -> Option<String> {
    unsafe {
        let d = OpenInputDesktop(DESKTOP_CONTROL_FLAGS(0), false, DESKTOP_ACCESS_FLAGS(GENERIC_ALL.0)).ok()?;
        let name = name_of(d);
        thread_local!(static OLD: std::cell::Cell<Option<HDESK>> = const { std::cell::Cell::new(None) });
        if SetThreadDesktop(d).is_ok() { if let Some(o) = OLD.replace(Some(d)) { let _ = CloseDesktop(o); } } else { let _ = CloseDesktop(d); return None; }
        Some(name)
    }
}

fn mouse(flags: MOUSE_EVENT_FLAGS, dx: i32, dy: i32, data: i32) -> INPUT { INPUT { r#type: INPUT_MOUSE, Anonymous: INPUT_0 { mi: MOUSEINPUT { dx, dy, mouseData: data as u32, dwFlags: flags, time: 0, dwExtraInfo: 0 } } } }
const EXT: &[u16] = &[0x21, 0x22, 0x23, 0x24, 0x25, 0x26, 0x27, 0x28, 0x2C, 0x2D, 0x2E, 0x5B, 0x5C, 0x5D, 0x6F, 0x90, 0xA3, 0xA5, 0xAD, 0xAE, 0xAF, 0xB0, 0xB1, 0xB2, 0xB3];
fn key(vk: u16, up: bool) -> INPUT {
    // games read the scan code, everything else reads the key
    let scan = unsafe { MapVirtualKeyW(vk as u32, MAPVK_VK_TO_VSC) } as u16;
    let mut f = KEYBD_EVENT_FLAGS(0);
    if up { f |= KEYEVENTF_KEYUP; }
    if EXT.contains(&vk) { f |= KEYEVENTF_EXTENDEDKEY; }
    INPUT { r#type: INPUT_KEYBOARD, Anonymous: INPUT_0 { ki: KEYBDINPUT { wVk: VIRTUAL_KEY(vk), wScan: scan, dwFlags: f, time: 0, dwExtraInfo: 0 } } }
}

#[derive(Default)]
pub struct Input { keys: BTreeSet<u16>, buttons: BTreeSet<u8>, pad: Option<Pad> }
struct Pad { target: vigem_client::Xbox360Wired<vigem_client::Client> }

impl Input {
    fn send(&self, i: &[INPUT]) -> R<()> {
        unsafe {
            if SendInput(i, size_of::<INPUT>() as i32) == i.len() as u32 { return Ok(()); }
            follow_desktop(); // the screen just switched
            if SendInput(i, size_of::<INPUT>() as i32) == i.len() as u32 { Ok(()) } else { Err("Windows didn't take that input.".into()) }
        }
    }
    fn go(&self, x: i32, y: i32) -> R<()> {
        unsafe {
            let (l, t, w, h) = (GetSystemMetrics(SM_XVIRTUALSCREEN), GetSystemMetrics(SM_YVIRTUALSCREEN), GetSystemMetrics(SM_CXVIRTUALSCREEN), GetSystemMetrics(SM_CYVIRTUALSCREEN));
            let n = |v: i32, o: i32, s: i32| (((v - o) as i64 * 65536 + 32768) / s.max(1) as i64) as i32;
            self.send(&[mouse(MOUSEEVENTF_MOVE | MOUSEEVENTF_ABSOLUTE | MOUSEEVENTF_VIRTUALDESK, n(x, l, w), n(y, t, h), 0)])
        }
    }
    fn button(&mut self, b: u8, down: bool) -> R<()> {
        let (d, u, x) = match b { 0 => (MOUSEEVENTF_LEFTDOWN, MOUSEEVENTF_LEFTUP, 0), 1 => (MOUSEEVENTF_MIDDLEDOWN, MOUSEEVENTF_MIDDLEUP, 0), 2 => (MOUSEEVENTF_RIGHTDOWN, MOUSEEVENTF_RIGHTUP, 0), 3 => (MOUSEEVENTF_XDOWN, MOUSEEVENTF_XUP, 1), _ => (MOUSEEVENTF_XDOWN, MOUSEEVENTF_XUP, 2) };
        if down { self.buttons.insert(b); } else { self.buttons.remove(&b); }
        self.send(&[mouse(if down { d } else { u }, 0, 0, x)])
    }
    fn press(&mut self, vk: u16, down: bool) -> R<()> { if down { self.keys.insert(vk); } else { self.keys.remove(&vk); } self.send(&[key(vk, !down)]) }
    fn chord(&mut self, vks: &[u16]) -> R<()> {
        let pause = Duration::from_millis(if vks.len() > 1 { 22 } else { 6 }); // busy apps check Ctrl and Shift late
        for v in vks { self.press(*v, true)?; std::thread::sleep(pause); }
        for v in vks.iter().rev() { self.press(*v, false)?; }
        Ok(())
    }
    /// Lets go of everything, so nothing stays held when the phone drops off.
    pub fn release(&mut self) {
        for k in std::mem::take(&mut self.keys) { let _ = self.send(&[key(k, true)]); }
        for b in std::mem::take(&mut self.buttons) { let _ = self.button(b, false); }
        if let Some(mut p) = self.pad.take() { let _ = p.target.unplug(); }
    }
    fn text(&mut self, t: &str, secure: bool) -> R<()> {
        let one = t.encode_utf16().count() == 1;
        if t == "\n" { return self.chord(&[0x0D]); }
        let typed = |me: &mut Self, u: u16| -> R<bool> {
            let k = unsafe { VkKeyScanW(u) };
            if u >= 128 || k == -1 || (k >> 8) > 1 { return Ok(false); }
            if k >> 8 == 1 { me.chord(&[0x10, (k & 0xFF) as u16])? } else { me.chord(&[(k & 0xFF) as u16])? }
            Ok(true)
        };
        if one && typed(self, t.encode_utf16().next().unwrap())? { return Ok(()); }
        if secure { // no pasting on the lock screen
            for u in t.encode_utf16() { if !typed(self, u)? { let e = |f| INPUT { r#type: INPUT_KEYBOARD, Anonymous: INPUT_0 { ki: KEYBDINPUT { wVk: VIRTUAL_KEY(0), wScan: u, dwFlags: f, time: 0, dwExtraInfo: 0 } } }; self.send(&[e(KEYEVENTF_UNICODE), e(KEYEVENTF_UNICODE | KEYEVENTF_KEYUP)])?; } }
            return Ok(());
        }
        // words, accents and emoji go in as one paste, then the clipboard is put back
        let mut kept = KEPT.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(k) = &*kept { if let Some(left) = Duration::from_millis(400).checked_sub(k.at.elapsed()) { std::thread::sleep(left); } } // let the last paste land first
        let was = match kept.take() { Some(k) if k.seq == unsafe { GetClipboardSequenceNumber() } => k.was, _ => Clip::save() };
        clip_set(&t.replace("\r\n", "\n").replace('\n', "\r\n"), true)?;
        let at = std::time::Instant::now();
        *kept = Some(Kept { was, seq: unsafe { GetClipboardSequenceNumber() }, at });
        drop(kept);
        std::thread::sleep(Duration::from_millis(30));
        let r = self.chord(&[0x11, 0x56]);
        // a busy program can take a while to read it. Anything copied in the meantime is left alone.
        std::thread::spawn(move || {
            std::thread::sleep(Duration::from_millis(2500));
            let mut k = KEPT.lock().unwrap_or_else(|e| e.into_inner());
            if k.as_ref().is_some_and(|k| k.at == at) { let k = k.take().unwrap(); if k.seq == unsafe { GetClipboardSequenceNumber() } { k.was.restore(); } }
        });
        r
    }

    pub fn run(&mut self, c: &Value) -> R<Value> {
        let n = |k: &str| c[k].as_f64().unwrap_or(0.0).round() as i32;
        let s = |k: &str| c[k].as_str().unwrap_or("");
        match s("op") {
            "to" => self.go(n("x"), n("y"))?,
            "by" => self.send(&[mouse(MOUSEEVENTF_MOVE | MOUSEEVENTF_MOVE_NOCOALESCE, n("x"), n("y"), 0)])?,
            "down" => self.button(n("b") as u8, true)?,
            "up" => self.button(n("b") as u8, false)?,
            "wheel" => { if n("y") != 0 { self.send(&[mouse(MOUSEEVENTF_WHEEL, 0, 0, n("y"))])?; } if n("x") != 0 { self.send(&[mouse(MOUSEEVENTF_HWHEEL, 0, 0, n("x"))])?; } }
            "key" => self.press(n("vk") as u16 & 0xFF, c["down"].as_bool().unwrap_or(false))?,
            "chord" => { let v: Vec<u16> = c["vks"].as_array().map(|a| a.iter().filter_map(|x| x.as_u64()).map(|x| x as u16 & 0xFF).take(6).collect()).unwrap_or_default(); self.chord(&v)? }
            "text" => { let d = follow_desktop().unwrap_or_default(); self.text(s("text"), d != "Default")? }
            "release" => self.release(),
            "pad" => self.gamepad(c)?,
            "padoff" => if let Some(mut p) = self.pad.take() { let _ = p.target.unplug(); },
            "copyget" => return Ok(json!(clip_get().unwrap_or_default())),
            "copyset" => clip_set(s("text"), false)?,
            "windows" => return Ok(windows_list()),
            "front" => front(c["id"].as_i64().unwrap_or(0))?,
            "close" => unsafe { PostMessageW(Some(HWND(c["id"].as_i64().unwrap_or(0) as _)), WM_CLOSE, WPARAM(0), LPARAM(0)).map_err(err)? },
            "snap" => snap(c["id"].as_i64().unwrap_or(0), s("how"))?,
            "lock" => lock()?,
            "sleep" => sleep_for(c["minutes"].as_f64().unwrap_or(60.0))?,
            "power" => power(s("what"))?,
            other => return Err(format!("Unknown command {other}")),
        }
        Ok(json!(true))
    }

    fn gamepad(&mut self, c: &Value) -> R<()> {
        if self.pad.is_none() {
            let client = vigem_client::Client::connect().map_err(|_| "The virtual controller driver (ViGEmBus) isn't running on the PC.".to_string())?;
            let mut t = vigem_client::Xbox360Wired::new(client, vigem_client::TargetId::XBOX360_WIRED);
            t.plugin().map_err(|e| format!("Couldn't plug in the controller: {e:?}"))?;
            t.wait_ready().map_err(|e| format!("Couldn't start the controller: {e:?}"))?;
            self.pad = Some(Pad { target: t });
        }
        let a = |k: &str| (c[k].as_f64().unwrap_or(0.0).clamp(-1.0, 1.0) * 32767.0) as i16;
        let g = vigem_client::XGamepad { buttons: vigem_client::XButtons { raw: c["b"].as_u64().unwrap_or(0) as u16 }, left_trigger: (c["lt"].as_f64().unwrap_or(0.0).clamp(0.0, 1.0) * 255.0) as u8, right_trigger: (c["rt"].as_f64().unwrap_or(0.0).clamp(0.0, 1.0) * 255.0) as u8, thumb_lx: a("lx"), thumb_ly: a("ly"), thumb_rx: a("rx"), thumb_ry: a("ry") };
        self.pad.as_mut().unwrap().target.update(&g).map_err(|e| format!("Controller: {e:?}"))
    }
}

// ---------- clipboard ----------
struct Open;
impl Open { fn get() -> R<Open> { for _ in 0..20 { if unsafe { OpenClipboard(None) }.is_ok() { return Ok(Open); } std::thread::sleep(Duration::from_millis(10)); } Err("Another program is holding the clipboard.".into()) } }
impl Drop for Open { fn drop(&mut self) { unsafe { let _ = CloseClipboard(); } } }
unsafe fn put(format: u32, b: &[u8]) { if let Ok(h) = GlobalAlloc(GMEM_MOVEABLE, b.len().max(1)) { let p = GlobalLock(h) as *mut u8; if !p.is_null() { std::ptr::copy_nonoverlapping(b.as_ptr(), p, b.len()); let _ = GlobalUnlock(h); let _ = SetClipboardData(format, Some(HANDLE(h.0))); } } }
unsafe fn take(format: u32) -> Option<Vec<u8>> { let h = GetClipboardData(format).ok()?; let g = HGLOBAL(h.0); let p = GlobalLock(g) as *const u8; if p.is_null() { return None; } let v = std::slice::from_raw_parts(p, GlobalSize(g)).to_vec(); let _ = GlobalUnlock(g); Some(v) }
pub fn clip_get() -> Option<String> {
    let _o = Open::get().ok()?;
    let b = unsafe { take(13)? };
    let u: Vec<u16> = b.chunks_exact(2).map(|c| u16::from_le_bytes([c[0], c[1]])).take_while(|c| *c != 0).collect();
    Some(String::from_utf16_lossy(&u))
}
fn clip_set(t: &str, private: bool) -> R<()> {
    let _o = Open::get()?;
    unsafe {
        EmptyClipboard().map_err(err)?;
        put(13, &t.encode_utf16().chain([0]).flat_map(|u| u.to_le_bytes()).collect::<Vec<u8>>());
        if private { let n: Vec<u16> = "ExcludeClipboardContentFromMonitorProcessing\0".encode_utf16().collect(); put(RegisterClipboardFormatW(PCWSTR(n.as_ptr())), &[0; 4]); }
    }
    Ok(())
}
struct Kept { was: Clip, seq: u32, at: std::time::Instant }
static KEPT: std::sync::Mutex<Option<Kept>> = std::sync::Mutex::new(None);
struct Clip(Vec<(u32, Vec<u8>)>);
impl Clip {
    fn save() -> Clip {
        let mut v = vec![];
        if let Ok(_o) = Open::get() { unsafe {
            let mut f = 0;
            loop { f = EnumClipboardFormats(f); if f == 0 { break; } if matches!(f, 2 | 3 | 9 | 14 | 0x80..=0x8E) { continue; } // these hold handles, and Windows rebuilds them from the rest
                if let Some(b) = take(f) { v.push((f, b)); } }
        } }
        Clip(v)
    }
    fn restore(self) { if let Ok(_o) = Open::get() { unsafe { let _ = EmptyClipboard(); for (f, b) in &self.0 { put(*f, b); } } } }
}

// ---------- windows ----------
fn windows_list() -> Value {
    unsafe extern "system" fn each(h: HWND, l: LPARAM) -> BOOL {
        let v = &mut *(l.0 as *mut Vec<Value>);
        let mut t = [0u16; 200];
        if !IsWindowVisible(h).as_bool() || GetWindowLongW(h, GWL_EXSTYLE) as u32 & WS_EX_TOOLWINDOW.0 != 0 { return true.into(); }
        let n = GetWindowTextW(h, &mut t) as usize;
        let mut cloaked = 0u32;
        let _ = DwmGetWindowAttribute(h, DWMWA_CLOAKED, &mut cloaked as *mut _ as *mut _, 4);
        let title = String::from_utf16_lossy(&t[..n]);
        if n == 0 || cloaked != 0 || title == "Program Manager" { return true.into(); }
        let mut pid = 0; GetWindowThreadProcessId(h, Some(&mut pid));
        let mut app = String::new();
        if let Ok(p) = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid) { let (mut b, mut len) = ([0u16; 400], 400u32); if QueryFullProcessImageNameW(p, PROCESS_NAME_WIN32, PWSTR(b.as_mut_ptr()), &mut len).is_ok() { app = String::from_utf16_lossy(&b[..len as usize]).rsplit('\\').next().unwrap_or("").trim_end_matches(".exe").to_string(); } let _ = CloseHandle(p); }
        v.push(json!({ "id": h.0 as i64, "title": title, "app": app, "front": GetForegroundWindow() == h, "small": IsIconic(h).as_bool() }));
        true.into()
    }
    let mut v: Vec<Value> = vec![];
    unsafe { let _ = EnumWindows(Some(each), LPARAM(&mut v as *mut _ as isize)); }
    json!(v)
}
fn front(id: i64) -> R<()> {
    unsafe {
        let h = HWND(id as _);
        if !IsWindow(Some(h)).as_bool() { return Err("That window is gone.".into()); }
        if IsIconic(h).as_bool() { let _ = ShowWindowAsync(h, SW_RESTORE); }
        let _ = SendInput(&[key(0x12, false), key(0x12, true)], size_of::<INPUT>() as i32); // Windows only lets a program that just had input do this
        if SetForegroundWindow(h).as_bool() { Ok(()) } else { Err("Windows wouldn't bring that to the front.".into()) }
    }
}
fn snap(id: i64, how: &str) -> R<()> {
    unsafe {
        use windows::Win32::Graphics::Gdi::*;
        let h = if id == 0 { GetForegroundWindow() } else { HWND(id as _) };
        if !IsWindow(Some(h)).as_bool() { return Err("That window is gone.".into()); }
        match how {
            "max" => { let _ = ShowWindowAsync(h, if IsZoomed(h).as_bool() { SW_RESTORE } else { SW_MAXIMIZE }); }
            "min" => { let _ = ShowWindowAsync(h, SW_MINIMIZE); }
            "move" => { // to the next monitor, keeping its place and state
                let all = crate::video::monitors();
                let mut mi = MONITORINFO { cbSize: size_of::<MONITORINFO>() as u32, ..Default::default() };
                let _ = GetMonitorInfoW(MonitorFromWindow(h, MONITOR_DEFAULTTONEAREST), &mut mi);
                let i = all.iter().position(|m| m.x == mi.rcMonitor.left && m.y == mi.rcMonitor.top).unwrap_or(0);
                let (a, b) = (&all[i], &all[(i + 1) % all.len()]);
                let zoom = IsZoomed(h).as_bool();
                if zoom { let _ = ShowWindow(h, SW_RESTORE); }
                let mut r = RECT::default(); GetWindowRect(h, &mut r).map_err(err)?;
                let f = |v: i32, o: i32, s: i32, o2: i32, s2: i32| o2 + (v - o) * s2 / s.max(1);
                SetWindowPos(h, None, f(r.left, a.x, a.w, b.x, b.w), f(r.top, a.y, a.h, b.y, b.h), (r.right - r.left).min(b.w), (r.bottom - r.top).min(b.h), SWP_NOZORDER | SWP_ASYNCWINDOWPOS).map_err(err)?;
                if zoom { let _ = ShowWindow(h, SW_MAXIMIZE); }
            }
            _ => return Err("Unknown window move.".into()),
        }
        Ok(())
    }
}

// ---------- power ----------
fn privilege(name: PCWSTR) {
    use windows::Win32::Security::*;
    unsafe { let mut t = HANDLE::default(); if OpenProcessToken(GetCurrentProcess(), TOKEN_ADJUST_PRIVILEGES, &mut t).is_ok() { let mut p = TOKEN_PRIVILEGES { PrivilegeCount: 1, ..Default::default() }; if LookupPrivilegeValueW(None, name, &mut p.Privileges[0].Luid).is_ok() { p.Privileges[0].Attributes = SE_PRIVILEGE_ENABLED; let _ = AdjustTokenPrivileges(t, false, Some(&p), 0, None, None); } let _ = CloseHandle(t); } }
}
/// Windows puts a PC that woke by timer back to sleep after two minutes unless something asks it not to, so ask for the next 12 hours.
fn stay_awake_after(sleep: impl FnOnce()) {
    use windows::Win32::System::Power::*;
    unsafe { SetThreadExecutionState(ES_CONTINUOUS | ES_SYSTEM_REQUIRED); }
    sleep(); // returns once the PC is awake again
    crate::log("woke from sleep");
    std::thread::sleep(Duration::from_secs(12 * 3600));
    unsafe { SetThreadExecutionState(ES_CONTINUOUS); }
}
fn sleep_for(minutes: f64) -> R<()> {
    privilege(windows::core::w!("SeShutdownPrivilege")); privilege(windows::core::w!("SeSystemtimePrivilege"));
    unsafe {
        let t = CreateWaitableTimerW(None, true, None).map_err(err)?;
        let due = -((minutes.clamp(1.0, 60.0 * 24.0 * 7.0) * 600_000_000.0) as i64);
        SetWaitableTimer(t, &due, 0, None, None, true).map_err(err)?; // true: wakes the PC
        std::thread::spawn(|| { std::thread::sleep(Duration::from_millis(900)); stay_awake_after(|| unsafe { let _ = windows::Win32::System::Power::SetSuspendState(false, false, false); }); });
        std::mem::forget(t); // the timer has to outlive this call
    }
    Ok(())
}
/// Windows only lets the signed-in user lock the PC, so this asks as them.
fn lock() -> R<()> {
    use windows::Win32::System::RemoteDesktop::*;
    unsafe {
        let (mut s, mut t) = (0, HANDLE::default());
        ProcessIdToSessionId(GetCurrentProcessId(), &mut s).map_err(err)?;
        if WTSQueryUserToken(s, &mut t).is_err() { return windows::Win32::System::Shutdown::LockWorkStation().map_err(err); }
        let mut cmd: Vec<u16> = "rundll32.exe user32.dll,LockWorkStation\0".encode_utf16().collect();
        let mut desk: Vec<u16> = "winsta0\\default\0".encode_utf16().collect();
        let si = STARTUPINFOW { cb: size_of::<STARTUPINFOW>() as u32, lpDesktop: PWSTR(desk.as_mut_ptr()), ..Default::default() };
        let mut pi = PROCESS_INFORMATION::default();
        let r = CreateProcessAsUserW(Some(t), None, Some(PWSTR(cmd.as_mut_ptr())), None, None, false, CREATE_NO_WINDOW, None, None, &si, &mut pi);
        let _ = CloseHandle(t); r.map_err(err)?;
        let _ = CloseHandle(pi.hProcess); let _ = CloseHandle(pi.hThread);
        for _ in 0..30 { if locked() { return Ok(()); } std::thread::sleep(Duration::from_millis(100)); }
        // the other way to the same sign-in screen: programs keep running
        if s == WTSGetActiveConsoleSessionId() { crate::log("lock: using the sign-in screen instead"); return WTSDisconnectSession(None, s, false).map_err(err); }
    }
    Err("Windows didn't lock.".into())
}
fn power(what: &str) -> R<()> {
    let f = match what { "restart" => "/r", "off" => "/s", "signout" => return unsafe { let s = windows::Win32::System::RemoteDesktop::WTSGetActiveConsoleSessionId(); windows::Win32::System::RemoteDesktop::WTSLogoffSession(None, s, false).map_err(err) }, _ => return Err("Unknown power command.".into()) };
    std::process::Command::new("shutdown.exe").args([f, "/t", "3"]).spawn().map_err(err)?;
    Ok(())
}
