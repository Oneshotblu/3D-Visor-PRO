// Converters: binary STL and STEP (AP214, one faceted solid per body) from the displayed geometry.
export interface ExportBody {
  name: string;
  positions: Float32Array; // triangles, model coordinates in mm (9 floats per triangle)
}

export function writeStl(bodies: ExportBody[], title: string): Uint8Array {
  const tris = bodies.reduce((n, b) => n + b.positions.length / 9, 0);
  const out = new Uint8Array(84 + tris * 50);
  const dv = new DataView(out.buffer);
  const head = `3D Visor PRO - ${title}`.slice(0, 79);
  for (let i = 0; i < head.length; i++) out[i] = head.charCodeAt(i) & 0x7f;
  dv.setUint32(80, tris, true);
  let o = 84;
  for (const b of bodies) {
    const p = b.positions;
    for (let i = 0; i < p.length; i += 9) {
      const ux = p[i + 3] - p[i], uy = p[i + 4] - p[i + 1], uz = p[i + 5] - p[i + 2];
      const vx = p[i + 6] - p[i], vy = p[i + 7] - p[i + 1], vz = p[i + 8] - p[i + 2];
      let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
      const l = Math.hypot(nx, ny, nz) || 1;
      nx /= l;
      ny /= l;
      nz /= l;
      dv.setFloat32(o, nx, true);
      dv.setFloat32(o + 4, ny, true);
      dv.setFloat32(o + 8, nz, true);
      for (let k = 0; k < 9; k++) dv.setFloat32(o + 12 + k * 4, p[i + k], true);
      dv.setUint16(o + 48, 0, true);
      o += 50;
    }
  }
  return out;
}

const num = (v: number) => {
  if (!isFinite(v) || Math.abs(v) < 1e-12) return '0.';
  const s = (Math.round(v * 1e6) / 1e6).toString();
  return s.includes('.') || s.includes('e') ? s.replace('e', 'E') : s + '.';
};
const str = (s: string) => `'${s.replace(/\\/g, '\\\\').replace(/'/g, "''").replace(/[^\x20-\x7e]/g, '_')}'`;

/** STEP AP214 with one FACETED_BREP per body (triangles grouped on shared planes). */
export function writeStep(bodies: ExportBody[], title: string): string {
  const lines: string[] = [];
  let id = 0;
  const add = (s: string) => {
    lines.push(`#${++id}=${s};`);
    return id;
  };
  const now = new Date().toISOString().slice(0, 19);
  add("APPLICATION_CONTEXT('automotive design')");
  add("APPLICATION_PROTOCOL_DEFINITION('international standard','automotive_design',2000,#1)");
  const pc = add("PRODUCT_CONTEXT('',#1,'mechanical')");
  const pdc = add("PRODUCT_DEFINITION_CONTEXT('part definition',#1,'design')");
  const prod = add(`PRODUCT(${str(title)},${str(title)},'',(#${pc}))`);
  add(`PRODUCT_RELATED_PRODUCT_CATEGORY('part','',(#${prod}))`);
  const pdf = add(`PRODUCT_DEFINITION_FORMATION('','',#${prod})`);
  const pd = add(`PRODUCT_DEFINITION('design','',#${pdf},#${pdc})`);
  const pds = add(`PRODUCT_DEFINITION_SHAPE('','',#${pd})`);
  const lu = add('(LENGTH_UNIT()NAMED_UNIT(*)SI_UNIT(.MILLI.,.METRE.))');
  const au = add('(NAMED_UNIT(*)PLANE_ANGLE_UNIT()SI_UNIT($,.RADIAN.))');
  const su = add('(NAMED_UNIT(*)SI_UNIT($,.STERADIAN.)SOLID_ANGLE_UNIT())');
  const unc = add(`UNCERTAINTY_MEASURE_WITH_UNIT(LENGTH_MEASURE(1.E-05),#${lu},'distance_accuracy_value','')`);
  const ctx = add(`(GEOMETRIC_REPRESENTATION_CONTEXT(3)GLOBAL_UNCERTAINTY_ASSIGNED_CONTEXT((#${unc}))GLOBAL_UNIT_ASSIGNED_CONTEXT((#${lu},#${au},#${su}))REPRESENTATION_CONTEXT('',''))`);
  const o = add("CARTESIAN_POINT('',(0.,0.,0.))");
  const z = add("DIRECTION('',(0.,0.,1.))");
  const x = add("DIRECTION('',(1.,0.,0.))");
  const origin = add(`AXIS2_PLACEMENT_3D('',#${o},#${z},#${x})`);

  const items: number[] = [origin];
  for (const b of bodies) {
    const p = b.positions;
    if (p.length < 9) continue;
    // shared points
    let minX = Infinity, maxX = -Infinity;
    for (let i = 0; i < p.length; i += 3) {
      minX = Math.min(minX, p[i], p[i + 1], p[i + 2]);
      maxX = Math.max(maxX, p[i], p[i + 1], p[i + 2]);
    }
    const eps = Math.max(1e-6, (maxX - minX) * 1e-7);
    const pts = new Map<string, number>();
    const point = (i: number) => {
      const k = `${Math.round(p[i] / eps)},${Math.round(p[i + 1] / eps)},${Math.round(p[i + 2] / eps)}`;
      let v = pts.get(k);
      if (!v) {
        v = add(`CARTESIAN_POINT('',(${num(p[i])},${num(p[i + 1])},${num(p[i + 2])}))`);
        pts.set(k, v);
      }
      return v;
    };
    const planes = new Map<string, number>();
    const faces: number[] = [];
    for (let i = 0; i < p.length; i += 9) {
      const a = point(i), bb = point(i + 3), c = point(i + 6);
      if (a === bb || bb === c || a === c) continue;
      const ux = p[i + 3] - p[i], uy = p[i + 4] - p[i + 1], uz = p[i + 5] - p[i + 2];
      const vx = p[i + 6] - p[i], vy = p[i + 7] - p[i + 1], vz = p[i + 8] - p[i + 2];
      let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
      const l = Math.hypot(nx, ny, nz);
      if (l < 1e-14) continue;
      nx /= l;
      ny /= l;
      nz /= l;
      const d = nx * p[i] + ny * p[i + 1] + nz * p[i + 2];
      const key = `${Math.round(nx * 1e5)},${Math.round(ny * 1e5)},${Math.round(nz * 1e5)},${Math.round(d / (eps * 10))}`;
      let pl = planes.get(key);
      if (!pl) {
        // reference direction perpendicular to the normal
        let rx = 1, ry = 0, rz = 0;
        if (Math.abs(nx) > 0.9) (rx = 0), (ry = 1);
        const dot = rx * nx + ry * ny + rz * nz;
        rx -= dot * nx;
        ry -= dot * ny;
        rz -= dot * nz;
        const rl = Math.hypot(rx, ry, rz);
        const cp = add(`CARTESIAN_POINT('',(${num(p[i])},${num(p[i + 1])},${num(p[i + 2])}))`);
        const dn = add(`DIRECTION('',(${num(nx)},${num(ny)},${num(nz)}))`);
        const dr = add(`DIRECTION('',(${num(rx / rl)},${num(ry / rl)},${num(rz / rl)}))`);
        const ax = add(`AXIS2_PLACEMENT_3D('',#${cp},#${dn},#${dr})`);
        pl = add(`PLANE('',#${ax})`);
        planes.set(key, pl);
      }
      const loop = add(`POLY_LOOP('',(#${a},#${bb},#${c}))`);
      const bound = add(`FACE_OUTER_BOUND('',#${loop},.T.)`);
      faces.push(add(`FACE_SURFACE('',(#${bound}),#${pl},.T.)`));
    }
    if (!faces.length) continue;
    const shell = add(`CLOSED_SHELL('',(${faces.map((f) => '#' + f).join(',')}))`);
    items.push(add(`FACETED_BREP(${str(b.name || 'Corpo')},#${shell})`));
  }
  const rep = add(`FACETED_BREP_SHAPE_REPRESENTATION(${str(title)},(${items.map((i) => '#' + i).join(',')}),#${ctx})`);
  add(`SHAPE_DEFINITION_REPRESENTATION(#${pds},#${rep})`);
  return [
    'ISO-10303-21;',
    'HEADER;',
    "FILE_DESCRIPTION(('3D Visor PRO export'),'2;1');",
    `FILE_NAME(${str(title + '.step')},'${now}',(''),(''),'3D Visor PRO','3D Visor PRO','');`,
    "FILE_SCHEMA(('AUTOMOTIVE_DESIGN { 1 0 10303 214 1 1 1 1 }'));",
    'ENDSEC;',
    'DATA;',
    ...lines,
    'ENDSEC;',
    'END-ISO-10303-21;',
    '',
  ].join('\n');
}
