// One monitor in, H.264 out. Frames stay on the graphics card: Desktop Duplication -> video processor (BGRA to NV12, scaling) -> hardware encoder.
use std::mem::ManuallyDrop;
use std::sync::atomic::{AtomicBool, AtomicU32, Ordering::Relaxed};
use std::sync::Arc;
use std::time::{Duration, Instant};
use windows::core::{Interface, Result, GUID};
use windows::Win32::Foundation::*;
use windows::Win32::Graphics::Direct3D::*;
use windows::Win32::Graphics::Direct3D11::*;
use windows::Win32::Graphics::Dxgi::Common::*;
use windows::Win32::Graphics::Dxgi::*;
use windows::Win32::Media::MediaFoundation::*;
use windows::Win32::System::Com::CoTaskMemFree;
use windows::Win32::System::Variant::VARIANT;

#[derive(Clone, Debug, PartialEq, serde::Serialize)]
pub struct Monitor { pub name: String, pub x: i32, pub y: i32, pub w: i32, pub h: i32, pub hz: u32 }

fn wide(s: &[u16]) -> String { String::from_utf16_lossy(&s[..s.iter().position(|c| *c == 0).unwrap_or(s.len())]) }
fn fail(text: &str) -> windows::core::Error { windows::core::Error::new(E_FAIL, text) }

fn outputs() -> Result<Vec<(IDXGIAdapter1, IDXGIOutput1, Monitor)>> {
    let mut all = vec![];
    unsafe {
        let f: IDXGIFactory1 = CreateDXGIFactory1()?;
        let mut a = 0;
        while let Ok(ad) = f.EnumAdapters1(a) {
            a += 1;
            let mut o = 0;
            while let Ok(out) = ad.EnumOutputs(o) {
                o += 1;
                let d = out.GetDesc()?;
                if !d.AttachedToDesktop.as_bool() { continue; }
                let r = d.DesktopCoordinates;
                let mut dm = windows::Win32::Graphics::Gdi::DEVMODEW { dmSize: size_of::<windows::Win32::Graphics::Gdi::DEVMODEW>() as u16, ..Default::default() };
                let _ = windows::Win32::Graphics::Gdi::EnumDisplaySettingsW(windows::core::PCWSTR(d.DeviceName.as_ptr()), windows::Win32::Graphics::Gdi::ENUM_CURRENT_SETTINGS, &mut dm);
                all.push((ad.clone(), out.cast::<IDXGIOutput1>()?, Monitor { name: wide(&d.DeviceName), x: r.left, y: r.top, w: r.right - r.left, h: r.bottom - r.top, hz: dm.dmDisplayFrequency.max(30) }));
            }
        }
    }
    all.sort_by_key(|(_, _, m)| (m.x, m.y));
    Ok(all)
}
pub fn monitors() -> Vec<Monitor> { outputs().map(|v| v.into_iter().map(|x| x.2).collect()).unwrap_or_default() }

/// Changed while running, without restarting the stream.
pub struct Knobs { pub kbps: AtomicU32, pub keyframe: AtomicBool, pub stop: AtomicBool }

pub enum Out<'a> { Frame { key: bool, micros: u64, data: &'a [u8] }, Pointer { visible: bool, x: i32, y: i32 }, Shape { w: u32, h: u32, hx: i32, hy: i32, rgba: &'a [u8] } }

pub struct Wanted { pub monitor: String, pub max_w: u32, pub max_h: u32, pub fps: u32 }

struct Encoder { t: IMFTransform, events: IMFMediaEventGenerator, api: ICodecAPI, need: u32, own_out: bool, _mgr: IMFDXGIDeviceManager }

unsafe fn set(api: &ICodecAPI, id: &GUID, v: VARIANT, must: bool) -> Result<()> {
    match api.SetValue(id, &v) { Err(e) if must => Err(e), _ => Ok(()) }
}

impl Encoder {
    unsafe fn new(dev: &ID3D11Device, w: u32, h: u32, fps: u32, kbps: u32) -> Result<Self> {
        let inn = MFT_REGISTER_TYPE_INFO { guidMajorType: MFMediaType_Video, guidSubtype: MFVideoFormat_NV12 };
        let out = MFT_REGISTER_TYPE_INFO { guidMajorType: MFMediaType_Video, guidSubtype: MFVideoFormat_H264 };
        let (mut list, mut n) = (std::ptr::null_mut(), 0u32);
        MFTEnumEx(MFT_CATEGORY_VIDEO_ENCODER, MFT_ENUM_FLAG_HARDWARE | MFT_ENUM_FLAG_SORTANDFILTER, Some(&inn), Some(&out), &mut list, &mut n)?;
        let acts: Vec<IMFActivate> = std::slice::from_raw_parts_mut(list, n as usize).iter_mut().filter_map(|a| a.take()).collect();
        CoTaskMemFree(Some(list as *const _));
        let mut token = 0; let mut mgr = None;
        MFCreateDXGIDeviceManager(&mut token, &mut mgr)?;
        let mgr = mgr.unwrap(); mgr.ResetDevice(dev, token)?;
        let mut last = fail("This PC has no hardware video encoder.");
        for a in acts { // the one that belongs to this graphics card is the one that accepts it
            match Self::start(&a, &mgr, w, h, fps, kbps) { Ok(e) => return Ok(e), Err(e) => last = e }
        }
        Err(last)
    }
    unsafe fn start(a: &IMFActivate, mgr: &IMFDXGIDeviceManager, w: u32, h: u32, fps: u32, kbps: u32) -> Result<Self> {
        let t: IMFTransform = a.ActivateObject()?;
        t.GetAttributes()?.SetUINT32(&MF_TRANSFORM_ASYNC_UNLOCK, 1)?;
        t.ProcessMessage(MFT_MESSAGE_SET_D3D_MANAGER, mgr.as_raw() as usize)?;
        let api: ICodecAPI = t.cast()?;
        set(&api, &CODECAPI_AVLowLatencyMode, true.into(), false)?;
        set(&api, &CODECAPI_AVEncCommonRateControlMode, (eAVEncCommonRateControlMode_PeakConstrainedVBR.0 as u32).into(), false)?; // a still screen costs almost nothing
        Self::rate(&api, kbps);
        set(&api, &CODECAPI_AVEncMPVDefaultBPictureCount, 0u32.into(), false)?;
        set(&api, &CODECAPI_AVEncMPVGOPSize, (fps * 8).into(), false)?;
        set(&api, &CODECAPI_AVEncCommonQualityVsSpeed, 40u32.into(), false)?;
        let pair = |a: u32, b: u32| ((a as u64) << 32) | b as u64;
        let o = MFCreateMediaType()?;
        o.SetGUID(&MF_MT_MAJOR_TYPE, &MFMediaType_Video)?; o.SetGUID(&MF_MT_SUBTYPE, &MFVideoFormat_H264)?;
        o.SetUINT32(&MF_MT_AVG_BITRATE, kbps * 750)?; o.SetUINT64(&MF_MT_FRAME_SIZE, pair(w, h))?; o.SetUINT64(&MF_MT_FRAME_RATE, pair(fps, 1))?;
        o.SetUINT64(&MF_MT_PIXEL_ASPECT_RATIO, pair(1, 1))?; o.SetUINT32(&MF_MT_INTERLACE_MODE, MFVideoInterlace_Progressive.0 as u32)?; o.SetUINT32(&MF_MT_MPEG2_PROFILE, eAVEncH264VProfile_High.0 as u32)?;
        t.SetOutputType(0, &o, 0)?;
        let i = MFCreateMediaType()?;
        i.SetGUID(&MF_MT_MAJOR_TYPE, &MFMediaType_Video)?; i.SetGUID(&MF_MT_SUBTYPE, &MFVideoFormat_NV12)?;
        i.SetUINT64(&MF_MT_FRAME_SIZE, pair(w, h))?; i.SetUINT64(&MF_MT_FRAME_RATE, pair(fps, 1))?; i.SetUINT64(&MF_MT_PIXEL_ASPECT_RATIO, pair(1, 1))?; i.SetUINT32(&MF_MT_INTERLACE_MODE, MFVideoInterlace_Progressive.0 as u32)?;
        t.SetInputType(0, &i, 0)?;
        let own_out = t.GetOutputStreamInfo(0)?.dwFlags & (MFT_OUTPUT_STREAM_PROVIDES_SAMPLES.0 as u32 | MFT_OUTPUT_STREAM_CAN_PROVIDE_SAMPLES.0 as u32) == 0;
        t.ProcessMessage(MFT_MESSAGE_NOTIFY_BEGIN_STREAMING, 0)?; t.ProcessMessage(MFT_MESSAGE_NOTIFY_START_OF_STREAM, 0)?;
        Ok(Self { events: t.cast()?, api, t, need: 0, own_out, _mgr: mgr.clone() })
    }
    unsafe fn rate(api: &ICodecAPI, kbps: u32) {
        for (id, v) in [(CODECAPI_AVEncCommonMaxBitRate, kbps * 1000), (CODECAPI_AVEncCommonMeanBitRate, kbps * 750), (CODECAPI_AVEncCommonBufferSize, kbps * 250)] { let _ = set(api, &id, v.into(), false); }
    }
    /// Collects finished frames without waiting.
    unsafe fn pump(&mut self, put: &mut dyn FnMut(bool, u64, &[u8])) -> Result<()> {
        loop {
            let e = match self.events.GetEvent(MF_EVENT_FLAG_NO_WAIT) { Ok(e) => e, Err(e) if e.code() == MF_E_NO_EVENTS_AVAILABLE => return Ok(()), Err(e) => return Err(e) };
            let kind = e.GetType()?;
            if kind == METransformNeedInput.0 as u32 { self.need += 1; }
            if kind == METransformHaveOutput.0 as u32 {
                let mut b = MFT_OUTPUT_DATA_BUFFER::default();
                if self.own_out { let s = MFCreateSample()?; s.AddBuffer(&MFCreateMemoryBuffer(4 << 20)?)?; b.pSample = ManuallyDrop::new(Some(s)); }
                let mut bufs = [b]; let mut st = 0;
                let r = self.t.ProcessOutput(0, &mut bufs, &mut st);
                let sample = ManuallyDrop::take(&mut bufs[0].pSample); drop(ManuallyDrop::take(&mut bufs[0].pEvents));
                r?;
                if let Some(s) = sample {
                    let key = s.GetUINT32(&MFSampleExtension_CleanPoint).unwrap_or(0) != 0;
                    let time = s.GetSampleTime().unwrap_or(0) as u64 / 10;
                    let buf = s.ConvertToContiguousBuffer()?;
                    let (mut p, mut len) = (std::ptr::null_mut(), 0);
                    buf.Lock(&mut p, None, Some(&mut len))?;
                    put(key, time, std::slice::from_raw_parts(p, len as usize));
                    buf.Unlock()?;
                }
            }
        }
    }
}
impl Drop for Encoder { fn drop(&mut self) { unsafe { let _ = self.t.ProcessMessage(MFT_MESSAGE_NOTIFY_END_OF_STREAM, 0); let _ = self.t.ProcessMessage(MFT_MESSAGE_COMMAND_FLUSH, 0); if let Ok(s) = self.t.cast::<IMFShutdown>() { let _ = s.Shutdown(); } } } }

const POOL: usize = 6;

/// Streams until told to stop. Returns an error when Windows takes the screen away (lock screen, admin prompt, resolution change): just call it again.
pub fn stream(want: &Wanted, knobs: &Arc<Knobs>, start: Instant, put: &mut dyn FnMut(Out)) -> Result<()> {
    unsafe {
        let (ad, out, _) = outputs()?.into_iter().find(|x| x.2.name == want.monitor).ok_or_else(|| fail("That monitor is gone."))?;
        let (mut dev, mut ctx) = (None, None);
        D3D11CreateDevice(&ad, D3D_DRIVER_TYPE_UNKNOWN, HMODULE::default(), D3D11_CREATE_DEVICE_BGRA_SUPPORT | D3D11_CREATE_DEVICE_VIDEO_SUPPORT, None, D3D11_SDK_VERSION, Some(&mut dev), None, Some(&mut ctx))?;
        let (dev, ctx): (ID3D11Device, ID3D11DeviceContext) = (dev.unwrap(), ctx.unwrap());
        let _ = dev.cast::<ID3D11Multithread>()?.SetMultithreadProtected(true);
        if let Ok(d) = dev.cast::<IDXGIDevice>() { let _ = d.SetGPUThreadPriority(7); } // keeps up while a game is using the card
        let dup = out.DuplicateOutput(&dev)?;
        let d = dup.GetDesc();
        let (sw, sh) = (d.ModeDesc.Width, d.ModeDesc.Height);
        let k = (want.max_w as f64 / sw as f64).min(want.max_h as f64 / sh as f64).min(1.0);
        let (w, h) = (((sw as f64 * k) as u32 / 2 * 2).max(128), ((sh as f64 * k) as u32 / 2 * 2).max(128));
        let fps = want.fps.clamp(10, 144);

        let tex = |fmt, w, h, bind: u32| -> Result<ID3D11Texture2D> {
            let mut t = None;
            dev.CreateTexture2D(&D3D11_TEXTURE2D_DESC { Width: w, Height: h, MipLevels: 1, ArraySize: 1, Format: fmt, SampleDesc: DXGI_SAMPLE_DESC { Count: 1, Quality: 0 }, Usage: D3D11_USAGE_DEFAULT, BindFlags: bind, CPUAccessFlags: 0, MiscFlags: 0 }, None, Some(&mut t))?;
            Ok(t.unwrap())
        };
        let desk = tex(d.ModeDesc.Format, sw, sh, D3D11_BIND_RENDER_TARGET.0 as u32 | D3D11_BIND_SHADER_RESOURCE.0 as u32)?;
        let (vdev, vctx): (ID3D11VideoDevice, ID3D11VideoContext) = (dev.cast()?, ctx.cast()?);
        let rate = DXGI_RATIONAL { Numerator: fps, Denominator: 1 };
        let en = vdev.CreateVideoProcessorEnumerator(&D3D11_VIDEO_PROCESSOR_CONTENT_DESC { InputFrameFormat: D3D11_VIDEO_FRAME_FORMAT_PROGRESSIVE, InputFrameRate: rate, InputWidth: sw, InputHeight: sh, OutputFrameRate: rate, OutputWidth: w, OutputHeight: h, Usage: D3D11_VIDEO_USAGE_OPTIMAL_QUALITY })?;
        let vp = vdev.CreateVideoProcessor(&en, 0)?;
        // full-range RGB in, ordinary TV-range BT.709 out, which is what browsers expect
        vctx.VideoProcessorSetStreamColorSpace(&vp, 0, &D3D11_VIDEO_PROCESSOR_COLOR_SPACE { _bitfield: 0 });
        vctx.VideoProcessorSetOutputColorSpace(&vp, &D3D11_VIDEO_PROCESSOR_COLOR_SPACE { _bitfield: 1 << 2 | 1 << 4 });
        vctx.VideoProcessorSetStreamAutoProcessingMode(&vp, 0, false);
        let mut iv = None;
        vdev.CreateVideoProcessorInputView(&desk, &en, &D3D11_VIDEO_PROCESSOR_INPUT_VIEW_DESC { FourCC: 0, ViewDimension: D3D11_VPIV_DIMENSION_TEXTURE2D, Anonymous: D3D11_VIDEO_PROCESSOR_INPUT_VIEW_DESC_0 { Texture2D: D3D11_TEX2D_VPIV { MipSlice: 0, ArraySlice: 0 } } }, Some(&mut iv))?;
        let mut pool = vec![];
        for _ in 0..POOL {
            let t = tex(DXGI_FORMAT_NV12, w, h, D3D11_BIND_RENDER_TARGET.0 as u32)?;
            let mut ov = None;
            vdev.CreateVideoProcessorOutputView(&t, &en, &D3D11_VIDEO_PROCESSOR_OUTPUT_VIEW_DESC { ViewDimension: D3D11_VPOV_DIMENSION_TEXTURE2D, Anonymous: D3D11_VIDEO_PROCESSOR_OUTPUT_VIEW_DESC_0 { Texture2D: D3D11_TEX2D_VPOV { MipSlice: 0 } } }, Some(&mut ov))?;
            pool.push((t, ov.unwrap()));
        }
        let mut kbps = knobs.kbps.load(Relaxed);
        let mut enc = Encoder::new(&dev, w, h, fps, kbps)?;
        let mut stream0 = D3D11_VIDEO_PROCESSOR_STREAM { Enable: true.into(), pInputSurface: ManuallyDrop::new(iv), ..Default::default() };

        let gap = Duration::from_micros(1_000_000 / fps as u64);
        let (mut turn, mut have, mut fresh, mut repeats) = (0usize, false, false, 0u32);
        let (mut due, mut sent) = (Instant::now(), Instant::now());
        let mut shape = vec![];
        let (desk_was, mut desk_check) = (crate::input::desktop_name(), Instant::now());
        let result = loop {
            if knobs.stop.load(Relaxed) { break Ok(()); }
            if let Err(e) = enc.pump(&mut |key, t, data| put(Out::Frame { key, micros: t, data })) { break Err(e); }
            // take whatever Windows has drawn; wait at most a couple of milliseconds so finished frames leave quickly
            let (mut info, mut res) = (DXGI_OUTDUPL_FRAME_INFO::default(), None);
            match dup.AcquireNextFrame(2, &mut info, &mut res) {
                Ok(()) => {
                    if info.LastMouseUpdateTime != 0 { put(Out::Pointer { visible: info.PointerPosition.Visible.as_bool(), x: info.PointerPosition.Position.x, y: info.PointerPosition.Position.y }); }
                    if info.PointerShapeBufferSize > 0 {
                        shape.resize(info.PointerShapeBufferSize as usize, 0u8);
                        let (mut need, mut si) = (0, DXGI_OUTDUPL_POINTER_SHAPE_INFO::default());
                        if dup.GetFramePointerShape(shape.len() as u32, shape.as_mut_ptr() as *mut _, &mut need, &mut si).is_ok() { let (h, rgba) = pointer(&si, &shape); put(Out::Shape { w: si.Width, h, hx: si.HotSpot.x, hy: si.HotSpot.y, rgba: &rgba }); }
                    }
                    if info.LastPresentTime != 0 || !have { if let Some(r) = res { ctx.CopyResource(&desk, &r.cast::<ID3D11Texture2D>()?); have = true; fresh = true; repeats = 0; } }
                    let _ = dup.ReleaseFrame();
                }
                Err(e) if e.code() == DXGI_ERROR_WAIT_TIMEOUT => {}
                Err(e) => break Err(e),
            }
            // Windows can keep showing the old desktop here after an admin prompt or the lock screen takes over, so look for that directly
            if desk_check.elapsed() > Duration::from_millis(120) { desk_check = Instant::now(); if crate::input::desktop_name() != desk_was { break Err(fail("The screen switched to another desktop.")); } }
            let want_key = knobs.keyframe.load(Relaxed);
            let now = Instant::now();
            // a still screen gets a few more passes to sharpen up, then a slow heartbeat
            let still = !fresh && repeats < fps / 2 || now - sent > Duration::from_millis(250);
            if !have || now < due || enc.need == 0 || !(fresh || still || want_key) { continue; }
            if !fresh { repeats += 1; }
            let bits = knobs.kbps.load(Relaxed);
            if bits != kbps { kbps = bits; Encoder::rate(&enc.api, kbps); }
            if want_key { knobs.keyframe.store(false, Relaxed); let _ = set(&enc.api, &CODECAPI_AVEncVideoForceKeyFrame, 1u32.into(), false); }
            let (t, ov) = &pool[turn]; turn = (turn + 1) % POOL;
            if let Err(e) = vctx.VideoProcessorBlt(&vp, ov, 0, std::slice::from_ref(&stream0)) { break Err(e); }
            let s = MFCreateSample()?;
            s.AddBuffer(&MFCreateDXGISurfaceBuffer(&ID3D11Texture2D::IID, t, 0, false)?)?;
            s.SetSampleTime(start.elapsed().as_micros() as i64 * 10)?; s.SetSampleDuration(gap.as_micros() as i64 * 10)?;
            if let Err(e) = enc.t.ProcessInput(0, &s, 0) { break Err(e); }
            enc.need -= 1; fresh = false; sent = now;
            due = if now - due > gap * 2 { now + gap } else { due + gap };
        };
        ManuallyDrop::drop(&mut stream0.pInputSurface);
        result
    }
}

/// Turns Windows' three pointer formats into plain RGBA.
fn pointer(si: &DXGI_OUTDUPL_POINTER_SHAPE_INFO, b: &[u8]) -> (u32, Vec<u8>) {
    let (w, pitch) = (si.Width as usize, si.Pitch as usize);
    let mono = si.Type == DXGI_OUTDUPL_POINTER_SHAPE_TYPE_MONOCHROME.0 as u32;
    let h = if mono { si.Height as usize / 2 } else { si.Height as usize };
    let mut o = vec![0u8; w * h * 4];
    for y in 0..h { for x in 0..w {
        let i = (y * w + x) * 4;
        if mono {
            let bit = |row: usize| b[row * pitch + x / 8] >> (7 - x % 8) & 1;
            let c: [u8; 4] = match (bit(y), bit(y + h)) { (0, 0) => [0, 0, 0, 255], (0, _) => [255, 255, 255, 255], (_, 0) => [0, 0, 0, 0], _ => [128, 128, 128, 255] }; // the last one inverts the screen; grey is close enough
            o[i..i + 4].copy_from_slice(&c);
        } else {
            let p = &b[y * pitch + x * 4..][..4];
            let a = if si.Type == DXGI_OUTDUPL_POINTER_SHAPE_TYPE_MASKED_COLOR.0 as u32 { if p[3] == 0 { 255 } else if p[0] | p[1] | p[2] == 0 { 0 } else { 160 } } else { p[3] };
            o[i..i + 4].copy_from_slice(&[p[2], p[1], p[0], a]);
        }
    } }
    (h as u32, o)
}
