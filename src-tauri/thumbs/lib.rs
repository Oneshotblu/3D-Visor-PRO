//! 3D Visor PRO thumbnail provider for Windows Explorer.
//!
//! Explorer hands us the file as a stream. We answer with:
//! 1. the picture 3D Visor PRO saved the last time it opened this very file (any format), or
//! 2. a small drawing of the mesh for STL, OBJ, PLY and GLB files, or
//! 3. the preview Blender stores inside .blend files.
//! Anything else gets no thumbnail (Explorer shows the normal icon).
#![allow(non_snake_case)]

use std::ffi::c_void;
use std::sync::atomic::{AtomicI32, Ordering};
use std::sync::Mutex;
use windows::core::{implement, Interface, Ref, Result, GUID, HRESULT};
use windows::Win32::Foundation::{CLASS_E_CLASSNOTAVAILABLE, CLASS_E_NOAGGREGATION, E_FAIL, S_FALSE, S_OK};
use windows::Win32::Graphics::Gdi::{CreateDIBSection, BITMAPINFO, BITMAPINFOHEADER, BI_RGB, DIB_RGB_COLORS, HBITMAP};
use windows::Win32::System::Com::{IClassFactory, IClassFactory_Impl, IStream, STATFLAG_NONAME, STATSTG, STREAM_SEEK_SET};
use windows::Win32::UI::Shell::PropertiesSystem::{IInitializeWithStream, IInitializeWithStream_Impl};
use windows::Win32::UI::Shell::{IThumbnailProvider, IThumbnailProvider_Impl, WTSAT_ARGB, WTS_ALPHATYPE};

/// {6B1E3C52-8F0A-4C9B-9D57-3D5C0F1A7E21}
pub const CLSID: GUID = GUID::from_u128(0x6b1e3c52_8f0a_4c9b_9d57_3d5c0f1a7e21);

static LOCKS: AtomicI32 = AtomicI32::new(0);
static OBJECTS: AtomicI32 = AtomicI32::new(0);

// ---------------------------------------------------------------- COM plumbing

#[implement(IClassFactory)]
struct Factory;

impl IClassFactory_Impl for Factory_Impl {
    fn CreateInstance(&self, outer: Ref<windows::core::IUnknown>, riid: *const GUID, ppv: *mut *mut c_void) -> Result<()> {
        unsafe { *ppv = std::ptr::null_mut() };
        if !outer.is_null() {
            return Err(CLASS_E_NOAGGREGATION.into());
        }
        let p: IThumbnailProvider = Provider { stream: Mutex::new(None) }.into();
        unsafe { p.query(riid, ppv).ok() }
    }
    fn LockServer(&self, lock: windows::core::BOOL) -> Result<()> {
        if lock.as_bool() {
            LOCKS.fetch_add(1, Ordering::SeqCst);
        } else {
            LOCKS.fetch_sub(1, Ordering::SeqCst);
        }
        Ok(())
    }
}

#[implement(IThumbnailProvider, IInitializeWithStream)]
struct Provider {
    stream: Mutex<Option<IStream>>,
}

impl IInitializeWithStream_Impl for Provider_Impl {
    fn Initialize(&self, pstream: Ref<IStream>, _mode: u32) -> Result<()> {
        let s = pstream.ok()?;
        *self.stream.lock().unwrap() = Some(s.clone());
        OBJECTS.fetch_add(1, Ordering::SeqCst);
        Ok(())
    }
}

impl IThumbnailProvider_Impl for Provider_Impl {
    fn GetThumbnail(&self, cx: u32, phbmp: *mut HBITMAP, pdwalpha: *mut WTS_ALPHATYPE) -> Result<()> {
        let stream = self.stream.lock().unwrap().take().ok_or(windows::core::Error::from(E_FAIL))?;
        OBJECTS.fetch_sub(1, Ordering::SeqCst);
        let cx = cx.clamp(16, 1024);
        let img = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| make_thumbnail(&stream, cx))).ok().flatten();
        let Some(img) = img else { return Err(E_FAIL.into()) };
        unsafe {
            let bmp = to_hbitmap(&img)?;
            *phbmp = bmp;
            *pdwalpha = WTSAT_ARGB;
        }
        Ok(())
    }
}

#[no_mangle]
pub unsafe extern "system" fn DllGetClassObject(rclsid: *const GUID, riid: *const GUID, ppv: *mut *mut c_void) -> HRESULT {
    if ppv.is_null() || rclsid.is_null() {
        return E_FAIL;
    }
    *ppv = std::ptr::null_mut();
    if *rclsid != CLSID {
        return CLASS_E_CLASSNOTAVAILABLE;
    }
    let f: IClassFactory = Factory.into();
    f.query(riid, ppv)
}

#[no_mangle]
pub extern "system" fn DllCanUnloadNow() -> HRESULT {
    if LOCKS.load(Ordering::SeqCst) <= 0 && OBJECTS.load(Ordering::SeqCst) <= 0 {
        S_OK
    } else {
        S_FALSE
    }
}

// ---------------------------------------------------------------- pictures

/// premultiplied BGRA, top-down
pub struct Image {
    pub w: u32,
    pub h: u32,
    pub px: Vec<u8>,
}

unsafe fn to_hbitmap(img: &Image) -> Result<HBITMAP> {
    let mut bmi = BITMAPINFO::default();
    bmi.bmiHeader = BITMAPINFOHEADER {
        biSize: std::mem::size_of::<BITMAPINFOHEADER>() as u32,
        biWidth: img.w as i32,
        biHeight: -(img.h as i32),
        biPlanes: 1,
        biBitCount: 32,
        biCompression: BI_RGB.0,
        ..Default::default()
    };
    let mut bits: *mut c_void = std::ptr::null_mut();
    let bmp = CreateDIBSection(None, &bmi, DIB_RGB_COLORS, &mut bits, None, 0)?;
    if bits.is_null() {
        return Err(E_FAIL.into());
    }
    std::ptr::copy_nonoverlapping(img.px.as_ptr(), bits as *mut u8, img.px.len());
    Ok(bmp)
}

fn read_all(stream: &IStream) -> Option<Vec<u8>> {
    unsafe {
        let mut st = STATSTG::default();
        let size = if stream.Stat(&mut st, STATFLAG_NONAME).is_ok() { st.cbSize } else { 0 };
        if size > 768 * 1024 * 1024 {
            return None;
        }
        let _ = stream.Seek(0, STREAM_SEEK_SET, None);
        let mut out: Vec<u8> = Vec::with_capacity(size as usize);
        let mut buf = vec![0u8; 1 << 20];
        loop {
            let mut got = 0u32;
            let hr = stream.Read(buf.as_mut_ptr() as *mut c_void, buf.len() as u32, Some(&mut got));
            if hr.is_err() {
                return None;
            }
            if got == 0 {
                break;
            }
            out.extend_from_slice(&buf[..got as usize]);
            if out.len() > 768 * 1024 * 1024 {
                return None;
            }
        }
        Some(out)
    }
}

/// Same key as the viewer uses when it saves a picture: FNV-1a over size + first and last 64 KiB.
pub fn content_key(data: &[u8]) -> u64 {
    let mut h: u64 = 0xcbf29ce484222325;
    let mut eat = |b: &[u8]| {
        for &x in b {
            h ^= x as u64;
            h = h.wrapping_mul(0x100000001b3);
        }
    };
    eat(&(data.len() as u64).to_le_bytes());
    let n = data.len().min(65536);
    eat(&data[..n]);
    eat(&data[data.len() - n..]);
    h
}

fn cache_dir() -> Option<std::path::PathBuf> {
    let la = std::env::var_os("LOCALAPPDATA")?;
    Some(std::path::Path::new(&la).join("3D Visor PRO").join("thumbs"))
}

fn from_cache(key: u64) -> Option<Image> {
    let p = cache_dir()?.join(format!("{:016x}.px", key));
    let b = std::fs::read(p).ok()?;
    if b.len() < 12 || &b[..4] != b"VPX1" {
        return None;
    }
    let w = u32::from_le_bytes(b[4..8].try_into().ok()?);
    let h = u32::from_le_bytes(b[8..12].try_into().ok()?);
    if w == 0 || h == 0 || w > 4096 || h > 4096 || b.len() < 12 + (w * h * 4) as usize {
        return None;
    }
    Some(Image { w, h, px: b[12..12 + (w * h * 4) as usize].to_vec() })
}

/// fit inside cx × cx keeping proportions (box filter when shrinking)
fn fit(img: &Image, cx: u32) -> Image {
    let s = (cx as f32 / img.w.max(img.h) as f32).min(1.0);
    let w = ((img.w as f32 * s).round() as u32).max(1);
    let h = ((img.h as f32 * s).round() as u32).max(1);
    if w == img.w && h == img.h {
        return Image { w, h, px: img.px.clone() };
    }
    let mut px = vec![0u8; (w * h * 4) as usize];
    for y in 0..h {
        let y0 = (y as f32 / s) as u32;
        let y1 = (((y + 1) as f32 / s) as u32).clamp(y0 + 1, img.h);
        for x in 0..w {
            let x0 = (x as f32 / s) as u32;
            let x1 = (((x + 1) as f32 / s) as u32).clamp(x0 + 1, img.w);
            let mut acc = [0u32; 4];
            let mut n = 0u32;
            for yy in y0..y1.min(img.h) {
                for xx in x0..x1.min(img.w) {
                    let i = ((yy * img.w + xx) * 4) as usize;
                    for k in 0..4 {
                        acc[k] += img.px[i + k] as u32;
                    }
                    n += 1;
                }
            }
            let o = ((y * w + x) * 4) as usize;
            for k in 0..4 {
                px[o + k] = (acc[k] / n.max(1)) as u8;
            }
        }
    }
    Image { w, h, px }
}

fn make_thumbnail(stream: &IStream, cx: u32) -> Option<Image> {
    let data = read_all(stream)?;
    if data.is_empty() {
        return None;
    }
    if let Some(img) = from_cache(content_key(&data)) {
        return Some(fit(&img, cx));
    }
    if data.starts_with(b"BLENDER") {
        return blend_preview(&data).map(|i| fit(&i, cx));
    }
    let mesh = mesh::read_any(&data)?;
    render::draw(&mesh, cx)
}

/// The preview Blender keeps in the TEST block (uncompressed files only).
fn blend_preview(d: &[u8]) -> Option<Image> {
    if d.len() < 12 {
        return None;
    }
    let ptr = if d[7] == b'-' { 8 } else { 4 };
    let le = d[8] == b'v';
    let rd = |o: usize| -> Option<u32> {
        let b: [u8; 4] = d.get(o..o + 4)?.try_into().ok()?;
        Some(if le { u32::from_le_bytes(b) } else { u32::from_be_bytes(b) })
    };
    let mut o = 12usize;
    let head = 16 + ptr; // code, size, old pointer, sdna, count
    while o + head <= d.len() {
        let code = &d[o..o + 4];
        let size = rd(o + 4)? as usize;
        let body = o + head;
        if code == b"TEST" && body + 8 <= d.len() {
            let w = rd(body)?;
            let h = rd(body + 4)?;
            let n = (w * h * 4) as usize;
            if w == 0 || h == 0 || w > 1024 || h > 1024 || body + 8 + n > d.len() {
                return None;
            }
            let src = &d[body + 8..body + 8 + n];
            // RGBA, bottom-up -> premultiplied BGRA, top-down
            let mut px = vec![0u8; n];
            for y in 0..h {
                for x in 0..w {
                    let s = (((h - 1 - y) * w + x) * 4) as usize;
                    let t = ((y * w + x) * 4) as usize;
                    let a = src[s + 3] as u32;
                    px[t] = (src[s + 2] as u32 * a / 255) as u8;
                    px[t + 1] = (src[s + 1] as u32 * a / 255) as u8;
                    px[t + 2] = (src[s] as u32 * a / 255) as u8;
                    px[t + 3] = a as u8;
                }
            }
            return Some(Image { w, h, px });
        }
        if code == b"ENDB" {
            break;
        }
        o = body + size;
    }
    None
}

pub mod mesh;
pub mod render;
