//! Tiny mesh readers: STL (binary / text), OBJ, PLY (text / binary little endian) and GLB.
//! Every reader returns world triangles with Y up, like the viewer shows them.

pub struct Mesh {
    pub tris: Vec<f32>, // 9 floats per triangle
}

const MAX_TRIS: usize = 6_000_000;

pub fn read_any(d: &[u8]) -> Option<Mesh> {
    if d.starts_with(b"glTF") {
        return glb(d);
    }
    if d.starts_with(b"ply") {
        return ply(d); // the viewer shows PLY with Y up
    }
    if d.len() >= 84 {
        let n = u32::from_le_bytes([d[80], d[81], d[82], d[83]]) as usize;
        if n > 0 && 84 + n * 50 == d.len() {
            return stl_binary(d, n).map(z_up);
        }
    }
    let head = String::from_utf8_lossy(&d[..d.len().min(4096)]).to_ascii_lowercase();
    if head.trim_start().starts_with("solid") && head.contains("facet") {
        return stl_text(d).map(z_up);
    }
    if head.lines().any(|l| l.starts_with("v ")) {
        return obj(d);
    }
    // binary STL with a wrong count in the header
    if d.len() >= 134 && (d.len() - 84) % 50 == 0 {
        return stl_binary(d, (d.len() - 84) / 50).map(z_up);
    }
    None
}

/// CAD meshes (STL, PLY) use Z up: turn them like the viewer does
fn z_up(mut m: Mesh) -> Mesh {
    for p in m.tris.chunks_exact_mut(3) {
        let (y, z) = (p[1], p[2]);
        p[1] = z;
        p[2] = -y;
    }
    m
}

fn f32le(d: &[u8], o: usize) -> f32 {
    f32::from_le_bytes([d[o], d[o + 1], d[o + 2], d[o + 3]])
}

fn stl_binary(d: &[u8], n: usize) -> Option<Mesh> {
    let n = n.min(MAX_TRIS).min((d.len() - 84) / 50);
    let mut tris = Vec::with_capacity(n * 9);
    for i in 0..n {
        let o = 84 + i * 50 + 12;
        for k in 0..9 {
            tris.push(f32le(d, o + k * 4));
        }
    }
    Some(Mesh { tris })
}

fn stl_text(d: &[u8]) -> Option<Mesh> {
    let s = String::from_utf8_lossy(d);
    let mut tris = Vec::new();
    for line in s.lines() {
        let t = line.trim_start();
        if let Some(rest) = t.strip_prefix("vertex") {
            for v in rest.split_whitespace().take(3) {
                tris.push(v.parse::<f32>().unwrap_or(0.0));
            }
            if tris.len() >= MAX_TRIS * 9 {
                break;
            }
        }
    }
    tris.truncate(tris.len() / 9 * 9);
    if tris.is_empty() {
        None
    } else {
        Some(Mesh { tris })
    }
}

fn obj(d: &[u8]) -> Option<Mesh> {
    let s = String::from_utf8_lossy(d);
    let mut v: Vec<[f32; 3]> = Vec::new();
    let mut tris = Vec::new();
    for line in s.lines() {
        let mut it = line.split_whitespace();
        match it.next() {
            Some("v") => {
                let mut p = [0f32; 3];
                for (k, x) in it.take(3).enumerate() {
                    p[k] = x.parse().unwrap_or(0.0);
                }
                v.push(p);
            }
            Some("f") => {
                let idx: Vec<usize> = it
                    .filter_map(|t| {
                        let i: i64 = t.split('/').next()?.parse().ok()?;
                        let n = v.len() as i64;
                        let j = if i < 0 { n + i } else { i - 1 };
                        if j >= 0 && j < n {
                            Some(j as usize)
                        } else {
                            None
                        }
                    })
                    .collect();
                for k in 1..idx.len().saturating_sub(1) {
                    for &q in &[idx[0], idx[k], idx[k + 1]] {
                        tris.extend_from_slice(&v[q]);
                    }
                }
                if tris.len() >= MAX_TRIS * 9 {
                    break;
                }
            }
            _ => {}
        }
    }
    if tris.is_empty() {
        None
    } else {
        Some(Mesh { tris })
    }
}

fn ply(d: &[u8]) -> Option<Mesh> {
    let end = d.windows(10).position(|w| w == b"end_header")? + 10;
    let mut body = end;
    while body < d.len() && (d[body] == b'\r' || d[body] == b'\n') {
        body += 1;
        if d[body - 1] == b'\n' {
            break;
        }
    }
    let header = String::from_utf8_lossy(&d[..end]);
    let mut format = "";
    let mut nv = 0usize;
    let mut nf = 0usize;
    let mut vprops: Vec<String> = Vec::new(); // types of vertex properties
    let mut xyz = [usize::MAX; 3];
    let mut face_types = ("uchar".to_string(), "int".to_string());
    let mut cur = "";
    for l in header.lines() {
        let p: Vec<&str> = l.split_whitespace().collect();
        match p.as_slice() {
            ["format", f, ..] => format = if f.starts_with("ascii") { "ascii" } else if f.contains("little") { "le" } else { "be" },
            ["element", "vertex", n] => {
                nv = n.parse().unwrap_or(0);
                cur = "v";
            }
            ["element", "face", n] => {
                nf = n.parse().unwrap_or(0);
                cur = "f";
            }
            ["element", ..] => cur = "x",
            ["property", "list", a, b, _] if cur == "f" => face_types = (a.to_string(), b.to_string()),
            ["property", t, name] if cur == "v" => {
                match *name {
                    "x" => xyz[0] = vprops.len(),
                    "y" => xyz[1] = vprops.len(),
                    "z" => xyz[2] = vprops.len(),
                    _ => {}
                }
                vprops.push(t.to_string());
            }
            _ => {}
        }
    }
    if format == "be" || nv == 0 || xyz.iter().any(|&i| i == usize::MAX) {
        return None;
    }
    let mut verts: Vec<[f32; 3]> = Vec::with_capacity(nv.min(50_000_000));
    let mut tris = Vec::new();
    if format == "ascii" {
        let s = String::from_utf8_lossy(&d[body..]);
        let mut lines = s.lines();
        for _ in 0..nv {
            let l = lines.next()?;
            let f: Vec<f32> = l.split_whitespace().map(|x| x.parse().unwrap_or(0.0)).collect();
            verts.push([*f.get(xyz[0])?, *f.get(xyz[1])?, *f.get(xyz[2])?]);
        }
        for _ in 0..nf {
            let Some(l) = lines.next() else { break };
            let f: Vec<usize> = l.split_whitespace().filter_map(|x| x.parse().ok()).collect();
            if f.is_empty() {
                continue;
            }
            let n = f[0];
            let idx = &f[1..(1 + n).min(f.len())];
            for k in 1..idx.len().saturating_sub(1) {
                for &q in &[idx[0], idx[k], idx[k + 1]] {
                    tris.extend_from_slice(verts.get(q)?);
                }
            }
        }
    } else {
        let size = |t: &str| match t {
            "char" | "uchar" | "int8" | "uint8" => 1,
            "short" | "ushort" | "int16" | "uint16" => 2,
            "double" | "float64" => 8,
            _ => 4,
        };
        let read = |t: &str, o: usize| -> Option<f64> {
            let b = d.get(o..o + size(t))?;
            Some(match t {
                "char" | "int8" => b[0] as i8 as f64,
                "uchar" | "uint8" => b[0] as f64,
                "short" | "int16" => i16::from_le_bytes([b[0], b[1]]) as f64,
                "ushort" | "uint16" => u16::from_le_bytes([b[0], b[1]]) as f64,
                "int" | "int32" => i32::from_le_bytes([b[0], b[1], b[2], b[3]]) as f64,
                "uint" | "uint32" => u32::from_le_bytes([b[0], b[1], b[2], b[3]]) as f64,
                "double" | "float64" => f64::from_le_bytes(b.try_into().ok()?),
                _ => f32::from_le_bytes([b[0], b[1], b[2], b[3]]) as f64,
            })
        };
        let offs: Vec<usize> = vprops.iter().scan(0, |acc, t| {
            let o = *acc;
            *acc += size(t);
            Some(o)
        }).collect();
        let stride: usize = vprops.iter().map(|t| size(t)).sum();
        let mut o = body;
        for _ in 0..nv {
            let p = [read(&vprops[xyz[0]], o + offs[xyz[0]])? as f32, read(&vprops[xyz[1]], o + offs[xyz[1]])? as f32, read(&vprops[xyz[2]], o + offs[xyz[2]])? as f32];
            verts.push(p);
            o += stride;
        }
        let (ct, it) = (face_types.0.as_str(), face_types.1.as_str());
        for _ in 0..nf {
            let Some(n) = read(ct, o) else { break };
            o += size(ct);
            let n = n as usize;
            let mut idx = Vec::with_capacity(n);
            for _ in 0..n {
                idx.push(read(it, o)? as usize);
                o += size(it);
            }
            for k in 1..idx.len().saturating_sub(1) {
                for &q in &[idx[0], idx[k], idx[k + 1]] {
                    tris.extend_from_slice(verts.get(q)?);
                }
            }
            if tris.len() >= MAX_TRIS * 9 {
                break;
            }
        }
    }
    if tris.is_empty() {
        None
    } else {
        Some(Mesh { tris })
    }
}

// ---------------------------------------------------------------- GLB

type M4 = [f32; 16]; // column major

fn mul(a: &M4, b: &M4) -> M4 {
    let mut r = [0f32; 16];
    for c in 0..4 {
        for row in 0..4 {
            r[c * 4 + row] = (0..4).map(|k| a[k * 4 + row] * b[c * 4 + k]).sum();
        }
    }
    r
}

fn node_matrix(n: &serde_json::Value) -> M4 {
    if let Some(m) = n.get("matrix").and_then(|v| v.as_array()) {
        let mut r = [0f32; 16];
        for (i, x) in m.iter().take(16).enumerate() {
            r[i] = x.as_f64().unwrap_or(0.0) as f32;
        }
        return r;
    }
    let arr = |k: &str, def: &[f32]| -> Vec<f32> {
        n.get(k).and_then(|v| v.as_array()).map(|a| a.iter().map(|x| x.as_f64().unwrap_or(0.0) as f32).collect()).unwrap_or_else(|| def.to_vec())
    };
    let t = arr("translation", &[0.0, 0.0, 0.0]);
    let q = arr("rotation", &[0.0, 0.0, 0.0, 1.0]);
    let s = arr("scale", &[1.0, 1.0, 1.0]);
    let (x, y, z, w) = (q[0], q[1], q[2], q[3]);
    [
        (1.0 - 2.0 * (y * y + z * z)) * s[0],
        (2.0 * (x * y + z * w)) * s[0],
        (2.0 * (x * z - y * w)) * s[0],
        0.0,
        (2.0 * (x * y - z * w)) * s[1],
        (1.0 - 2.0 * (x * x + z * z)) * s[1],
        (2.0 * (y * z + x * w)) * s[1],
        0.0,
        (2.0 * (x * z + y * w)) * s[2],
        (2.0 * (y * z - x * w)) * s[2],
        (1.0 - 2.0 * (x * x + y * y)) * s[2],
        0.0,
        t[0],
        t[1],
        t[2],
        1.0,
    ]
}

fn glb(d: &[u8]) -> Option<Mesh> {
    let u32at = |o: usize| -> Option<u32> { Some(u32::from_le_bytes(d.get(o..o + 4)?.try_into().ok()?)) };
    let jlen = u32at(12)? as usize;
    let json: serde_json::Value = serde_json::from_slice(d.get(20..20 + jlen)?).ok()?;
    let bin_off = 20 + jlen + 8;
    let bin = d.get(bin_off..).unwrap_or(&[]);
    let views = json.get("bufferViews")?.as_array()?;
    let accs = json.get("accessors")?.as_array()?;
    let meshes = json.get("meshes")?.as_array()?;
    let nodes = json.get("nodes").and_then(|v| v.as_array()).cloned().unwrap_or_default();
    let acc_data = |i: usize| -> Option<(Vec<f32>, usize)> {
        let a = accs.get(i)?;
        let count = a.get("count")?.as_u64()? as usize;
        let ncomp = match a.get("type")?.as_str()? {
            "SCALAR" => 1,
            "VEC2" => 2,
            "VEC3" => 3,
            "VEC4" => 4,
            _ => return None,
        };
        let ct = a.get("componentType")?.as_u64()?;
        let csize = match ct {
            5120 | 5121 => 1,
            5122 | 5123 => 2,
            _ => 4,
        };
        let v = views.get(a.get("bufferView")?.as_u64()? as usize)?;
        if v.get("buffer").and_then(|b| b.as_u64()).unwrap_or(0) != 0 {
            return None;
        }
        let base = v.get("byteOffset").and_then(|x| x.as_u64()).unwrap_or(0) as usize + a.get("byteOffset").and_then(|x| x.as_u64()).unwrap_or(0) as usize;
        let stride = v.get("byteStride").and_then(|x| x.as_u64()).map(|x| x as usize).unwrap_or(ncomp * csize);
        let mut out = Vec::with_capacity(count * ncomp);
        for e in 0..count {
            for c in 0..ncomp {
                let o = base + e * stride + c * csize;
                let b = bin.get(o..o + csize)?;
                out.push(match ct {
                    5126 => f32::from_le_bytes(b.try_into().ok()?),
                    5125 => u32::from_le_bytes(b.try_into().ok()?) as f32,
                    5123 => u16::from_le_bytes(b.try_into().ok()?) as f32,
                    5122 => i16::from_le_bytes(b.try_into().ok()?) as f32,
                    5121 => b[0] as f32,
                    _ => b[0] as i8 as f32,
                });
            }
        }
        Some((out, ncomp))
    };
    let mut tris = Vec::new();
    let add_mesh = |mi: usize, m: &M4, tris: &mut Vec<f32>| {
        let Some(mesh) = meshes.get(mi) else { return };
        let Some(prims) = mesh.get("primitives").and_then(|p| p.as_array()) else { return };
        for p in prims {
            if p.get("mode").and_then(|x| x.as_u64()).unwrap_or(4) != 4 {
                continue;
            }
            let Some(pi) = p.get("attributes").and_then(|a| a.get("POSITION")).and_then(|x| x.as_u64()) else { continue };
            let Some((pos, 3)) = acc_data(pi as usize) else { continue };
            let nverts = pos.len() / 3;
            let idx: Vec<usize> = match p.get("indices").and_then(|x| x.as_u64()) {
                Some(ii) => acc_data(ii as usize).map(|(v, _)| v.into_iter().map(|x| x as usize).collect()).unwrap_or_default(),
                None => (0..nverts).collect(),
            };
            for &i in idx.iter().take(idx.len() / 3 * 3) {
                if i >= nverts || tris.len() >= MAX_TRIS * 9 {
                    continue;
                }
                let (x, y, z) = (pos[i * 3], pos[i * 3 + 1], pos[i * 3 + 2]);
                tris.push(m[0] * x + m[4] * y + m[8] * z + m[12]);
                tris.push(m[1] * x + m[5] * y + m[9] * z + m[13]);
                tris.push(m[2] * x + m[6] * y + m[10] * z + m[14]);
            }
        }
    };
    // walk the scene graph
    let scene = json.get("scene").and_then(|s| s.as_u64()).unwrap_or(0) as usize;
    let roots: Vec<usize> = json
        .get("scenes")
        .and_then(|s| s.as_array())
        .and_then(|s| s.get(scene))
        .and_then(|s| s.get("nodes"))
        .and_then(|n| n.as_array())
        .map(|a| a.iter().filter_map(|x| x.as_u64().map(|v| v as usize)).collect())
        .unwrap_or_else(|| (0..nodes.len()).collect());
    let ident: M4 = [1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0];
    let mut stack: Vec<(usize, M4, u32)> = roots.into_iter().map(|r| (r, ident, 0)).collect();
    while let Some((ni, parent, depth)) = stack.pop() {
        let Some(n) = nodes.get(ni) else { continue };
        if depth > 64 {
            continue;
        }
        let m = mul(&parent, &node_matrix(n));
        if let Some(mi) = n.get("mesh").and_then(|x| x.as_u64()) {
            add_mesh(mi as usize, &m, &mut tris);
        }
        if let Some(ch) = n.get("children").and_then(|c| c.as_array()) {
            for c in ch {
                if let Some(c) = c.as_u64() {
                    stack.push((c as usize, m, depth + 1));
                }
            }
        }
    }
    if tris.is_empty() && nodes.is_empty() {
        for i in 0..meshes.len() {
            add_mesh(i, &ident, &mut tris);
        }
    }
    if tris.is_empty() {
        None
    } else {
        Some(Mesh { tris })
    }
}
