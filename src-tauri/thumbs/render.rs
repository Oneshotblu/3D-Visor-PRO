//! A small software renderer: isometric view, z-buffer, soft studio shading, transparent background.
use crate::mesh::Mesh;
use crate::Image;

fn norm(v: [f32; 3]) -> [f32; 3] {
    let l = (v[0] * v[0] + v[1] * v[1] + v[2] * v[2]).sqrt().max(1e-12);
    [v[0] / l, v[1] / l, v[2] / l]
}
fn cross(a: [f32; 3], b: [f32; 3]) -> [f32; 3] {
    [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
}
fn dot(a: [f32; 3], b: [f32; 3]) -> f32 {
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}

pub fn draw(mesh: &Mesh, cx: u32) -> Option<Image> {
    let n = mesh.tris.len() / 9;
    if n == 0 {
        return None;
    }
    // the same isometric direction as the viewer
    let d = norm([1.0, 0.8, 1.2]);
    let up = [0.0, 1.0, 0.0];
    let right = norm(cross(up, d));
    let vup = cross(d, right);
    // projected bounds
    let (mut x0, mut x1, mut y0, mut y1) = (f32::MAX, f32::MIN, f32::MAX, f32::MIN);
    for p in mesh.tris.chunks_exact(3) {
        let q = [p[0], p[1], p[2]];
        if !q.iter().all(|v| v.is_finite()) {
            continue;
        }
        let (x, y) = (dot(q, right), dot(q, vup));
        x0 = x0.min(x);
        x1 = x1.max(x);
        y0 = y0.min(y);
        y1 = y1.max(y);
    }
    if !(x1 > x0 || y1 > y0) {
        return None;
    }
    // 2× supersampling
    let ss = 2u32;
    let size = cx * ss;
    let span = (x1 - x0).max(y1 - y0).max(1e-9);
    let k = (size as f32 * 0.9) / span;
    let ox = size as f32 / 2.0 - (x0 + x1) / 2.0 * k;
    let oy = size as f32 / 2.0 + (y0 + y1) / 2.0 * k;
    let w = size as usize;
    let mut zbuf = vec![f32::MIN; w * w];
    let mut col = vec![[0f32; 3]; w * w];
    let l1 = norm([0.4, 0.9, 0.6]);
    let l2 = norm([-0.7, 0.2, 0.5]);
    let base = [0.70f32, 0.75, 0.80];
    for t in 0..n {
        let p = &mesh.tris[t * 9..t * 9 + 9];
        let a = [p[0], p[1], p[2]];
        let b = [p[3], p[4], p[5]];
        let c = [p[6], p[7], p[8]];
        if !p.iter().all(|v| v.is_finite()) {
            continue;
        }
        let nrm = cross([b[0] - a[0], b[1] - a[1], b[2] - a[2]], [c[0] - a[0], c[1] - a[1], c[2] - a[2]]);
        if dot(nrm, nrm) < 1e-30 {
            continue;
        }
        let mut nn = norm(nrm);
        if dot(nn, d) < 0.0 {
            nn = [-nn[0], -nn[1], -nn[2]]; // double sided
        }
        let shade = 0.30 + 0.55 * dot(nn, l1).max(0.0) + 0.25 * dot(nn, l2).max(0.0) + 0.12 * nn[1].max(0.0);
        let rgb = [(base[0] * shade).min(1.0), (base[1] * shade).min(1.0), (base[2] * shade).min(1.0)];
        let sp = |q: [f32; 3]| -> [f32; 3] { [ox + dot(q, right) * k, oy - dot(q, vup) * k, dot(q, d)] };
        let (pa, pb, pc) = (sp(a), sp(b), sp(c));
        let minx = pa[0].min(pb[0]).min(pc[0]).floor().max(0.0) as i64;
        let maxx = pa[0].max(pb[0]).max(pc[0]).ceil().min(w as f32 - 1.0) as i64;
        let miny = pa[1].min(pb[1]).min(pc[1]).floor().max(0.0) as i64;
        let maxy = pa[1].max(pb[1]).max(pc[1]).ceil().min(w as f32 - 1.0) as i64;
        if minx > maxx || miny > maxy {
            continue;
        }
        let area = (pb[0] - pa[0]) * (pc[1] - pa[1]) - (pb[1] - pa[1]) * (pc[0] - pa[0]);
        if area.abs() < 1e-12 {
            continue;
        }
        for y in miny..=maxy {
            let fy = y as f32 + 0.5;
            for x in minx..=maxx {
                let fx = x as f32 + 0.5;
                let w0 = ((pb[0] - fx) * (pc[1] - fy) - (pb[1] - fy) * (pc[0] - fx)) / area;
                let w1 = ((pc[0] - fx) * (pa[1] - fy) - (pc[1] - fy) * (pa[0] - fx)) / area;
                let w2 = 1.0 - w0 - w1;
                if w0 < -1e-4 || w1 < -1e-4 || w2 < -1e-4 {
                    continue;
                }
                let z = w0 * pa[2] + w1 * pb[2] + w2 * pc[2];
                let i = y as usize * w + x as usize;
                if z > zbuf[i] {
                    zbuf[i] = z;
                    col[i] = rgb;
                }
            }
        }
    }
    // outline: darken pixels at depth jumps, for a crisper look
    let span_z = span;
    let mut out = vec![0u8; (cx * cx * 4) as usize];
    for y in 0..cx as usize {
        for x in 0..cx as usize {
            let mut acc = [0f32; 4];
            for sy in 0..ss as usize {
                for sx in 0..ss as usize {
                    let px = x * ss as usize + sx;
                    let py = y * ss as usize + sy;
                    let i = py * w + px;
                    if zbuf[i] == f32::MIN {
                        continue;
                    }
                    let mut c = col[i];
                    let edge = [(1i64, 0i64), (0, 1), (-1, 0), (0, -1)].iter().any(|(dx, dy)| {
                        let qx = px as i64 + dx;
                        let qy = py as i64 + dy;
                        if qx < 0 || qy < 0 || qx >= w as i64 || qy >= w as i64 {
                            return true;
                        }
                        let j = qy as usize * w + qx as usize;
                        zbuf[j] == f32::MIN || (zbuf[j] - zbuf[i]).abs() > span_z * 0.02
                    });
                    if edge {
                        c = [c[0] * 0.45, c[1] * 0.45, c[2] * 0.48];
                    }
                    acc[0] += c[0];
                    acc[1] += c[1];
                    acc[2] += c[2];
                    acc[3] += 1.0;
                }
            }
            let n = (ss * ss) as f32;
            let a = acc[3] / n; // coverage
            let o = (y * cx as usize + x) * 4;
            // premultiplied BGRA: sum of colours / samples already is colour × coverage
            out[o] = ((acc[2] / n) * 255.0).round().min(255.0) as u8;
            out[o + 1] = ((acc[1] / n) * 255.0).round().min(255.0) as u8;
            out[o + 2] = ((acc[0] / n) * 255.0).round().min(255.0) as u8;
            out[o + 3] = (a * 255.0).round().min(255.0) as u8;
        }
    }
    Some(Image { w: cx, h: cx, px: out })
}
