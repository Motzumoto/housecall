// Types into, or reads, one program's own terminal, without touching the mouse, keyboard or window focus.
// housecall-host console <pid>, with {"op":"type","text":...}, {"op":"keys","keys":[...]} or {"op":"screen"} on standard input.
use serde_json::{json, Value};
use std::io::Read;
use std::time::Duration;
use windows::core::w;
use windows::Win32::Foundation::*;
use windows::Win32::Storage::FileSystem::*;
use windows::Win32::System::Console::*;

unsafe fn device(name: windows::core::PCWSTR) -> Result<HANDLE, String> {
    CreateFileW(name, (GENERIC_READ | GENERIC_WRITE).0, FILE_SHARE_READ | FILE_SHARE_WRITE, None, OPEN_EXISTING, FILE_FLAGS_AND_ATTRIBUTES(0), None).map_err(|e| e.to_string())
}
unsafe fn press(h: HANDLE, units: &[(u16, u16)]) -> Result<(), String> {
    // small pieces with a breath between them, so it reads as typing
    for part in units.chunks(12) {
        let ev: Vec<INPUT_RECORD> = part.iter().flat_map(|&(vk, ch)| [true, false].map(|down| INPUT_RECORD { EventType: KEY_EVENT as u16, Event: INPUT_RECORD_0 { KeyEvent: KEY_EVENT_RECORD { bKeyDown: down.into(), wRepeatCount: 1, wVirtualKeyCode: vk, wVirtualScanCode: 0, uChar: KEY_EVENT_RECORD_0 { UnicodeChar: ch }, dwControlKeyState: 0 } } })).collect();
        let mut n = 0;
        WriteConsoleInputW(h, &ev, &mut n).map_err(|e| e.to_string())?;
        if n as usize != ev.len() { return Err("The terminal did not take all of it.".into()); }
        std::thread::sleep(Duration::from_millis(12));
    }
    Ok(())
}
fn chars(s: &str) -> Vec<(u16, u16)> { s.encode_utf16().map(|u| (0, u)).collect() }

unsafe fn screen() -> Result<Value, String> {
    let h = device(w!("CONOUT$"))?;
    let mut i = CONSOLE_SCREEN_BUFFER_INFO::default();
    GetConsoleScreenBufferInfo(h, &mut i).map_err(|e| e.to_string())?;
    let (wide, r) = (i.dwSize.X.max(1) as usize, i.srWindow);
    let mut rows = vec![];
    for y in r.Top..=r.Bottom {
        let (mut b, mut n) = (vec![0u16; wide], 0);
        ReadConsoleOutputCharacterW(h, &mut b, COORD { X: 0, Y: y }, &mut n).map_err(|e| e.to_string())?;
        rows.push(String::from_utf16_lossy(&b[..n as usize]).trim_end().to_string());
    }
    while rows.last().is_some_and(|x| x.is_empty()) { rows.pop(); }
    Ok(json!(rows))
}

unsafe fn is_claude(pid: u32) -> bool {
    use windows::Win32::System::Threading::*;
    let Ok(p) = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid) else { return false };
    let (mut b, mut n) = ([0u16; 600], 600u32);
    let ok = QueryFullProcessImageNameW(p, PROCESS_NAME_WIN32, windows::core::PWSTR(b.as_mut_ptr()), &mut n).is_ok();
    let _ = CloseHandle(p);
    ok && String::from_utf16_lossy(&b[..n as usize]).to_lowercase().ends_with("\\claude.exe")
}

fn go(pid: u32) -> Result<Value, String> {
    let mut s = String::new();
    std::io::stdin().read_to_string(&mut s).map_err(|e| e.to_string())?;
    let c: Value = serde_json::from_str(&s).map_err(|e| e.to_string())?;
    unsafe {
        if !is_claude(pid) { return Err("That session has closed.".into()); } // numbers get reused, so never type into some other program
        let _ = FreeConsole();
        AttachConsole(pid).map_err(|e| if e.code() == E_ACCESSDENIED { "That session runs as administrator, so it can only be used at the PC or from Screen.".to_string() } else { "That session has no terminal to type into.".to_string() })?;
        let _ = SetConsoleCtrlHandler(None, true); // a Ctrl+C meant for the session must not end this helper
        match c["op"].as_str().unwrap_or("") {
            "screen" => screen(),
            "type" => {
                let h = device(w!("CONIN$"))?;
                // sent as typing, not as a paste: Claude trusts what a person types more than what they paste
                let text: String = c["text"].as_str().unwrap_or("").replace("\r\n", "\n").chars().filter(|x| !x.is_control() || matches!(x, '\n' | '\t')).collect();
                // a line feed (Ctrl+J) starts a new line without sending
                press(h, &text.encode_utf16().map(|u| (0, u)).collect::<Vec<_>>())?;
                std::thread::sleep(Duration::from_millis(400)); // the session has to take it in before Enter means "send"
                press(h, &[(0x0D, 0x0D)])?;
                Ok(json!(true))
            }
            "keys" => {
                let h = device(w!("CONIN$"))?;
                for k in c["keys"].as_array().into_iter().flatten().filter_map(|k| k.as_str()) {
                    let u = match k {
                        "enter" => vec![(0x0D, 0x0D)], "esc" => vec![(0x1B, 0x1B)], "tab" => vec![(0x09, 0x09)], "space" => vec![(0x20, 0x20)],
                        "up" => chars("\x1b[A"), "down" => chars("\x1b[B"), "right" => chars("\x1b[C"), "left" => chars("\x1b[D"), "shift+tab" => chars("\x1b[Z"),
                        k if k.chars().count() == 1 && !k.chars().all(|x| x.is_control()) => chars(k),
                        _ => return Err(format!("Unknown key {k}")),
                    };
                    press(h, &u)?; std::thread::sleep(Duration::from_millis(60));
                }
                Ok(json!(true))
            }
            _ => Err("Unknown command.".into()),
        }
    }
}
pub fn run(pid: u32) {
    // the answer goes to the pipe we were started with, which survives changing terminals
    let r = go(pid);
    println!("{}", match r { Ok(v) => json!({ "ok": v }), Err(e) => json!({ "error": e }) });
}
