//! The PC the program runs on: a quick audit (processor, memory, graphics cards), live use of
//! CPU / GPU / memory for the status bar, the graphics-card choice for the web view, and the
//! NinjaSight PRO image viewer.

use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use std::sync::Mutex;

#[derive(Serialize, Clone, Default)]
#[serde(rename_all = "camelCase")]
pub struct Gpu {
    pub name: String,
    pub vram_gb: f64,
    pub driver: String,
}

#[derive(Serialize, Clone, Default)]
#[serde(rename_all = "camelCase")]
pub struct Audit {
    pub os: String,
    pub cpu: String,
    pub cores: u32,
    pub ram_gb: f64,
    pub gpus: Vec<Gpu>,
}

#[derive(Serialize, Clone, Copy, Default)]
#[serde(rename_all = "camelCase")]
pub struct Usage {
    pub cpu: f32,               // %
    pub mem: f32,               // %
    pub gpu: Option<f32>,       // % (3D engines), None when Windows does not report it
    pub mem_used_gb: f32,
    pub mem_total_gb: f32,
}

static USAGE: Mutex<Usage> = Mutex::new(Usage { cpu: 0.0, mem: 0.0, gpu: None, mem_used_gb: 0.0, mem_total_gb: 0.0 });

pub fn usage() -> Usage {
    *USAGE.lock().unwrap()
}

/// graphics choice, read before the window exists
#[derive(Serialize, Deserialize, Clone)]
pub struct Gfx {
    pub gpu: String, // "high" (most powerful card), "low" (power saving card), "soft" (no acceleration)
}

impl Default for Gfx {
    fn default() -> Self {
        Gfx { gpu: "high".into() }
    }
}

pub fn gfx_file(dir: &Path) -> PathBuf {
    dir.join("grafica.json")
}

pub fn gfx_load(dir: &Path) -> Gfx {
    std::fs::read_to_string(gfx_file(dir)).ok().and_then(|s| serde_json::from_str(&s).ok()).unwrap_or_default()
}

pub fn gfx_save(dir: &Path, g: &Gfx) -> std::io::Result<()> {
    std::fs::create_dir_all(dir)?;
    std::fs::write(gfx_file(dir), serde_json::to_string(g).unwrap_or_default())
}

/// browser arguments for the chosen card (the defaults Tauri would use come first)
pub fn browser_args(g: &Gfx) -> String {
    let mut a = String::from("--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection --ignore-gpu-blocklist");
    match g.gpu.as_str() {
        "low" => a.push_str(" --force_low_power_gpu"),
        "soft" => a.push_str(" --use-angle=swiftshader --enable-unsafe-swiftshader"),
        _ => a.push_str(" --force_high_performance_gpu"),
    }
    a
}

#[cfg(windows)]
mod imp {
    use super::*;
    use winreg::enums::*;
    use winreg::RegKey;

    fn os_name() -> String {
        let hklm = RegKey::predef(HKEY_LOCAL_MACHINE);
        let Ok(k) = hklm.open_subkey(r"SOFTWARE\Microsoft\Windows NT\CurrentVersion") else { return "Windows".into() };
        let build: String = k.get_value("CurrentBuild").unwrap_or_default();
        let disp: String = k.get_value("DisplayVersion").unwrap_or_default();
        let mut name: String = k.get_value("ProductName").unwrap_or_else(|_| "Windows".into());
        if build.parse::<u32>().unwrap_or(0) >= 22000 {
            name = name.replace("Windows 10", "Windows 11");
        }
        format!("{} {} (build {})", name, disp, build).replace("  ", " ")
    }

    pub fn audit() -> Audit {
        let hklm = RegKey::predef(HKEY_LOCAL_MACHINE);
        let cpu: String = hklm
            .open_subkey(r"HARDWARE\DESCRIPTION\System\CentralProcessor\0")
            .and_then(|k| k.get_value("ProcessorNameString"))
            .map(|s: String| s.trim().to_string())
            .unwrap_or_else(|_| "Processore".into());
        let cores = std::thread::available_parallelism().map(|n| n.get() as u32).unwrap_or(1);
        let ram_gb = mem_status().map(|m| m.ullTotalPhys as f64 / 1073741824.0).unwrap_or(0.0);
        let mut gpus = Vec::new();
        if let Ok(cls) = hklm.open_subkey(r"SYSTEM\CurrentControlSet\Control\Class\{4d36e968-e325-11ce-bfc1-08002be10318}") {
            for sub in cls.enum_keys().flatten() {
                if sub.len() != 4 {
                    continue;
                }
                let Ok(k) = cls.open_subkey(&sub) else { continue };
                let name: String = k.get_value("DriverDesc").unwrap_or_default();
                if name.is_empty() || name.contains("Basic Display") || name.contains("Remote") || name.contains("Indirect") || name.contains("Virtual") {
                    continue;
                }
                let driver: String = k.get_value("DriverVersion").unwrap_or_default();
                let vram = k
                    .get_raw_value("HardwareInformation.qwMemorySize")
                    .ok()
                    .and_then(|v| v.bytes.get(..8).map(|b| u64::from_le_bytes(b.try_into().unwrap())))
                    .or_else(|| k.get_raw_value("HardwareInformation.MemorySize").ok().and_then(|v| v.bytes.get(..4).map(|b| u32::from_le_bytes(b.try_into().unwrap()) as u64)))
                    .unwrap_or(0);
                if gpus.iter().any(|g: &Gpu| g.name == name) {
                    continue;
                }
                gpus.push(Gpu { name, vram_gb: vram as f64 / 1073741824.0, driver });
            }
        }
        Audit { os: os_name(), cpu, cores, ram_gb, gpus }
    }

    fn mem_status() -> Option<windows_sys::Win32::System::SystemInformation::MEMORYSTATUSEX> {
        use windows_sys::Win32::System::SystemInformation::{GlobalMemoryStatusEx, MEMORYSTATUSEX};
        let mut m: MEMORYSTATUSEX = unsafe { std::mem::zeroed() };
        m.dwLength = std::mem::size_of::<MEMORYSTATUSEX>() as u32;
        if unsafe { GlobalMemoryStatusEx(&mut m) } != 0 {
            Some(m)
        } else {
            None
        }
    }

    fn system_times() -> Option<(u64, u64)> {
        use windows_sys::Win32::Foundation::FILETIME;
        use windows_sys::Win32::System::Threading::GetSystemTimes;
        let mut i: FILETIME = unsafe { std::mem::zeroed() };
        let mut k = i;
        let mut u = i;
        if unsafe { GetSystemTimes(&mut i, &mut k, &mut u) } == 0 {
            return None;
        }
        let f = |t: FILETIME| ((t.dwHighDateTime as u64) << 32) | t.dwLowDateTime as u64;
        // kernel time includes idle time
        Some((f(i), f(k) + f(u)))
    }

    /// GPU use: the 3D engines of every process, from Windows' performance counters
    struct GpuCounter {
        query: isize,
        counter: isize,
    }

    impl GpuCounter {
        fn open() -> Option<GpuCounter> {
            use windows_sys::Win32::System::Performance::*;
            let mut query: isize = 0;
            if unsafe { PdhOpenQueryW(std::ptr::null(), 0, &mut query) } != 0 {
                return None;
            }
            let path: Vec<u16> = r"\GPU Engine(*engtype_3D)\Utilization Percentage".encode_utf16().chain(Some(0)).collect();
            let mut counter: isize = 0;
            if unsafe { PdhAddEnglishCounterW(query, path.as_ptr(), 0, &mut counter) } != 0 {
                return None;
            }
            unsafe { PdhCollectQueryData(query) };
            Some(GpuCounter { query, counter })
        }

        fn read(&self) -> Option<f32> {
            use windows_sys::Win32::System::Performance::*;
            unsafe {
                if PdhCollectQueryData(self.query) != 0 {
                    return None;
                }
                let mut size: u32 = 0;
                let mut count: u32 = 0;
                let r = PdhGetFormattedCounterArrayW(self.counter, PDH_FMT_DOUBLE, &mut size, &mut count, std::ptr::null_mut());
                if r != PDH_MORE_DATA || size == 0 {
                    return Some(0.0);
                }
                let mut buf = vec![0u8; size as usize + 16];
                let items = buf.as_mut_ptr() as *mut PDH_FMT_COUNTERVALUE_ITEM_W;
                if PdhGetFormattedCounterArrayW(self.counter, PDH_FMT_DOUBLE, &mut size, &mut count, items) != 0 {
                    return None;
                }
                // busiest adapter: sum per "luid", keep the highest
                let mut per: std::collections::HashMap<String, f64> = std::collections::HashMap::new();
                for i in 0..count as usize {
                    let it = &*items.add(i);
                    let mut len = 0;
                    while *it.szName.add(len) != 0 {
                        len += 1;
                    }
                    let name = String::from_utf16_lossy(std::slice::from_raw_parts(it.szName, len));
                    let luid = name.split("_phys").next().unwrap_or("").split("luid_").nth(1).unwrap_or("").to_string();
                    *per.entry(luid).or_insert(0.0) += it.FmtValue.Anonymous.doubleValue;
                }
                Some(per.values().cloned().fold(0.0, f64::max).min(100.0) as f32)
            }
        }
    }

    pub fn start_sampling() {
        std::thread::spawn(|| {
            let gpu = GpuCounter::open();
            let mut last = system_times();
            loop {
                std::thread::sleep(std::time::Duration::from_millis(1000));
                let now = system_times();
                let cpu = match (last, now) {
                    (Some((i0, t0)), Some((i1, t1))) if t1 > t0 => (1.0 - (i1 - i0) as f64 / (t1 - t0) as f64).clamp(0.0, 1.0) as f32 * 100.0,
                    _ => 0.0,
                };
                last = now;
                let (mem, used, total) = mem_status()
                    .map(|m| (m.dwMemoryLoad as f32, (m.ullTotalPhys - m.ullAvailPhys) as f32 / 1073741824.0, m.ullTotalPhys as f32 / 1073741824.0))
                    .unwrap_or((0.0, 0.0, 0.0));
                let g = gpu.as_ref().and_then(|g| g.read());
                *USAGE.lock().unwrap() = Usage { cpu, mem, gpu: g, mem_used_gb: used, mem_total_gb: total };
            }
        });
    }

    /// NinjaSight PRO, if installed: its program file
    pub fn find_ninjasight() -> Option<PathBuf> {
        let looks = |p: &Path| p.is_file() && p.extension().map(|e| e.eq_ignore_ascii_case("exe")).unwrap_or(false);
        let in_dir = |d: &Path| -> Option<PathBuf> {
            let mut best: Option<PathBuf> = None;
            for e in std::fs::read_dir(d).ok()?.flatten() {
                let p = e.path();
                let n = e.file_name().to_string_lossy().to_lowercase();
                if looks(&p) && !n.contains("unins") && !n.contains("setup") && !n.contains("update") {
                    if n.contains("ninja") {
                        return Some(p);
                    }
                    best.get_or_insert(p);
                }
            }
            best
        };
        // installed programs list
        for (hive, path) in [
            (HKEY_CURRENT_USER, r"Software\Microsoft\Windows\CurrentVersion\Uninstall"),
            (HKEY_LOCAL_MACHINE, r"SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall"),
            (HKEY_LOCAL_MACHINE, r"SOFTWARE\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall"),
        ] {
            let Ok(root) = RegKey::predef(hive).open_subkey(path) else { continue };
            for sub in root.enum_keys().flatten() {
                let Ok(k) = root.open_subkey(&sub) else { continue };
                let name: String = k.get_value("DisplayName").unwrap_or_default();
                if !name.to_lowercase().replace(' ', "").contains("ninjasight") {
                    continue;
                }
                let icon: String = k.get_value("DisplayIcon").unwrap_or_default();
                let icon = PathBuf::from(icon.split(',').next().unwrap_or("").trim_matches('"'));
                if looks(&icon) && !icon.to_string_lossy().to_lowercase().contains("unins") {
                    return Some(icon);
                }
                let loc: String = k.get_value("InstallLocation").unwrap_or_default();
                if !loc.is_empty() {
                    if let Some(p) = in_dir(Path::new(loc.trim_matches('"'))) {
                        return Some(p);
                    }
                }
            }
        }
        // usual folders
        let mut roots: Vec<PathBuf> = Vec::new();
        for v in ["LOCALAPPDATA", "ProgramFiles", "ProgramW6432", "ProgramFiles(x86)"] {
            if let Some(b) = std::env::var_os(v) {
                let b = PathBuf::from(b);
                roots.push(if v == "LOCALAPPDATA" { b.join("Programs") } else { b });
            }
        }
        for r in roots {
            let Ok(rd) = std::fs::read_dir(&r) else { continue };
            for e in rd.flatten() {
                let n = e.file_name().to_string_lossy().to_lowercase().replace(' ', "");
                if n.contains("ninjasight") && e.path().is_dir() {
                    if let Some(p) = in_dir(&e.path()) {
                        return Some(p);
                    }
                }
            }
        }
        None
    }
}

#[cfg(windows)]
pub use imp::*;

#[cfg(not(windows))]
mod imp_other {
    use super::*;
    pub fn audit() -> Audit {
        Audit::default()
    }
    pub fn start_sampling() {}
    pub fn find_ninjasight() -> Option<PathBuf> {
        None
    }
}

#[cfg(not(windows))]
pub use imp_other::*;
