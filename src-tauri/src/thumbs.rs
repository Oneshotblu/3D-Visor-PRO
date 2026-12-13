//! Explorer thumbnails: the small provider DLL travels inside this program, is copied to the
//! user's local app data and registered (current user only) for the chosen extensions.
//! The viewer also saves a picture of every file it opens, which the DLL shows for formats it
//! cannot draw on its own (STEP, IGES, SolidWorks, eDrawings...).

use std::io::{Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};

pub const CLSID: &str = "{6B1E3C52-8F0A-4C9B-9D57-3D5C0F1A7E21}";
const THUMB_IID: &str = "{e357fccd-a995-4576-b01f-234630154e96}";
const BACKUP_VALUE: &str = "Visore3D_Backup";

static DLL: &[u8] = include_bytes!("../thumbs/target/release/visor_thumbs.dll");

/// extensions Windows can show with our provider (3MF already has the one in Windows)
pub const THUMB_EXTS: &[&str] = &["step", "stp", "iges", "igs", "brep", "sldprt", "sldasm", "slddrw", "stl", "obj", "ply", "glb", "gltf", "epub", "easm", "eprt", "edrw", "blend", "3dvp"];

pub fn local_dir() -> PathBuf {
    let base = std::env::var_os("LOCALAPPDATA").map(PathBuf::from).unwrap_or_else(std::env::temp_dir);
    base.join("3D Visor PRO")
}

pub fn cache_dir() -> PathBuf {
    local_dir().join("thumbs")
}

/// FNV-1a over size + first and last 64 KiB (the DLL computes the same from Explorer's stream)
pub fn file_key(path: &str) -> Option<u64> {
    let mut f = std::fs::File::open(path).ok()?;
    let len = f.metadata().ok()?.len();
    let n = len.min(65536) as usize;
    let mut head = vec![0u8; n];
    f.read_exact(&mut head).ok()?;
    let mut tail = vec![0u8; n];
    f.seek(SeekFrom::Start(len - n as u64)).ok()?;
    f.read_exact(&mut tail).ok()?;
    let mut h: u64 = 0xcbf29ce484222325;
    let mut eat = |b: &[u8]| {
        for &x in b {
            h ^= x as u64;
            h = h.wrapping_mul(0x100000001b3);
        }
    };
    eat(&len.to_le_bytes());
    eat(&head);
    eat(&tail);
    Some(h)
}

/// save the viewer's picture of a file: PNG (recent files list) + raw pixels (Explorer)
pub fn save(path: &str, png: &[u8], px: &[u8]) -> Result<(), String> {
    let key = file_key(path).ok_or("file non leggibile")?;
    let dir = cache_dir();
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    std::fs::write(dir.join(format!("{:016x}.png", key)), png).map_err(|e| e.to_string())?;
    if px.len() > 12 {
        std::fs::write(dir.join(format!("{:016x}.px", key)), px).map_err(|e| e.to_string())?;
    }
    prune(&dir);
    Ok(())
}

pub fn load(path: &str) -> Option<Vec<u8>> {
    let key = file_key(path)?;
    std::fs::read(cache_dir().join(format!("{:016x}.png", key))).ok()
}

/// keep the cache small: at most ~2000 pictures, oldest go first
fn prune(dir: &Path) {
    let Ok(rd) = std::fs::read_dir(dir) else { return };
    let mut files: Vec<(std::time::SystemTime, PathBuf)> = rd
        .flatten()
        .filter_map(|e| Some((e.metadata().ok()?.modified().ok()?, e.path())))
        .collect();
    if files.len() <= 4000 {
        return;
    }
    files.sort();
    for (_, p) in files.iter().take(files.len() - 4000) {
        let _ = std::fs::remove_file(p);
    }
}

#[cfg(windows)]
mod imp {
    use super::*;
    use winreg::enums::*;
    use winreg::RegKey;

    fn dll_path() -> PathBuf {
        local_dir().join("shell").join(format!("visor_thumbs_{}.dll", env!("CARGO_PKG_VERSION")))
    }

    fn ensure_dll() -> std::io::Result<PathBuf> {
        let p = dll_path();
        let same = std::fs::metadata(&p).map(|m| m.len() == DLL.len() as u64).unwrap_or(false);
        if !same {
            std::fs::create_dir_all(p.parent().unwrap())?;
            std::fs::write(&p, DLL)?;
        }
        Ok(p)
    }

    fn shellex_key(ext: &str) -> String {
        format!(r"Software\Classes\.{}\ShellEx\{}", ext, THUMB_IID)
    }

    pub fn status(exts: &[String]) -> Vec<bool> {
        let hkcu = RegKey::predef(HKEY_CURRENT_USER);
        exts.iter()
            .map(|e| {
                hkcu.open_subkey(shellex_key(&e.to_ascii_lowercase()))
                    .and_then(|k| k.get_value::<String, _>(""))
                    .map(|v| v.eq_ignore_ascii_case(CLSID))
                    .unwrap_or(false)
            })
            .collect()
    }

    fn register_server() -> std::io::Result<()> {
        let dll = ensure_dll()?;
        let hkcu = RegKey::predef(HKEY_CURRENT_USER);
        let (k, _) = hkcu.create_subkey(format!(r"Software\Classes\CLSID\{}", CLSID))?;
        k.set_value("", &"3D Visor PRO - miniature dei modelli 3D")?;
        let (s, _) = k.create_subkey("InprocServer32")?;
        s.set_value("", &dll.to_string_lossy().to_string())?;
        s.set_value("ThreadingModel", &"Apartment")?;
        Ok(())
    }

    pub fn apply(enable: &[String], disable: &[String]) -> Result<String, String> {
        let hkcu = RegKey::predef(HKEY_CURRENT_USER);
        if !enable.is_empty() {
            register_server().map_err(|e| format!("impossibile preparare le miniature: {}", e))?;
        }
        for e in enable {
            let ext = e.to_ascii_lowercase();
            let (k, _) = hkcu.create_subkey(shellex_key(&ext)).map_err(|e| e.to_string())?;
            let cur: String = k.get_value("").unwrap_or_default();
            if !cur.is_empty() && !cur.eq_ignore_ascii_case(CLSID) {
                let _ = k.set_value(BACKUP_VALUE, &cur);
            }
            k.set_value("", &CLSID).map_err(|e| e.to_string())?;
        }
        for e in disable {
            let ext = e.to_ascii_lowercase();
            if let Ok(k) = hkcu.open_subkey_with_flags(shellex_key(&ext), KEY_ALL_ACCESS) {
                let cur: String = k.get_value("").unwrap_or_default();
                if cur.eq_ignore_ascii_case(CLSID) {
                    match k.get_value::<String, _>(BACKUP_VALUE) {
                        Ok(b) if !b.is_empty() => {
                            let _ = k.set_value("", &b);
                            let _ = k.delete_value(BACKUP_VALUE);
                        }
                        _ => {
                            drop(k);
                            if let Ok(se) = hkcu.open_subkey_with_flags(format!(r"Software\Classes\.{}\ShellEx", ext), KEY_ALL_ACCESS) {
                                let _ = se.delete_subkey_all(THUMB_IID);
                            }
                        }
                    }
                }
            }
        }
        // nothing left: take the server away too
        let all: Vec<String> = THUMB_EXTS.iter().map(|s| s.to_string()).collect();
        if !status(&all).iter().any(|&b| b) {
            let _ = hkcu.delete_subkey_all(format!(r"Software\Classes\CLSID\{}", CLSID));
        }
        crate::assoc::notify();
        Ok(if enable.is_empty() && disable.is_empty() { "Nessuna modifica.".into() } else { "Fatto: miniature aggiornate per il tuo utente.".into() })
    }

    /// after an update the DLL of the new version takes over
    pub fn heal() {
        let hkcu = RegKey::predef(HKEY_CURRENT_USER);
        let Ok(k) = hkcu.open_subkey(format!(r"Software\Classes\CLSID\{}\InprocServer32", CLSID)) else { return };
        let cur: String = k.get_value("").unwrap_or_default();
        if cur != dll_path().to_string_lossy() || !Path::new(&cur).is_file() {
            let _ = register_server();
            crate::assoc::notify();
        }
    }

    pub fn unregister_all() {
        let all: Vec<String> = THUMB_EXTS.iter().map(|s| s.to_string()).collect();
        let _ = apply(&[], &all);
        let hkcu = RegKey::predef(HKEY_CURRENT_USER);
        let _ = hkcu.delete_subkey_all(format!(r"Software\Classes\CLSID\{}", CLSID));
    }
}

#[cfg(windows)]
pub use imp::*;

#[cfg(not(windows))]
mod imp_other {
    pub fn status(exts: &[String]) -> Vec<bool> {
        vec![false; exts.len()]
    }
    pub fn apply(_: &[String], _: &[String]) -> Result<String, String> {
        Err("Disponibile solo su Windows.".into())
    }
    pub fn heal() {}
    pub fn unregister_all() {}
}

#[cfg(not(windows))]
pub use imp_other::*;
