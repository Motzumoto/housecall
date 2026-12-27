// Whatever the PC is playing, as 10 ms Opus packets. Follows the default device when it changes.
use std::sync::atomic::{AtomicBool, Ordering::Relaxed};
use std::time::{Duration, Instant};
use unsafe_libopus::*;
use windows::core::{Result, GUID};
use windows::Win32::Media::Audio::*;
use windows::Win32::Media::KernelStreaming::WAVE_FORMAT_EXTENSIBLE;
use windows::Win32::System::Com::*;

const RATE: u32 = 48_000;
const FRAME: usize = 480;

unsafe fn once(stop: &AtomicBool, start: Instant, put: &mut dyn FnMut(u64, &[u8])) -> Result<()> {
    let en: IMMDeviceEnumerator = CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_ALL)?;
    let dev = en.GetDefaultAudioEndpoint(eRender, eConsole)?;
    let id = dev.GetId()?.to_string().unwrap_or_default();
    let client: IAudioClient = dev.Activate(CLSCTX_ALL, None)?;
    let f = WAVEFORMATEXTENSIBLE {
        Format: WAVEFORMATEX { wFormatTag: WAVE_FORMAT_EXTENSIBLE as u16, nChannels: 2, nSamplesPerSec: RATE, nAvgBytesPerSec: RATE * 8, nBlockAlign: 8, wBitsPerSample: 32, cbSize: 22 },
        Samples: WAVEFORMATEXTENSIBLE_0 { wValidBitsPerSample: 32 }, dwChannelMask: 3, SubFormat: GUID::from_u128(0x00000003_0000_0010_8000_00aa00389b71),
    };
    client.Initialize(AUDCLNT_SHAREMODE_SHARED, AUDCLNT_STREAMFLAGS_LOOPBACK | AUDCLNT_STREAMFLAGS_AUTOCONVERTPCM | AUDCLNT_STREAMFLAGS_SRC_DEFAULT_QUALITY, 1_000_000, 0, &f as *const _ as *const _, None)?;
    let cap: IAudioCaptureClient = client.GetService()?;
    client.Start()?;
    crate::log(&format!("sound: listening to {id}"));
    let mut heard = false;
    let mut e = 0;
    let enc = opus_encoder_create(RATE as i32, 2, OPUS_APPLICATION_RESTRICTED_LOWDELAY, &mut e);
    opus_encoder_ctl!(enc, OPUS_SET_BITRATE_REQUEST, 160_000);
    let mut pcm: Vec<f32> = Vec::with_capacity(RATE as usize);
    let mut out = [0u8; 1500];
    let (began, mut made, mut check, base) = (Instant::now(), 0u64, Instant::now(), start.elapsed().as_micros() as u64);
    let r = loop {
        if stop.load(Relaxed) { break Ok(()); }
        std::thread::sleep(Duration::from_millis(4));
        loop {
            let n = match cap.GetNextPacketSize() { Ok(n) => n, Err(e) => { opus_encoder_destroy(enc); return Err(e); } };
            if n == 0 { break; }
            let (mut p, mut frames, mut flags) = (std::ptr::null_mut(), 0, 0);
            cap.GetBuffer(&mut p, &mut frames, &mut flags, None, None)?;
            if !heard && flags & AUDCLNT_BUFFERFLAGS_SILENT.0 as u32 == 0 && std::slice::from_raw_parts(p as *const f32, frames as usize * 2).iter().any(|x| x.abs() > 1e-5) { heard = true; crate::log("sound: hearing the PC"); }
            if flags & AUDCLNT_BUFFERFLAGS_SILENT.0 as u32 != 0 { pcm.resize(pcm.len() + frames as usize * 2, 0.0); } else { pcm.extend_from_slice(std::slice::from_raw_parts(p as *const f32, frames as usize * 2)); }
            cap.ReleaseBuffer(frames)?;
        }
        // Windows sends nothing at all while the PC is quiet, so fill the gap to keep time
        let due = began.elapsed().as_micros() as u64 * RATE as u64 / 1_000_000 / FRAME as u64;
        if due > made + 3 && pcm.len() < FRAME * 2 { pcm.resize((due - made - 2) as usize * FRAME * 2, 0.0); }
        while pcm.len() >= FRAME * 2 {
            let n = opus_encode_float(enc, pcm.as_ptr(), FRAME as i32, out.as_mut_ptr(), out.len() as i32);
            pcm.drain(..FRAME * 2); made += 1;
            if n > 0 { put(base + made * 10_000, &out[..n as usize]); } // evenly spaced, or the phone hears gaps
        }
        if check.elapsed() > Duration::from_secs(2) {
            check = Instant::now();
            if en.GetDefaultAudioEndpoint(eRender, eConsole).and_then(|d| d.GetId()).map(|i| i.to_string().unwrap_or_default() != id).unwrap_or(true) { break Ok(()); }
        }
    };
    opus_encoder_destroy(enc); let _ = client.Stop();
    r
}
pub fn listen(stop: &AtomicBool, start: Instant, put: &mut dyn FnMut(u64, &[u8])) {
    unsafe { let _ = CoInitializeEx(None, COINIT_MULTITHREADED); }
    let mut said = false;
    while !stop.load(Relaxed) {
        if let Err(e) = unsafe { once(stop, start, put) } { if !said { said = true; crate::log(&format!("sound: {e}")); } std::thread::sleep(Duration::from_secs(1)); }
    }
}
