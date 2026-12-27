// Housecall's screen host: streams the monitors and takes input, on any desktop Windows shows.
mod agent;
mod audio;
mod console;
mod input;
mod service;
mod video;

pub fn data() -> std::path::PathBuf { std::path::PathBuf::from(std::env::var_os("ProgramData").unwrap_or("C:\\ProgramData".into())).join("Housecall") }
pub fn log(text: &str) {
    use std::io::Write;
    eprintln!("{text}");
    let file = data().join("logs").join("host.log");
    if std::fs::metadata(&file).map(|m| m.len() > 1 << 20).unwrap_or(false) { let _ = std::fs::rename(&file, data().join("logs").join("host.old.log")); }
    let now = unsafe { windows::Win32::System::SystemInformation::GetLocalTime() };
    if let Ok(mut f) = std::fs::OpenOptions::new().create(true).append(true).open(file) { let _ = writeln!(f, "{:04}-{:02}-{:02} {:02}:{:02}:{:02} {text}", now.wYear, now.wMonth, now.wDay, now.wHour, now.wMinute, now.wSecond); }
}

fn main() {
    let a: Vec<String> = std::env::args().collect();
    let arg = |i: usize, d: &str| a.get(i).cloned().unwrap_or(d.into());
    match arg(1, "").as_str() {
        "console" => console::run(arg(2, "0").parse().unwrap_or(0)),
        "screen" => service::dispatch(false),
        "web" => service::dispatch(true),
        "agent" => {
            unsafe {
                let _ = windows::Win32::UI::HiDpi::SetProcessDpiAwarenessContext(windows::Win32::UI::HiDpi::DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2);
                let _ = windows::Win32::Media::timeBeginPeriod(1);
                if let Err(e) = windows::Win32::Media::MediaFoundation::MFStartup(windows::Win32::Media::MediaFoundation::MF_VERSION, 0) { return log(&format!("media: {e}")); }
            }
            agent::run(&arg(2, "housecall"), &arg(3, "OW"));
        }
        _ => eprintln!("housecall-host screen|web are started by Windows. See the README."),
    }
}
