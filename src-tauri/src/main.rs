#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod assoc;
mod edrawings;
mod sys;
mod thumbs;

use base64::Engine;
use serde::Serialize;
use std::path::{Path, PathBuf};
use tauri::ipc::Response;
use tauri::Manager;

const ALL_EXTS: &[&str] = &[
    "step", "stp", "iges", "igs", "brep", "sldprt", "sldasm", "slddrw", "stl", "3mf", "obj", "ply", "glb", "gltf", "epub", "easm", "eprt", "edrw", "blend", "sc", "3dvp",
];
/// formats handled by earlier versions (kept for the uninstall clean-up of their registry keys)
const OLD_EXTS: &[&str] = &["f3d"];

struct Startup(Vec<String>, bool);

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct AppInfo {
    version: String,
    exe: String,
    mode: String,
    elevated: bool,
    open_settings: bool,
}

fn install_mode() -> &'static str {
    let exe = match std::env::current_exe() {
        Ok(p) => p,
        Err(_) => return "portable",
    };
    let dir = exe.parent().map(Path::to_path_buf).unwrap_or_default();
    if !dir.join("uninstall.exe").exists() {
        return "portable";
    }
    let lower = dir.to_string_lossy().to_lowercase();
    for var in ["ProgramFiles", "ProgramFiles(x86)", "ProgramW6432"] {
        if let Ok(pf) = std::env::var(var) {
            if !pf.is_empty() && lower.starts_with(&pf.to_lowercase()) {
                return "machine";
            }
        }
    }
    "user"
}

#[tauri::command]
fn app_info(app: tauri::AppHandle, state: tauri::State<Startup>) -> AppInfo {
    AppInfo {
        version: app.package_info().version.to_string(),
        exe: std::env::current_exe().map(|p| p.to_string_lossy().to_string()).unwrap_or_default(),
        mode: install_mode().to_string(),
        elevated: assoc::is_elevated(),
        open_settings: state.1,
    }
}

#[tauri::command]
fn startup_files(state: tauri::State<Startup>) -> Vec<String> {
    state.0.clone()
}

#[tauri::command]
async fn read_file(path: String) -> Result<Response, String> {
    std::fs::read(&path).map(Response::new).map_err(|e| e.to_string())
}

#[tauri::command]
async fn write_file_base64(path: String, data: String) -> Result<(), String> {
    let bytes = base64::engine::general_purpose::STANDARD.decode(data.as_bytes()).map_err(|e| e.to_string())?;
    std::fs::write(&path, bytes).map_err(|e| e.to_string())
}

/// Write raw bytes sent from the interface (big exports): the target path travels in a header.
#[tauri::command]
async fn write_file_raw(request: tauri::ipc::Request<'_>) -> Result<(), String> {
    let path = request
        .headers()
        .get("x-path")
        .and_then(|v| v.to_str().ok())
        .map(|v| percent_decode(v))
        .ok_or("percorso mancante")?;
    match request.body() {
        tauri::ipc::InvokeBody::Raw(bytes) => std::fs::write(&path, bytes).map_err(|e| e.to_string()),
        _ => Err("dati non validi".into()),
    }
}

fn percent_decode(s: &str) -> String {
    let b = s.as_bytes();
    let mut out = Vec::with_capacity(b.len());
    let mut i = 0;
    while i < b.len() {
        if b[i] == b'%' && i + 2 < b.len() {
            if let Ok(v) = u8::from_str_radix(&s[i + 1..i + 3], 16) {
                out.push(v);
                i += 3;
                continue;
            }
        }
        out.push(b[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).to_string()
}

/// Blender installed on this PC, to turn a .blend file into GLB.
fn find_tool(kind: &str) -> Option<PathBuf> {
    let mut roots: Vec<PathBuf> = Vec::new();
    for var in ["ProgramFiles", "ProgramW6432", "ProgramFiles(x86)"] {
        if let Ok(pf) = std::env::var(var) {
            roots.push(PathBuf::from(pf));
        }
    }
    if let Ok(la) = std::env::var("LOCALAPPDATA") {
        roots.push(Path::new(&la).join("Programs"));
    }
    let mut found: Vec<PathBuf> = Vec::new();
    for root in &roots {
        let Ok(entries) = std::fs::read_dir(root) else { continue };
        for e in entries.flatten() {
            let name = e.file_name().to_string_lossy().to_lowercase();
            let dir = e.path();
            if kind == "blend" && name.starts_with("blender") {
                // "Blender Foundation\Blender 5.2\blender.exe" or "Blender\blender.exe"
                if dir.join("blender.exe").is_file() {
                    found.push(dir.join("blender.exe"));
                }
                if let Ok(sub) = std::fs::read_dir(&dir) {
                    for s in sub.flatten() {
                        let p = s.path().join("blender.exe");
                        if p.is_file() {
                            found.push(p);
                        }
                    }
                }
            }
        }
    }
    // the newest version folder sorts last
    found.sort();
    found.pop()
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ExtConversion {
    available: bool,
    tool: String,
    out: Option<String>,
    messages: Vec<String>,
}

static EXT_COUNTER: std::sync::atomic::AtomicU32 = std::sync::atomic::AtomicU32::new(0);

const BLENDER_SCRIPT: &str = r#"import bpy, os
out = os.environ['VISOR_OUT']
bpy.ops.export_scene.gltf(filepath=out, export_format='GLB', export_apply=True, export_yup=True)
"#;

/// Convert a Blender file to GLB with Blender, if it is installed.
#[tauri::command]
async fn convert_external(kind: String, path: String) -> ExtConversion {
    if kind != "blend" {
        return ExtConversion { available: false, tool: String::new(), out: None, messages: vec![] };
    }
    let Some(tool) = find_tool(&kind) else {
        return ExtConversion { available: false, tool: String::new(), out: None, messages: vec![] };
    };
    let tmp = std::env::temp_dir();
    let n = EXT_COUNTER.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
    let out = tmp.join(format!("visor3d-{}-{}-{}.glb", kind, std::process::id(), n));
    let script = tmp.join(format!("visor3d-{}-{}.py", kind, std::process::id()));
    let _ = std::fs::write(&script, BLENDER_SCRIPT);
    let mut cmd = std::process::Command::new(&tool);
    cmd.arg("-b").arg(&path).arg("--python").arg(&script);
    cmd.env("VISOR_IN", &path).env("VISOR_OUT", &out);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000); // no console window
    }
    let tool_name = tool.to_string_lossy().to_string();
    match cmd.output() {
        Ok(o) => {
            let text = String::from_utf8_lossy(&o.stderr).replace('\0', "") + &String::from_utf8_lossy(&o.stdout).replace('\0', "");
            let messages: Vec<String> = text
                .lines()
                .map(|l| l.trim().to_string())
                .filter(|l| l.contains("Error") || l.contains("[C]") || l.contains("[E]"))
                .take(8)
                .collect();
            ExtConversion { available: true, tool: tool_name, out: if out.is_file() { Some(out.to_string_lossy().to_string()) } else { None }, messages }
        }
        Err(e) => ExtConversion { available: true, tool: tool_name, out: None, messages: vec![e.to_string()] },
    }
}

/// SolidCraft installed on this PC, to turn a .sc project into a 3MF.
fn find_solidcraft() -> Option<PathBuf> {
    let mut dirs: Vec<PathBuf> = Vec::new();
    if let Ok(pf) = std::env::var("ProgramFiles") {
        dirs.push(Path::new(&pf).join("SolidCraft"));
    }
    if let Ok(la) = std::env::var("LOCALAPPDATA") {
        dirs.push(Path::new(&la).join("Programs").join("SolidCraft"));
    }
    if let Some(paths) = std::env::var_os("PATH") {
        dirs.extend(std::env::split_paths(&paths));
    }
    dirs.into_iter().map(|d| d.join("solidcraft-cli.exe")).find(|p| p.is_file())
}

/// Convert a SolidCraft project (.sc) to a 3MF with SolidCraft's own converter and return its bytes.
fn solidcraft_3mf(path: &str) -> Result<Vec<u8>, String> {
    if !Path::new(path).is_file() {
        return Err("Il file SolidCraft non esiste più.".into());
    }
    let exe = find_solidcraft().ok_or(
        "SolidCraft non è installato su questo PC: installalo per aprire i file .sc in 3D.",
    )?;
    let n = EXT_COUNTER.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
    let out = std::env::temp_dir().join(format!("visor3d-sc-{}-{}.3mf", std::process::id(), n));
    let mut cmd = std::process::Command::new(&exe);
    cmd.arg("run").arg("--in").arg(path).arg("--out").arg(&out).arg("--allow-errors").arg("--quiet");
    cmd.stdout(std::process::Stdio::null()).stderr(std::process::Stdio::piped());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000); // no console window
    }
    let mut child = cmd.spawn().map_err(|e| format!("SolidCraft non è stato avviato: {e}"))?;
    let err = std::sync::Arc::new(std::sync::Mutex::new(String::new()));
    if let Some(mut stderr) = child.stderr.take() {
        let err = err.clone();
        std::thread::spawn(move || {
            use std::io::Read;
            let mut s = String::new();
            let _ = stderr.read_to_string(&mut s);
            *err.lock().unwrap() = s;
        });
    }
    let start = std::time::Instant::now();
    let status = loop {
        match child.try_wait() {
            Ok(Some(s)) => break s,
            Ok(None) => {
                if start.elapsed().as_secs() >= 180 {
                    let _ = child.kill();
                    let _ = child.wait();
                    let _ = std::fs::remove_file(&out);
                    return Err("SolidCraft non ha finito in 180 secondi: il file è troppo complesso o il programma si è bloccato.".into());
                }
                std::thread::sleep(std::time::Duration::from_millis(100));
            }
            Err(e) => {
                let _ = std::fs::remove_file(&out);
                return Err(format!("Errore durante la conversione con SolidCraft: {e}"));
            }
        }
    };
    let bytes = std::fs::read(&out).ok();
    let _ = std::fs::remove_file(&out);
    let Some(bytes) = bytes.filter(|_| status.success()) else {
        let text = err.lock().unwrap().clone();
        let mut lines: Vec<&str> = text.lines().map(str::trim).filter(|l| !l.is_empty()).collect();
        if lines.len() > 4 {
            lines.drain(..lines.len() - 4);
        }
        let detail = if lines.is_empty() {
            format!("codice di uscita {}", status.code().unwrap_or(-1))
        } else {
            lines.join(" · ")
        };
        return Err(format!("SolidCraft non è riuscito a convertire il file: {detail}"));
    };
    Ok(bytes)
}

#[tauri::command]
async fn read_solidcraft(path: String) -> Result<Response, String> {
    // the conversion can take a while: it must not hold the interface
    tauri::async_runtime::spawn_blocking(move || solidcraft_3mf(&path).map(Response::new))
        .await
        .map_err(|e| format!("Errore durante la conversione con SolidCraft: {e}"))?
}

fn find_in_dir(dir: &Path, name_lower: &str, depth: u32, budget: &mut u32) -> Option<PathBuf> {
    let entries = std::fs::read_dir(dir).ok()?;
    let mut subdirs = Vec::new();
    for e in entries.flatten() {
        if *budget == 0 {
            return None;
        }
        *budget -= 1;
        let p = e.path();
        let ft = match e.file_type() {
            Ok(f) => f,
            Err(_) => continue,
        };
        if ft.is_file() {
            if e.file_name().to_string_lossy().to_lowercase() == name_lower {
                return Some(p);
            }
        } else if ft.is_dir() && depth > 0 {
            subdirs.push(p);
        }
    }
    for d in subdirs {
        if let Some(found) = find_in_dir(&d, name_lower, depth - 1, budget) {
            return Some(found);
        }
    }
    None
}

/// Find a file referenced by another one (assembly parts, glTF buffers):
/// first next to it, then at the stored path, then in nearby folders.
#[tauri::command]
async fn find_related(base: String, wanted: String) -> Option<String> {
    let base_dir = Path::new(&base).parent()?.to_path_buf();
    let wanted_norm = wanted.replace('/', "\\");
    let wanted_path = PathBuf::from(&wanted_norm);
    let name = wanted_path.file_name()?.to_string_lossy().to_string();
    let name_lower = name.to_lowercase();
    // relative to the file
    if !wanted_path.is_absolute() {
        let rel = base_dir.join(&wanted_path);
        if rel.is_file() {
            return Some(rel.to_string_lossy().to_string());
        }
    }
    // same folder (case-insensitive)
    let mut budget = 20_000u32;
    if let Some(p) = find_in_dir(&base_dir, &name_lower, 0, &mut budget) {
        return Some(p.to_string_lossy().to_string());
    }
    // the path stored inside the file
    if wanted_path.is_absolute() && wanted_path.is_file() {
        return Some(wanted_path.to_string_lossy().to_string());
    }
    // sub-folders, then the parent folder
    if let Some(p) = find_in_dir(&base_dir, &name_lower, 3, &mut budget) {
        return Some(p.to_string_lossy().to_string());
    }
    if let Some(parent) = base_dir.parent() {
        let mut b2 = 20_000u32;
        if let Some(p) = find_in_dir(parent, &name_lower, 2, &mut b2) {
            return Some(p.to_string_lossy().to_string());
        }
    }
    None
}

#[tauri::command]
async fn read_edrawings(path: String) -> Result<edrawings::EdResult, String> {
    let data = std::fs::read(&path).map_err(|e| e.to_string())?;
    let name = Path::new(&path).file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default();
    edrawings::read(&data, &name)
}

#[tauri::command]
async fn read_edrawings_bytes(data: Vec<u8>, name: String) -> Result<edrawings::EdResult, String> {
    edrawings::read(&data, &name)
}

#[tauri::command]
async fn assoc_status(exts: Vec<String>) -> Vec<assoc::AssocEntry> {
    assoc::status(&exts)
}

#[tauri::command]
async fn assoc_apply(enable: Vec<String>, disable: Vec<String>, scope: String) -> assoc::AssocResult {
    let enable: Vec<String> = enable.into_iter().filter(|e| ALL_EXTS.contains(&e.as_str())).collect();
    let disable: Vec<String> = disable.into_iter().filter(|e| ALL_EXTS.contains(&e.as_str())).collect();
    let scope = assoc::Scope::parse(&scope);
    // remember the choice about project files, so the start-up check respects it
    let opt = project_files_opt_out();
    if disable.iter().any(|e| e == "3dvp") {
        let _ = std::fs::create_dir_all(settings_dir());
        let _ = std::fs::write(&opt, "1");
    } else if enable.iter().any(|e| e == "3dvp") && opt.exists() {
        let _ = std::fs::write(&opt, "");
        let _ = std::fs::remove_file(&opt);
    }
    let mut res = if scope == assoc::Scope::Machine && !assoc::is_elevated() {
        assoc::apply_elevated(&enable, &disable)
    } else {
        assoc::apply_local(scope, &enable, &disable)
    };
    // all users: the per-user defaults other programs left behind must not win for this user
    if scope == assoc::Scope::Machine && res.ok {
        let nc = assoc::claim_user(&enable);
        for e in nc {
            if !res.needs_confirm.contains(&e) {
                res.needs_confirm.push(e);
            }
        }
        res.needs_confirm.retain(|e| !assoc::status(&[e.clone()]).first().map(|s| s.is_default).unwrap_or(false));
        assoc::release_user(&disable);
    }
    remember_assoc();
    res
}

#[tauri::command]
async fn thumbs_status(exts: Vec<String>) -> Vec<bool> {
    thumbs::status(&exts)
}

#[tauri::command]
async fn thumbs_apply(enable: Vec<String>, disable: Vec<String>) -> Result<String, String> {
    let ok = |v: Vec<String>| -> Vec<String> { v.into_iter().filter(|e| thumbs::THUMB_EXTS.contains(&e.as_str())).collect() };
    let r = thumbs::apply(&ok(enable), &ok(disable));
    remember_assoc();
    r
}

/// picture of a model (PNG + raw pixels for Explorer); the model path travels in a header
#[tauri::command]
async fn thumb_save(request: tauri::ipc::Request<'_>) -> Result<(), String> {
    let path = request.headers().get("x-path").and_then(|v| v.to_str().ok()).map(percent_decode).ok_or("percorso mancante")?;
    let png_len: usize = request.headers().get("x-png").and_then(|v| v.to_str().ok()).and_then(|v| v.parse().ok()).ok_or("dati mancanti")?;
    match request.body() {
        tauri::ipc::InvokeBody::Raw(bytes) if bytes.len() >= png_len => thumbs::save(&path, &bytes[..png_len], &bytes[png_len..]),
        _ => Err("dati non validi".into()),
    }
}

#[tauri::command]
async fn thumb_load(paths: Vec<String>) -> Vec<Option<String>> {
    paths.iter().map(|p| thumbs::load(p).map(|b| base64::engine::general_purpose::STANDARD.encode(b))).collect()
}

// ---- the PC: audit, live use, graphics card, NinjaSight PRO ----
#[tauri::command]
async fn sys_audit() -> sys::Audit {
    sys::audit()
}

#[tauri::command]
fn sys_usage() -> sys::Usage {
    sys::usage()
}

#[tauri::command]
fn gfx_get() -> sys::Gfx {
    sys::gfx_load(&settings_dir())
}

/// the card is chosen when the window is created: the change applies at the next start
#[tauri::command]
fn gfx_set(gpu: String) -> Result<(), String> {
    let g = sys::Gfx { gpu: if ["high", "low", "soft"].contains(&gpu.as_str()) { gpu } else { "high".into() } };
    sys::gfx_save(&settings_dir(), &g).map_err(|e| e.to_string())
}

#[tauri::command]
fn app_restart(app: tauri::AppHandle) {
    app.restart();
}

/// NinjaSight PRO: the program the user pointed to (if it still exists), otherwise the one found on the PC
#[tauri::command]
async fn ninjasight_find(hint: Option<String>) -> Option<String> {
    if let Some(h) = hint.filter(|h| !h.is_empty() && Path::new(h).is_file()) {
        return Some(h);
    }
    sys::find_ninjasight().map(|p| p.to_string_lossy().to_string())
}

/// save the picture in a temporary file and open it with NinjaSight PRO
#[tauri::command]
async fn ninjasight_send(request: tauri::ipc::Request<'_>) -> Result<String, String> {
    let hint = request.headers().get("x-exe").and_then(|v| v.to_str().ok()).map(percent_decode).filter(|h| Path::new(h).is_file());
    let exe = hint.map(PathBuf::from).or_else(sys::find_ninjasight).ok_or("NinjaSight PRO non trovato")?;
    let name = request.headers().get("x-name").and_then(|v| v.to_str().ok()).map(percent_decode).unwrap_or_else(|| "immagine.png".into());
    let safe: String = name.chars().map(|c| if r#"\/:*?"<>|"#.contains(c) { '_' } else { c }).collect();
    let dir = std::env::temp_dir().join("3D Visor PRO");
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let file = dir.join(safe);
    match request.body() {
        tauri::ipc::InvokeBody::Raw(bytes) => std::fs::write(&file, bytes).map_err(|e| e.to_string())?,
        _ => return Err("dati non validi".into()),
    }
    std::process::Command::new(&exe).arg(&file).spawn().map_err(|e| e.to_string())?;
    Ok(file.to_string_lossy().to_string())
}

/// open a web page (only GitHub links of the project family)
#[tauri::command]
fn open_url(url: String) -> Result<(), String> {
    if !url.starts_with("https://github.com/Oneshotblu/") {
        return Err("indirizzo non consentito".into());
    }
    assoc::shell_open(&url);
    Ok(())
}

// ---- settings that must survive updates and reinstalls (kept outside the web view's storage) ----
fn settings_dir() -> PathBuf {
    let base = std::env::var_os("APPDATA").map(PathBuf::from).unwrap_or_else(std::env::temp_dir);
    base.join("3D Visor PRO")
}

#[tauri::command]
fn prefs_load() -> String {
    std::fs::read_to_string(settings_dir().join("preferenze.json")).unwrap_or_default()
}

#[tauri::command]
async fn prefs_save(json: String) -> Result<(), String> {
    let d = settings_dir();
    std::fs::create_dir_all(&d).map_err(|e| e.to_string())?;
    std::fs::write(d.join("preferenze.json"), json).map_err(|e| e.to_string())
}

/// the user chose in Settings not to open .3dvp files with this program
fn project_files_opt_out() -> PathBuf {
    settings_dir().join("3dvp-escluso")
}

/// the file types the user chose (current user, all users) and the Explorer thumbnails: remembered so an
/// install or update (whose uninstall step takes the registrations away) can put them back
#[derive(serde::Serialize, serde::Deserialize, Default)]
struct AssocMemory {
    user: Vec<String>,
    machine: Vec<String>,
    thumbs: Vec<String>,
}

fn assoc_memory_file() -> PathBuf {
    settings_dir().join("associazioni.json")
}

/// write down what is registered now
fn remember_assoc() {
    let exts: Vec<String> = ALL_EXTS.iter().map(|s| s.to_string()).collect();
    let st = assoc::status(&exts);
    let th_exts: Vec<String> = thumbs::THUMB_EXTS.iter().map(|s| s.to_string()).collect();
    let th = thumbs::status(&th_exts);
    let mem = AssocMemory {
        user: st.iter().filter(|s| s.user).map(|s| s.ext.clone()).collect(),
        machine: st.iter().filter(|s| s.machine).map(|s| s.ext.clone()).collect(),
        thumbs: th_exts.iter().zip(th.iter()).filter(|(_, &on)| on).map(|(e, _)| e.clone()).collect(),
    };
    let _ = std::fs::create_dir_all(settings_dir());
    let _ = std::fs::write(assoc_memory_file(), serde_json::to_string_pretty(&mem).unwrap_or_default());
}

/// put back the registrations that went missing (all-users ones only with administrator rights)
fn restore_assoc() {
    let Some(mem) = std::fs::read_to_string(assoc_memory_file()).ok().and_then(|s| serde_json::from_str::<AssocMemory>(&s).ok()) else {
        return;
    };
    let exts: Vec<String> = ALL_EXTS.iter().map(|s| s.to_string()).collect();
    let st = assoc::status(&exts);
    let missing = |list: &Vec<String>, machine: bool| -> Vec<String> {
        list.iter()
            .filter(|e| ALL_EXTS.contains(&e.as_str()))
            .filter(|e| st.iter().find(|s| &s.ext == *e).map(|s| if machine { !s.machine } else { !s.user }).unwrap_or(false))
            .cloned()
            .collect()
    };
    let user = missing(&mem.user, false);
    if !user.is_empty() {
        let _ = assoc::apply_local(assoc::Scope::User, &user, &[]);
    }
    let machine = missing(&mem.machine, true);
    if !machine.is_empty() && assoc::is_elevated() {
        let _ = assoc::apply_local(assoc::Scope::Machine, &machine, &[]);
        assoc::claim_user(&machine);
    }
    let th_exts: Vec<String> = mem.thumbs.iter().filter(|e| thumbs::THUMB_EXTS.contains(&e.as_str())).cloned().collect();
    let th = thumbs::status(&th_exts);
    let th_missing: Vec<String> = th_exts.iter().zip(th.iter()).filter(|(_, &on)| !on).map(|(e, _)| e.clone()).collect();
    if !th_missing.is_empty() {
        let _ = thumbs::apply(&th_missing, &[]);
    }
}

/// .3dvp opens with this program (current user) and shows its thumbnail
fn ensure_project_files() {
    if project_files_opt_out().exists() {
        return;
    }
    let ext = vec!["3dvp".to_string()];
    let ours = assoc::status(&ext).first().map(|s| s.is_default).unwrap_or(false);
    if !ours {
        let _ = assoc::apply_local(assoc::Scope::User, &ext, &[]);
    }
    if !thumbs::status(&ext).first().copied().unwrap_or(false) {
        let _ = thumbs::apply(&ext, &[]);
    }
}

/// window size and position at closing (the first start opens maximised)
#[derive(serde::Serialize, serde::Deserialize, Clone, Copy, Default)]
struct WinState {
    x: i32,
    y: i32,
    w: u32,
    h: u32,
    max: bool,
    known: bool,
}

static WIN: std::sync::Mutex<WinState> = std::sync::Mutex::new(WinState { x: 0, y: 0, w: 0, h: 0, max: true, known: false });

fn win_file() -> PathBuf {
    settings_dir().join("finestra.json")
}

fn track_window(w: &tauri::Window) {
    let max = w.is_maximized().unwrap_or(false);
    let min = w.is_minimized().unwrap_or(false);
    if min {
        return;
    }
    let mut st = WIN.lock().unwrap();
    st.max = max;
    if !max {
        if let (Ok(p), Ok(s)) = (w.outer_position(), w.inner_size()) {
            if s.width > 200 && s.height > 150 {
                st.x = p.x;
                st.y = p.y;
                st.w = s.width;
                st.h = s.height;
                st.known = true;
            }
        }
    }
}

fn save_window() {
    let st = *WIN.lock().unwrap();
    let _ = std::fs::create_dir_all(settings_dir());
    let _ = std::fs::write(win_file(), serde_json::to_string(&st).unwrap_or_default());
}

#[tauri::command]
fn open_default_apps() {
    assoc::open_default_apps(install_mode() == "machine");
}

#[tauri::command]
fn open_folder(path: String) {
    #[cfg(windows)]
    {
        let _ = std::process::Command::new("explorer.exe").arg(&path).spawn();
    }
    #[cfg(not(windows))]
    {
        let _ = path;
    }
}

/// Download a release file from GitHub into the Downloads folder, reporting progress to the window.
#[tauri::command]
async fn download_update(app: tauri::AppHandle, url: String, file_name: String) -> Result<String, String> {
    use std::io::{Read, Write};
    use tauri::Emitter;
    if !url.starts_with("https://github.com/") && !url.starts_with("https://objects.githubusercontent.com/") {
        return Err("indirizzo di download non valido".into());
    }
    let safe: String = file_name.chars().map(|c| if r#"\/:*?"<>|"#.contains(c) { '_' } else { c }).collect();
    let dir = std::env::var("USERPROFILE").map(|h| Path::new(&h).join("Downloads")).unwrap_or_else(|_| std::env::temp_dir());
    let _ = std::fs::create_dir_all(&dir);
    let target = dir.join(&safe);
    let agent = format!("3D-Visor-PRO/{}", app.package_info().version);
    let resp = ureq::get(&url).set("User-Agent", &agent).call().map_err(|e| e.to_string())?;
    let total: u64 = resp.header("Content-Length").and_then(|v| v.parse().ok()).unwrap_or(0);
    let mut reader = resp.into_reader();
    let mut file = std::fs::File::create(&target).map_err(|e| e.to_string())?;
    let mut buf = vec![0u8; 256 * 1024];
    let mut done: u64 = 0;
    let mut last = std::time::Instant::now();
    loop {
        let n = reader.read(&mut buf).map_err(|e| e.to_string())?;
        if n == 0 {
            break;
        }
        file.write_all(&buf[..n]).map_err(|e| e.to_string())?;
        done += n as u64;
        if last.elapsed().as_millis() > 150 {
            let _ = app.emit("update-progress", (done, total));
            last = std::time::Instant::now();
        }
    }
    file.flush().map_err(|e| e.to_string())?;
    if total > 0 && done != total {
        return Err("download incompleto".into());
    }
    let _ = app.emit("update-progress", (done, total.max(done)));
    Ok(target.to_string_lossy().to_string())
}

/// Start the downloaded installer and close this program so it can be replaced.
#[tauri::command]
fn run_installer(app: tauri::AppHandle, path: String) -> Result<(), String> {
    if !Path::new(&path).is_file() {
        return Err("file non trovato".into());
    }
    assoc::shell_open(&path);
    let h = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(std::time::Duration::from_millis(800));
        h.exit(0);
    });
    Ok(())
}

#[tauri::command]
fn reveal_in_folder(path: String) {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        let _ = std::process::Command::new("explorer.exe")
            .raw_arg(format!("/select,\"{}\"", path))
            .spawn();
    }
    #[cfg(not(windows))]
    {
        let _ = path;
    }
}

/// Command-line modes used by the installer and by the "all users" elevation.
fn run_cli(args: &[String]) -> Option<i32> {
    match args.get(1).map(String::as_str) {
        Some("--assoc-apply") => {
            let scope = assoc::Scope::parse(args.get(2).map(String::as_str).unwrap_or("user"));
            let split = |s: Option<&String>| -> Vec<String> {
                s.map(|v| v.split(',').filter(|x| !x.is_empty() && *x != "-" && ALL_EXTS.contains(x)).map(String::from).collect())
                    .unwrap_or_default()
            };
            let enable = split(args.get(3));
            let disable = split(args.get(4));
            let res = assoc::apply_local(scope, &enable, &disable);
            if let Some(out) = args.get(5) {
                let _ = std::fs::write(out, serde_json::to_string(&res).unwrap_or_default());
            }
            Some(if res.ok { 0 } else { 1 })
        }
        Some("--edrawings-dump") => {
            let input = args.get(2)?;
            let out = args.get(3)?;
            let data = std::fs::read(input).ok()?;
            let res = edrawings::read(&data, input);
            let text = match res {
                Ok(r) => serde_json::to_string(&serde_json::json!({
                    "modelName": r.model_name, "writer": r.writer, "mmPerUnit": r.mm_per_unit,
                    "bodies": r.bodies.iter().map(|b| serde_json::json!({"name": b.name, "verts": b.positions.len()/3, "tris": b.indices.len()/3,
                        "first": b.positions.iter().take(9).collect::<Vec<_>>()})).collect::<Vec<_>>(),
                    "instances": r.instances.iter().map(|i| serde_json::json!({"m": i.matrix, "body": i.body, "color": i.color, "name": i.name, "path": i.path, "visible": i.visible})).collect::<Vec<_>>(),
                    "preview": r.preview_type, "notes": r.notes
                })).unwrap_or_default(),
                Err(e) => format!("ERROR {}", e),
            };
            let _ = std::fs::write(out, text);
            Some(0)
        }
        // after installing: put back the remembered file types and make .3dvp open with this program
        Some("--assoc-restore") => {
            restore_assoc();
            ensure_project_files();
            remember_assoc();
            Some(0)
        }
        Some("--ninjasight-find") => {
            let found = sys::find_ninjasight().map(|p| p.to_string_lossy().to_string()).unwrap_or_else(|| "NON TROVATO".into());
            if let Some(out) = args.get(2) {
                let _ = std::fs::write(out, found);
            }
            Some(0)
        }
        Some("--unregister-all") => {
            let all: Vec<&str> = ALL_EXTS.iter().chain(OLD_EXTS.iter()).copied().collect();
            assoc::unregister_all(&all);
            thumbs::unregister_all();
            Some(0)
        }
        Some("--assoc-status") => {
            let exts: Vec<String> = ALL_EXTS.iter().map(|s| s.to_string()).collect();
            let st = assoc::status(&exts);
            if let Some(out) = args.get(2) {
                let _ = std::fs::write(out, serde_json::to_string_pretty(&st).unwrap_or_default());
            }
            Some(0)
        }
        _ => None,
    }
}

fn main() {
    let args: Vec<String> = std::env::args().collect();
    if let Some(code) = run_cli(&args) {
        std::process::exit(code);
    }
    let files: Vec<String> = args
        .iter()
        .skip(1)
        .filter(|a| !a.starts_with("--"))
        .filter(|a| Path::new(a).is_file())
        .map(|a| std::fs::canonicalize(a).map(|p| p.to_string_lossy().trim_start_matches(r"\\?\").to_string()).unwrap_or_else(|_| a.clone()))
        .collect();

    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .manage(Startup(files, args.iter().any(|a| a == "--settings" || a == "--impostazioni")))
        .invoke_handler(tauri::generate_handler![
            app_info,
            startup_files,
            read_file,
            write_file_base64,
            find_related,
            read_edrawings,
            read_edrawings_bytes,
            read_solidcraft,
            assoc_status,
            assoc_apply,
            open_default_apps,
            reveal_in_folder,
            open_folder,
            write_file_raw,
            convert_external,
            download_update,
            run_installer,
            thumbs_status,
            thumbs_apply,
            thumb_save,
            thumb_load,
            prefs_load,
            prefs_save,
            sys_audit,
            sys_usage,
            gfx_get,
            gfx_set,
            app_restart,
            ninjasight_find,
            ninjasight_send,
            open_url
        ])
        .on_window_event(|w, ev| match ev {
            tauri::WindowEvent::Moved(_) | tauri::WindowEvent::Resized(_) => track_window(w),
            tauri::WindowEvent::CloseRequested { .. } => {
                track_window(w);
                save_window();
            }
            _ => {}
        })
        .setup(|app| {
            // the window is made here so the chosen graphics card reaches the web view
            let gfx = sys::gfx_load(&settings_dir());
            let _ = tauri::WebviewWindowBuilder::new(app, "main", tauri::WebviewUrl::App("index.html".into()))
                .title(format!("3D Visor PRO {}", app.package_info().version))
                .inner_size(1360.0, 860.0)
                .min_inner_size(820.0, 520.0)
                .center()
                .visible(false)
                .additional_browser_args(&sys::browser_args(&gfx))
                .build()?;
            sys::start_sampling();
            if let Some(w) = app.get_webview_window("main") {
                // the last size and place the window had when it was closed; the first time: maximised
                let saved: Option<WinState> = std::fs::read_to_string(win_file()).ok().and_then(|s| serde_json::from_str(&s).ok());
                let mut restored = false;
                if let Some(st) = saved {
                    *WIN.lock().unwrap() = st;
                    if st.known && st.w > 200 && st.h > 150 {
                        // only if that place is still on a screen
                        let on_screen = w.available_monitors().unwrap_or_default().iter().any(|m| {
                            let a = m.work_area();
                            let (ax, ay, aw, ah) = (a.position.x, a.position.y, a.size.width as i32, a.size.height as i32);
                            st.x + 80 < ax + aw && st.x + st.w as i32 - 80 > ax && st.y + 20 < ay + ah && st.y + 10 > ay - 40
                        });
                        if on_screen {
                            let _ = w.set_size(tauri::PhysicalSize::new(st.w, st.h));
                            let _ = w.set_position(tauri::PhysicalPosition::new(st.x, st.y));
                            restored = true;
                        }
                    }
                    if st.max {
                        let _ = w.maximize();
                        restored = true;
                    }
                }
                if !restored {
                    // a sensible normal size for when the user leaves full screen, then maximise
                    if let Ok(Some(mon)) = w.current_monitor() {
                        let scale = mon.scale_factor();
                        let area = mon.work_area();
                        let aw = area.size.width as f64 / scale;
                        let ah = area.size.height as f64 / scale;
                        let width = (aw * 0.92).min(1500.0).max(820.0_f64.min(aw));
                        let height = (ah * 0.92).min(940.0).max(520.0_f64.min(ah));
                        let _ = w.set_size(tauri::LogicalSize::new(width, height));
                        let _ = w.center();
                    }
                    let _ = w.maximize();
                }
                let _ = w.show();
                let _ = w.set_focus();
            }
            // registrations made by an older copy of the program follow this one
            // (VISOR_NO_REGISTRY: test runs that must not touch Windows' registry)
            if std::env::var_os("VISOR_NO_REGISTRY").is_none() {
                std::thread::spawn(|| {
                assoc::heal_paths(ALL_EXTS);
                thumbs::heal();
                // registrations taken away by a reinstall come back; the first time, remember what is there
                if assoc_memory_file().exists() {
                    restore_assoc();
                }
                // project files (.3dvp) belong to this program: checked at every start (a reinstall or
                // another program may have taken them away), unless the user turned them off in Settings
                ensure_project_files();
                remember_assoc();
                });
            }
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("errore durante l'avvio di 3D Visor PRO");
}
