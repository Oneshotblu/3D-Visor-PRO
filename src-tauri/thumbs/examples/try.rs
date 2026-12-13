//! Test: run the provider through its COM entry points on a file and write the picture as PNG.
//! cargo run --release --example try -- <model file> <out.png> [size]
use std::ffi::c_void;
use windows::core::{Interface, GUID, HSTRING};
use windows::Win32::Graphics::Gdi::{GetObjectW, BITMAP};
use windows::Win32::System::Com::{CoInitializeEx, IClassFactory, IStream, COINIT_APARTMENTTHREADED, STGM_READ};
use windows::Win32::UI::Shell::PropertiesSystem::IInitializeWithStream;
use windows::Win32::UI::Shell::{IThumbnailProvider, SHCreateStreamOnFileEx};

fn crc32(data: &[u8]) -> u32 {
    let mut c = 0xffff_ffffu32;
    for &b in data {
        c ^= b as u32;
        for _ in 0..8 {
            c = if c & 1 != 0 { 0xedb8_8320 ^ (c >> 1) } else { c >> 1 };
        }
    }
    !c
}

fn png(w: u32, h: u32, bgra: &[u8]) -> Vec<u8> {
    let mut raw = Vec::new();
    for y in 0..h as usize {
        raw.push(0u8);
        for x in 0..w as usize {
            let i = (y * w as usize + x) * 4;
            let a = bgra[i + 3] as u32;
            let un = |v: u8| if a == 0 { 0 } else { ((v as u32 * 255 + a / 2) / a).min(255) as u8 };
            raw.extend_from_slice(&[un(bgra[i + 2]), un(bgra[i + 1]), un(bgra[i]), a as u8]);
        }
    }
    // zlib with stored blocks
    let mut z = vec![0x78, 0x01];
    for (k, chunk) in raw.chunks(65535).enumerate() {
        let last = (k + 1) * 65535 >= raw.len();
        z.push(last as u8);
        z.extend_from_slice(&(chunk.len() as u16).to_le_bytes());
        z.extend_from_slice(&(!(chunk.len() as u16)).to_le_bytes());
        z.extend_from_slice(chunk);
    }
    let (mut s1, mut s2) = (1u32, 0u32);
    for &b in &raw {
        s1 = (s1 + b as u32) % 65521;
        s2 = (s2 + s1) % 65521;
    }
    z.extend_from_slice(&((s2 << 16) | s1).to_be_bytes());
    let mut out = b"\x89PNG\r\n\x1a\n".to_vec();
    let mut chunk = |t: &[u8], d: &[u8]| {
        out.extend_from_slice(&(d.len() as u32).to_be_bytes());
        let mut td = t.to_vec();
        td.extend_from_slice(d);
        out.extend_from_slice(&td);
        out.extend_from_slice(&crc32(&td).to_be_bytes());
    };
    let mut ihdr = Vec::new();
    ihdr.extend_from_slice(&w.to_be_bytes());
    ihdr.extend_from_slice(&h.to_be_bytes());
    ihdr.extend_from_slice(&[8, 6, 0, 0, 0]);
    chunk(b"IHDR", &ihdr);
    chunk(b"IDAT", &z);
    chunk(b"IEND", &[]);
    out
}

fn main() {
    let args: Vec<String> = std::env::args().collect();
    let size: u32 = args.get(3).and_then(|s| s.parse().ok()).unwrap_or(256);
    unsafe {
        let _ = CoInitializeEx(None, COINIT_APARTMENTTHREADED);
        let mut pcf: *mut c_void = std::ptr::null_mut();
        let hr = visor_thumbs::DllGetClassObject(&visor_thumbs::CLSID, &IClassFactory::IID, &mut pcf);
        assert!(hr.is_ok(), "DllGetClassObject {:?}", hr);
        let cf = IClassFactory::from_raw(pcf);
        let init: IInitializeWithStream = cf.CreateInstance(None).expect("CreateInstance");
        let stream: IStream = SHCreateStreamOnFileEx(&HSTRING::from(args[1].as_str()), STGM_READ.0, 0, false, None).expect("stream");
        init.Initialize(&stream, 0).expect("Initialize");
        let tp: IThumbnailProvider = init.cast().unwrap();
        let mut bmp = Default::default();
        let mut alpha = Default::default();
        let t = std::time::Instant::now();
        match tp.GetThumbnail(size, &mut bmp, &mut alpha) {
            Ok(()) => {
                let mut bm = BITMAP::default();
                GetObjectW(bmp.into(), std::mem::size_of::<BITMAP>() as i32, Some(&mut bm as *mut _ as *mut c_void));
                let (w, h) = (bm.bmWidth as u32, bm.bmHeight.unsigned_abs());
                let px = std::slice::from_raw_parts(bm.bmBits as *const u8, (w * h * 4) as usize);
                std::fs::write(&args[2], png(w, h, px)).unwrap();
                println!("ok {}x{} alpha={:?} in {} ms", w, h, alpha, t.elapsed().as_millis());
            }
            Err(e) => println!("no thumbnail: {:?} ({} ms)", e, t.elapsed().as_millis()),
        }
        let _ = GUID::zeroed();
    }
}
