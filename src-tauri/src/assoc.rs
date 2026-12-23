//! Windows file associations: each extension can be registered or removed on its own,
//! for the current user (HKCU) or for every user of the PC (HKLM, needs administrator rights).

use serde::Serialize;

pub const APP_NAME: &str = "3D Visor PRO";
const OLD_APP_NAME: &str = "Visore 3D";
const CAP_PATH: &str = r"Software\Visore3D\Capabilities";
const BACKUP_VALUE: &str = "Visore3D_Backup";

pub fn progid(ext: &str) -> String {
    format!("Visore3D.{}", ext.to_ascii_lowercase())
}

pub fn describe(ext: &str) -> &'static str {
    match ext {
        "step" | "stp" => "Modello STEP",
        "iges" | "igs" => "Modello IGES",
        "brep" => "Modello BREP",
        "sldprt" => "Parte SolidWorks",
        "sldasm" => "Assieme SolidWorks",
        "slddrw" => "Tavola SolidWorks",
        "easm" => "Assieme eDrawings",
        "eprt" => "Parte eDrawings",
        "edrw" => "Tavola eDrawings",
        "blend" => "File Blender",
        "stl" => "Modello STL",
        "3mf" => "Modello 3MF",
        "obj" => "Modello OBJ",
        "ply" => "Modello PLY",
        "glb" => "Modello glTF binario",
        "gltf" => "Modello glTF",
        "epub" => "Libro EPUB",
        "sc" => "Progetto SolidCraft",
        "3dvp" => "Progetto 3D Visor PRO",
        _ => "Modello 3D",
    }
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct AssocEntry {
    pub ext: String,
    pub user: bool,
    pub machine: bool,
    pub current: String,
    pub is_default: bool,
    pub user_choice: bool,
}

#[derive(Serialize, Clone, Debug, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AssocResult {
    pub ok: bool,
    pub message: String,
    pub needs_confirm: Vec<String>,
}

#[derive(Clone, Copy, PartialEq, Eq)]
pub enum Scope {
    User,
    Machine,
}

impl Scope {
    pub fn parse(s: &str) -> Scope {
        if s.eq_ignore_ascii_case("machine") {
            Scope::Machine
        } else {
            Scope::User
        }
    }
}

#[cfg(windows)]
mod imp {
    use super::*;
    use std::io;
    use winreg::enums::*;
    use winreg::RegKey;

    fn hive(scope: Scope) -> RegKey {
        RegKey::predef(match scope {
            Scope::User => HKEY_CURRENT_USER,
            Scope::Machine => HKEY_LOCAL_MACHINE,
        })
    }

    fn exe_path() -> String {
        std::env::current_exe().map(|p| p.to_string_lossy().to_string()).unwrap_or_default()
    }

    fn exe_file_name() -> String {
        std::env::current_exe()
            .ok()
            .and_then(|p| p.file_name().map(|n| n.to_string_lossy().to_string()))
            .unwrap_or_else(|| "3D Visor PRO.exe".into())
    }

    fn user_choice_key(ext: &str) -> String {
        format!(r"Software\Microsoft\Windows\CurrentVersion\Explorer\FileExts\.{}", ext)
    }

    fn user_choice(ext: &str) -> Option<String> {
        let hkcu = RegKey::predef(HKEY_CURRENT_USER);
        for sub in ["UserChoiceLatest", "UserChoice"] {
            if let Ok(k) = hkcu.open_subkey(format!(r"{}\{}", user_choice_key(ext), sub)) {
                if let Ok(p) = k.get_value::<String, _>("ProgId") {
                    if !p.is_empty() {
                        return Some(p);
                    }
                }
            }
        }
        None
    }

    fn try_clear_user_choice(ext: &str) {
        let hkcu = RegKey::predef(HKEY_CURRENT_USER);
        if let Ok(k) = hkcu.open_subkey_with_flags(user_choice_key(ext), KEY_ALL_ACCESS) {
            let _ = k.delete_subkey_all("UserChoiceLatest");
            let _ = k.delete_subkey_all("UserChoice");
        }
    }

    /// Resolve "@{package?ms-resource://...}" and "@dll,-123" strings to readable text.
    fn indirect(s: &str) -> Option<String> {
        if !s.starts_with('@') {
            return if s.is_empty() { None } else { Some(s.to_string()) };
        }
        use std::os::windows::ffi::OsStrExt;
        let src: Vec<u16> = std::ffi::OsStr::new(s).encode_wide().chain(Some(0)).collect();
        let mut buf = vec![0u16; 512];
        let hr = unsafe { windows_sys::Win32::UI::Shell::SHLoadIndirectString(src.as_ptr(), buf.as_mut_ptr(), buf.len() as u32, std::ptr::null()) };
        if hr != 0 {
            return None;
        }
        let len = buf.iter().position(|&c| c == 0).unwrap_or(0);
        let out = String::from_utf16_lossy(&buf[..len]);
        if out.is_empty() { None } else { Some(out) }
    }

    fn friendly(progid: &str) -> String {
        if progid.to_ascii_lowercase().starts_with("visore3d.") {
            return APP_NAME.to_string();
        }
        let hkcr = RegKey::predef(HKEY_CLASSES_ROOT);
        let read = |path: &str, name: &str| -> Option<String> { hkcr.open_subkey(path).ok()?.get_value::<String, _>(name).ok() };
        if let Some(n) = read(&format!(r"{}\Application", progid), "ApplicationName").and_then(|n| indirect(&n)) {
            return n;
        }
        // the program behind the "open" command
        let mut exe_stem = String::new();
        if let Some(cmd) = read(&format!(r"{}\shell\open\command", progid), "") {
            let c = cmd.trim();
            let path = if let Some(stripped) = c.strip_prefix('"') {
                stripped.split('"').next().unwrap_or("").to_string()
            } else {
                let lower = c.to_ascii_lowercase();
                match lower.find(".exe") {
                    Some(i) => c[..i + 4].to_string(),
                    None => c.split(' ').next().unwrap_or("").to_string(),
                }
            };
            let file = std::path::Path::new(&path).file_name().map(|f| f.to_string_lossy().to_string()).unwrap_or_default();
            if !file.is_empty() {
                if let Some(n) = read(&format!(r"Applications\{}", file), "FriendlyAppName").and_then(|n| indirect(&n)) {
                    return n;
                }
                exe_stem = std::path::Path::new(&file).file_stem().map(|f| f.to_string_lossy().to_string()).unwrap_or_default();
            }
        }
        if let Some(rest) = progid.strip_prefix("Applications\\") {
            if let Some(n) = read(progid, "FriendlyAppName").and_then(|n| indirect(&n)) {
                return n;
            }
            return rest.trim_end_matches(".exe").trim_end_matches(".EXE").to_string();
        }
        if !exe_stem.is_empty() && !exe_stem.contains('~') {
            return exe_stem;
        }
        if let Some(n) = read(progid, "").and_then(|n| indirect(&n)) {
            return n;
        }
        if let Some(n) = read(progid, "FriendlyTypeName").and_then(|n| indirect(&n)) {
            return n;
        }
        if !exe_stem.is_empty() {
            return exe_stem;
        }
        progid.to_string()
    }

    pub fn status(exts: &[String]) -> Vec<AssocEntry> {
        let hkcu = RegKey::predef(HKEY_CURRENT_USER);
        let hklm = RegKey::predef(HKEY_LOCAL_MACHINE);
        let hkcr = RegKey::predef(HKEY_CLASSES_ROOT);
        exts.iter()
            .map(|e| {
                let ext = e.to_ascii_lowercase();
                let pid = progid(&ext);
                let user = hkcu.open_subkey(format!(r"Software\Classes\{}", pid)).is_ok();
                let machine = hklm.open_subkey(format!(r"Software\Classes\{}", pid)).is_ok();
                let uc = user_choice(&ext);
                let class_default: String = hkcr
                    .open_subkey(format!(".{}", ext))
                    .and_then(|k| k.get_value::<String, _>(""))
                    .unwrap_or_default();
                let effective = uc.clone().unwrap_or(class_default);
                let is_default = effective.eq_ignore_ascii_case(&pid);
                AssocEntry {
                    ext: ext.clone(),
                    user,
                    machine,
                    current: if effective.is_empty() { String::new() } else { friendly(&effective) },
                    is_default,
                    user_choice: uc.map(|p| !p.eq_ignore_ascii_case(&pid)).unwrap_or(false),
                }
            })
            .collect()
    }

    fn register_one(scope: Scope, ext: &str) -> io::Result<()> {
        let root = hive(scope);
        let exe = exe_path();
        let cmd = format!("\"{}\" \"%1\"", exe);
        let icon = format!("\"{}\",0", exe);
        let pid = progid(ext);
        let (classes, _) = root.create_subkey(r"Software\Classes")?;

        let (pk, _) = classes.create_subkey(&pid)?;
        let label = format!("{} ({})", describe(ext), APP_NAME);
        pk.set_value("", &label)?;
        pk.set_value("FriendlyTypeName", &label)?;
        pk.create_subkey("DefaultIcon")?.0.set_value("", &icon)?;
        let (open, _) = pk.create_subkey(r"shell\open")?;
        open.set_value("FriendlyAppName", &APP_NAME)?;
        open.create_subkey("command")?.0.set_value("", &cmd)?;

        let (ek, _) = classes.create_subkey(format!(".{}", ext))?;
        let cur: String = ek.get_value("").unwrap_or_default();
        if !cur.is_empty() && !cur.eq_ignore_ascii_case(&pid) {
            ek.set_value(BACKUP_VALUE, &cur)?;
        }
        ek.set_value("", &pid)?;
        ek.create_subkey("OpenWithProgids")?.0.set_value(&pid, &"")?;

        let (ak, _) = classes.create_subkey(format!(r"Applications\{}", exe_file_name()))?;
        ak.set_value("FriendlyAppName", &APP_NAME)?;
        ak.create_subkey(r"shell\open\command")?.0.set_value("", &cmd)?;
        ak.create_subkey("SupportedTypes")?.0.set_value(format!(".{}", ext), &"")?;

        let (ck, _) = root.create_subkey(CAP_PATH)?;
        ck.set_value("ApplicationName", &APP_NAME)?;
        ck.set_value("ApplicationDescription", &"Visualizzatore di parti e assiemi 3D")?;
        ck.set_value("ApplicationIcon", &icon)?;
        ck.create_subkey("FileAssociations")?.0.set_value(format!(".{}", ext), &pid)?;
        let (ra, _) = root.create_subkey(r"Software\RegisteredApplications")?;
        let _ = ra.delete_value(OLD_APP_NAME);
        ra.set_value(APP_NAME, &CAP_PATH)?;
        Ok(())
    }

    fn unregister_one(scope: Scope, ext: &str) -> io::Result<()> {
        let root = hive(scope);
        let pid = progid(ext);
        if let Ok(classes) = root.open_subkey_with_flags(r"Software\Classes", KEY_ALL_ACCESS) {
            if let Ok(ek) = classes.open_subkey_with_flags(format!(".{}", ext), KEY_ALL_ACCESS) {
                let cur: String = ek.get_value("").unwrap_or_default();
                if cur.eq_ignore_ascii_case(&pid) {
                    match ek.get_value::<String, _>(BACKUP_VALUE) {
                        Ok(b) if !b.is_empty() => ek.set_value("", &b)?,
                        _ => {
                            let _ = ek.delete_value("");
                        }
                    }
                }
                let _ = ek.delete_value(BACKUP_VALUE);
                if let Ok(ow) = ek.open_subkey_with_flags("OpenWithProgids", KEY_ALL_ACCESS) {
                    let _ = ow.delete_value(&pid);
                }
            }
            let _ = classes.delete_subkey_all(&pid);
            if let Ok(st) = classes.open_subkey_with_flags(format!(r"Applications\{}\SupportedTypes", exe_file_name()), KEY_ALL_ACCESS) {
                let _ = st.delete_value(format!(".{}", ext));
            }
        }
        if let Ok(fa) = root.open_subkey_with_flags(format!(r"{}\FileAssociations", CAP_PATH), KEY_ALL_ACCESS) {
            let _ = fa.delete_value(format!(".{}", ext));
            if fa.enum_values().next().is_none() {
                drop(fa);
                cleanup_app(scope);
            }
        }
        if scope == Scope::User {
            if let Some(p) = user_choice(ext) {
                if p.eq_ignore_ascii_case(&pid) {
                    try_clear_user_choice(ext);
                }
            }
        }
        Ok(())
    }

    fn cleanup_app(scope: Scope) {
        let root = hive(scope);
        let _ = root.delete_subkey_all(r"Software\Visore3D");
        if let Ok(ra) = root.open_subkey_with_flags(r"Software\RegisteredApplications", KEY_ALL_ACCESS) {
            let _ = ra.delete_value(APP_NAME);
            let _ = ra.delete_value(OLD_APP_NAME);
        }
        if let Ok(classes) = root.open_subkey_with_flags(r"Software\Classes\Applications", KEY_ALL_ACCESS) {
            let _ = classes.delete_subkey_all(exe_file_name());
        }
    }

    /// Registering for all users writes the machine part of the registry, but a per-user default
    /// left by another program (HKCU\Software\Classes\.ext) wins over it in Windows. Point the
    /// current user's default to this viewer too (the old value is kept to restore it later).
    pub fn claim_user(exts: &[String]) -> Vec<String> {
        let hkcu = RegKey::predef(HKEY_CURRENT_USER);
        let mut needs_confirm = Vec::new();
        for e in exts {
            let ext = e.to_ascii_lowercase();
            let pid = progid(&ext);
            if let Ok((ek, _)) = hkcu.create_subkey(format!(r"Software\Classes\.{}", ext)) {
                let cur: String = ek.get_value("").unwrap_or_default();
                if !cur.is_empty() && !cur.eq_ignore_ascii_case(&pid) {
                    let _ = ek.set_value(BACKUP_VALUE, &cur);
                }
                let _ = ek.set_value("", &pid);
                if let Ok((ow, _)) = ek.create_subkey("OpenWithProgids") {
                    let _ = ow.set_value(&pid, &"");
                }
            }
            if let Some(p) = user_choice(&ext) {
                if !p.eq_ignore_ascii_case(&pid) {
                    try_clear_user_choice(&ext);
                    if user_choice(&ext).map(|p2| !p2.eq_ignore_ascii_case(&pid)).unwrap_or(false) {
                        needs_confirm.push(ext.clone());
                    }
                }
            }
        }
        notify();
        needs_confirm
    }

    /// Undo `claim_user` when the all-users registration is removed (unless the viewer is also
    /// registered for this user on its own).
    pub fn release_user(exts: &[String]) {
        let hkcu = RegKey::predef(HKEY_CURRENT_USER);
        for e in exts {
            let ext = e.to_ascii_lowercase();
            let pid = progid(&ext);
            if hkcu.open_subkey(format!(r"Software\Classes\{}", pid)).is_ok() {
                continue;
            }
            if let Ok(ek) = hkcu.open_subkey_with_flags(format!(r"Software\Classes\.{}", ext), KEY_ALL_ACCESS) {
                let cur: String = ek.get_value("").unwrap_or_default();
                if cur.eq_ignore_ascii_case(&pid) {
                    match ek.get_value::<String, _>(BACKUP_VALUE) {
                        Ok(b) if !b.is_empty() => {
                            let _ = ek.set_value("", &b);
                        }
                        _ => {
                            let _ = ek.delete_value("");
                        }
                    }
                }
                let _ = ek.delete_value(BACKUP_VALUE);
                if let Ok(ow) = ek.open_subkey_with_flags("OpenWithProgids", KEY_ALL_ACCESS) {
                    let _ = ow.delete_value(&pid);
                }
            }
        }
        notify();
    }

    /// The registered command points to a program file that no longer exists (a portable copy
    /// renamed or replaced by a newer version): point it to this program.
    pub fn heal_paths(exts: &[&str]) {
        let me = exe_path();
        if me.is_empty() {
            return;
        }
        let hkcu = RegKey::predef(HKEY_CURRENT_USER);
        let mut changed = false;
        for e in exts {
            let pid = progid(e);
            let Ok(ck) = hkcu.open_subkey_with_flags(format!(r"Software\Classes\{}\shell\open\command", pid), KEY_ALL_ACCESS) else { continue };
            let cmd: String = ck.get_value("").unwrap_or_default();
            let old = cmd.trim().trim_start_matches('"').split('"').next().unwrap_or("").to_string();
            if old.is_empty() || std::path::Path::new(&old).is_file() {
                continue;
            }
            let _ = ck.set_value("", &format!("\"{}\" \"%1\"", me));
            if let Ok(ik) = hkcu.open_subkey_with_flags(format!(r"Software\Classes\{}\DefaultIcon", pid), KEY_ALL_ACCESS) {
                let _ = ik.set_value("", &format!("\"{}\",0", me));
            }
            changed = true;
        }
        if changed {
            if let Ok((ak, _)) = hkcu.create_subkey(format!(r"Software\Classes\Applications\{}\shell\open\command", exe_file_name())) {
                let _ = ak.set_value("", &format!("\"{}\" \"%1\"", me));
            }
            notify();
        }
    }

    pub fn notify() {
        unsafe {
            windows_sys::Win32::UI::Shell::SHChangeNotify(
                windows_sys::Win32::UI::Shell::SHCNE_ASSOCCHANGED as i32,
                windows_sys::Win32::UI::Shell::SHCNF_IDLIST,
                std::ptr::null(),
                std::ptr::null(),
            );
        }
    }

    /// Apply the changes in this process (the caller must already have the rights for `scope`).
    pub fn apply_local(scope: Scope, enable: &[String], disable: &[String]) -> AssocResult {
        let mut errors = Vec::new();
        for e in disable {
            if let Err(err) = unregister_one(scope, &e.to_ascii_lowercase()) {
                errors.push(format!(".{}: {}", e, err));
            }
        }
        let mut needs_confirm = Vec::new();
        for e in enable {
            let ext = e.to_ascii_lowercase();
            if let Err(err) = register_one(scope, &ext) {
                errors.push(format!(".{}: {}", ext, err));
                continue;
            }
            // a choice the user made earlier with "Open with" overrides the registration
            if let Some(p) = user_choice(&ext) {
                if !p.eq_ignore_ascii_case(&progid(&ext)) {
                    if scope == Scope::User {
                        try_clear_user_choice(&ext);
                    }
                    if let Some(p2) = user_choice(&ext) {
                        if !p2.eq_ignore_ascii_case(&progid(&ext)) {
                            needs_confirm.push(ext.clone());
                        }
                    }
                }
            }
        }
        notify();
        let ok = errors.is_empty();
        let who = if scope == Scope::Machine { "per tutti gli utenti" } else { "per il tuo utente" };
        let message = if !ok {
            format!("Alcune modifiche non sono riuscite: {}", errors.join("; "))
        } else if enable.is_empty() && disable.is_empty() {
            "Nessuna modifica da applicare.".to_string()
        } else if needs_confirm.is_empty() {
            format!("Fatto: associazioni aggiornate {}.", who)
        } else {
            format!("Associazioni registrate {}. Per alcuni tipi serve una conferma in Windows.", who)
        };
        AssocResult { ok, message, needs_confirm }
    }

    pub fn unregister_all(exts: &[&str]) {
        for scope in [Scope::User, Scope::Machine] {
            for e in exts {
                let _ = unregister_one(scope, e);
            }
            cleanup_app(scope);
        }
        notify();
    }

    pub fn is_elevated() -> bool {
        unsafe { windows_sys::Win32::UI::Shell::IsUserAnAdmin() != 0 }
    }

    /// Run this program again with administrator rights to change the all-users registration.
    pub fn apply_elevated(enable: &[String], disable: &[String]) -> AssocResult {
        use std::os::windows::ffi::OsStrExt;
        use windows_sys::Win32::Foundation::CloseHandle;
        use windows_sys::Win32::System::Threading::{GetExitCodeProcess, WaitForSingleObject, INFINITE};
        use windows_sys::Win32::UI::Shell::{ShellExecuteExW, SEE_MASK_NOCLOSEPROCESS, SHELLEXECUTEINFOW};

        let out = std::env::temp_dir().join(format!("visore3d-assoc-{}.json", std::process::id()));
        let _ = std::fs::remove_file(&out);
        let list = |v: &[String]| if v.is_empty() { "-".to_string() } else { v.join(",") };
        let params = format!("--assoc-apply machine {} {} \"{}\"", list(enable), list(disable), out.display());
        let wide = |s: &str| std::ffi::OsStr::new(s).encode_wide().chain(Some(0)).collect::<Vec<u16>>();
        let exe = wide(&exe_path());
        let verb = wide("runas");
        let p = wide(&params);
        let mut info: SHELLEXECUTEINFOW = unsafe { std::mem::zeroed() };
        info.cbSize = std::mem::size_of::<SHELLEXECUTEINFOW>() as u32;
        info.fMask = SEE_MASK_NOCLOSEPROCESS;
        info.lpVerb = verb.as_ptr();
        info.lpFile = exe.as_ptr();
        info.lpParameters = p.as_ptr();
        info.nShow = 0;
        let ok = unsafe { ShellExecuteExW(&mut info) };
        if ok == 0 || info.hProcess.is_null() {
            return AssocResult {
                ok: false,
                message: "Permesso di amministratore non concesso: nessuna modifica per tutti gli utenti.".into(),
                needs_confirm: vec![],
            };
        }
        let mut code: u32 = 1;
        unsafe {
            WaitForSingleObject(info.hProcess, INFINITE);
            GetExitCodeProcess(info.hProcess, &mut code);
            CloseHandle(info.hProcess);
        }
        let res = std::fs::read_to_string(&out).ok().and_then(|s| serde_json::from_str::<AssocResult>(&s).ok());
        let _ = std::fs::remove_file(&out);
        res.unwrap_or(AssocResult {
            ok: code == 0,
            message: if code == 0 { "Fatto.".into() } else { "La modifica per tutti gli utenti non è riuscita.".into() },
            needs_confirm: vec![],
        })
    }

    pub fn open_default_apps(machine: bool) {
        let uri = format!(
            "ms-settings:defaultapps?{}={}",
            if machine { "registeredAppMachine" } else { "registeredAppUser" },
            APP_NAME.replace(' ', "%20")
        );
        shell_open(&uri);
    }

    pub fn shell_open(target: &str) {
        use std::os::windows::ffi::OsStrExt;
        let wide = |s: &str| std::ffi::OsStr::new(s).encode_wide().chain(Some(0)).collect::<Vec<u16>>();
        let t = wide(target);
        let verb = wide("open");
        unsafe {
            windows_sys::Win32::UI::Shell::ShellExecuteW(
                std::ptr::null_mut(),
                verb.as_ptr(),
                t.as_ptr(),
                std::ptr::null(),
                std::ptr::null(),
                windows_sys::Win32::UI::WindowsAndMessaging::SW_SHOWNORMAL,
            );
        }
    }
}

#[cfg(windows)]
pub use imp::*;

#[cfg(not(windows))]
mod imp_other {
    use super::*;
    pub fn status(exts: &[String]) -> Vec<AssocEntry> {
        exts.iter()
            .map(|e| AssocEntry { ext: e.clone(), user: false, machine: false, current: String::new(), is_default: false, user_choice: false })
            .collect()
    }
    pub fn apply_local(_: Scope, _: &[String], _: &[String]) -> AssocResult {
        AssocResult { ok: false, message: "Disponibile solo su Windows.".into(), needs_confirm: vec![] }
    }
    pub fn apply_elevated(e: &[String], d: &[String]) -> AssocResult {
        apply_local(Scope::Machine, e, d)
    }
    pub fn unregister_all(_: &[&str]) {}
    pub fn claim_user(_: &[String]) -> Vec<String> {
        vec![]
    }
    pub fn release_user(_: &[String]) {}
    pub fn heal_paths(_: &[&str]) {}
    pub fn notify() {}
    pub fn is_elevated() -> bool {
        false
    }
    pub fn open_default_apps(_: bool) {}
    pub fn shell_open(_: &str) {}
}

#[cfg(not(windows))]
pub use imp_other::*;
