// Two Windows services from one file:
//   HousecallScreen (the system account) keeps the agent running in whichever session has the PC's own screen, signed in or not.
//   HousecallWeb (its own account with no special rights) keeps the web server running. Only it may talk to the agent.
use crate::log;
use std::sync::atomic::{AtomicBool, Ordering::Relaxed};
use std::time::Duration;
use windows::core::{w, HSTRING, PCWSTR, PWSTR};
use windows::Win32::Foundation::*;
use windows::Win32::Security::*;
use windows::Win32::System::JobObjects::*;
use windows::Win32::System::RemoteDesktop::WTSGetActiveConsoleSessionId;
use windows::Win32::System::Services::*;
use windows::Win32::System::Threading::*;

static STOP: AtomicBool = AtomicBool::new(false);
static WEB: AtomicBool = AtomicBool::new(false);

unsafe extern "system" fn control(code: u32, _: u32, _: *mut core::ffi::c_void, _: *mut core::ffi::c_void) -> u32 {
    if code == SERVICE_CONTROL_STOP || code == SERVICE_CONTROL_SHUTDOWN { STOP.store(true, Relaxed); }
    0
}
unsafe extern "system" fn service_main(_: u32, _: *mut PWSTR) {
    let Ok(h) = RegisterServiceCtrlHandlerExW(w!("Housecall"), Some(control), None) else { return };
    let state = |s: SERVICE_STATUS_CURRENT_STATE| { let _ = SetServiceStatus(h, &SERVICE_STATUS { dwServiceType: SERVICE_WIN32_OWN_PROCESS, dwCurrentState: s, dwControlsAccepted: SERVICE_ACCEPT_STOP | SERVICE_ACCEPT_SHUTDOWN, ..Default::default() }); };
    state(SERVICE_RUNNING);
    if WEB.load(Relaxed) { web() } else { screen() }
    state(SERVICE_STOPPED);
}
pub fn dispatch(web: bool) {
    WEB.store(web, Relaxed);
    let mut name: Vec<u16> = "Housecall\0".encode_utf16().collect();
    let t = [SERVICE_TABLE_ENTRYW { lpServiceName: PWSTR(name.as_mut_ptr()), lpServiceProc: Some(service_main) }, SERVICE_TABLE_ENTRYW::default()];
    if let Err(e) = unsafe { StartServiceCtrlDispatcherW(t.as_ptr()) } { eprintln!("This part is started by Windows as a service: {e}"); }
}

/// Everything started from here ends with the service.
unsafe fn job() -> Option<HANDLE> {
    let j = CreateJobObjectW(None, PCWSTR::null()).ok()?;
    let mut l = JOBOBJECT_EXTENDED_LIMIT_INFORMATION::default(); l.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE | JOB_OBJECT_LIMIT_SILENT_BREAKAWAY_OK;
    SetInformationJobObject(j, JobObjectExtendedLimitInformation, &l as *const _ as *const _, size_of_val(&l) as u32).ok()?;
    Some(j)
}

unsafe fn launch(session: u32, line: &str) -> windows::core::Result<PROCESS_INFORMATION> {
    let mut own = HANDLE::default(); OpenProcessToken(GetCurrentProcess(), TOKEN_ALL_ACCESS, &mut own)?;
    let mut t = HANDLE::default(); let r = DuplicateTokenEx(own, TOKEN_ALL_ACCESS, None, SecurityImpersonation, TokenPrimary, &mut t); let _ = CloseHandle(own); r?;
    SetTokenInformation(t, TokenSessionId, &session as *const _ as *const _, 4)?;
    let mut desk: Vec<u16> = "winsta0\\default\0".encode_utf16().collect();
    let si = STARTUPINFOW { cb: size_of::<STARTUPINFOW>() as u32, lpDesktop: PWSTR(desk.as_mut_ptr()), ..Default::default() };
    let mut cmd: Vec<u16> = line.encode_utf16().chain([0]).collect();
    let mut pi = PROCESS_INFORMATION::default();
    let r = CreateProcessAsUserW(Some(t), None, Some(PWSTR(cmd.as_mut_ptr())), None, None, false, CREATE_NO_WINDOW | HIGH_PRIORITY_CLASS, None, None, &si, &mut pi);
    let _ = CloseHandle(t); r.map(|_| pi)
}
fn screen() {
    unsafe {
        let args: Vec<String> = std::env::args().collect();
        let exe = std::env::current_exe().unwrap_or_default();
        let Some(j) = job() else { return log("no job object") };
        // a session number can be given for testing on a desktop nobody is using
        let fixed = args.get(3).and_then(|s| s.parse::<u32>().ok());
        let line = format!("\"{}\" agent {} {}", exe.display(), args.get(4).map(|s| s.as_str()).unwrap_or("housecall"), args.get(2).map(|s| s.as_str()).unwrap_or("SY"));
        let mut now: Option<(u32, PROCESS_INFORMATION)> = None;
        while !STOP.load(Relaxed) {
            let s = fixed.unwrap_or_else(|| WTSGetActiveConsoleSessionId());
            if let Some((was, p)) = &now {
                let ended = WaitForSingleObject(p.hProcess, 0) == WAIT_OBJECT_0;
                if ended || *was != s { if !ended { let _ = TerminateProcess(p.hProcess, 0); } let _ = CloseHandle(p.hProcess); let _ = CloseHandle(p.hThread); now = None; }
            }
            if now.is_none() && s != u32::MAX {
                match launch(s, &line) { Ok(p) => { let _ = AssignProcessToJobObject(j, p.hProcess); log(&format!("screen agent running in session {s}")); now = Some((s, p)); } Err(e) => { log(&format!("agent: {e}")); std::thread::sleep(Duration::from_secs(3)); } }
            }
            std::thread::sleep(Duration::from_millis(400));
        }
        if let Some((_, p)) = now { let _ = TerminateProcess(p.hProcess, 0); }
    }
}
fn web() {
    use std::os::windows::process::CommandExt;
    unsafe {
        let Some(j) = job() else { return log("no job object") };
        let dir = std::env::current_exe().ok().and_then(|p| p.parent().map(|p| p.to_path_buf())).unwrap_or_default();
        while !STOP.load(Relaxed) {
            let out = std::fs::OpenOptions::new().create(true).append(true).open(crate::data().join("logs").join("web.log"));
            let mut c = std::process::Command::new(dir.join("node.exe"));
            c.arg(dir.join("web").join("front.js")).current_dir(dir.join("web")).creation_flags(CREATE_NO_WINDOW.0);
            if let Ok(f) = out { if let Ok(g) = f.try_clone() { c.stdout(f).stderr(g); } }
            match c.spawn() {
                Ok(mut p) => {
                    use std::os::windows::io::AsRawHandle;
                    let _ = AssignProcessToJobObject(j, HANDLE(p.as_raw_handle()));
                    loop { if STOP.load(Relaxed) { let _ = p.kill(); break; } if let Ok(Some(x)) = p.try_wait() { log(&format!("web server ended: {x}")); break; } std::thread::sleep(Duration::from_millis(300)); }
                }
                Err(e) => log(&format!("web server: {e}")),
            }
            if !STOP.load(Relaxed) { std::thread::sleep(Duration::from_secs(2)); }
        }
    }
}
#[allow(dead_code)]
fn _h(_: HSTRING) {}
