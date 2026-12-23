// "Orienta": align one, two or three flat faces of the solid to the planes XY, XZ, YZ of the file frame.
// Pure maths (no DOM): given a face (unit outward normal + a point on it, both in the CURRENT file frame) it gives
// the rigid movement to apply on top of the current placement.
import * as THREE from 'three';

export type Plane = 'XY' | 'XZ' | 'YZ';
export const PLANES: Plane[] = ['XY', 'XZ', 'YZ'];
/** which axis (0 X, 1 Y, 2 Z) is perpendicular to each plane */
export const PLANE_AXIS: Record<Plane, 0 | 1 | 2> = { XY: 2, XZ: 1, YZ: 0 };

export interface OrientFace {
  normal: THREE.Vector3; // outward, file frame (does not need to be unit length)
  point: THREE.Vector3; // a point of the face, file frame
}

export type OrientResult = { ok: true; matrix: THREE.Matrix4 } | { ok: false; message: string };

export const ORIENT_MSG = {
  notPlanar: 'Scegli una faccia piana',
  again: 'Premi Ricomincia per cambiare',
  parallel: 'Questa faccia è parallela alla prima: scegline un’altra',
  fixed: (plane: Plane) => `L’orientamento è già fissato da due facce: questa faccia non è parallela a ${plane}`,
};

const SIN_1DEG = Math.sin(THREE.MathUtils.degToRad(1));
const COS_1DEG = Math.cos(THREE.MathUtils.degToRad(1));

const unit = (k: number) => new THREE.Vector3().setComponent(k, 1);

/** rotation `q` about `pivot`, then a shift along axis k that brings the pivot onto the plane (coordinate k = 0) */
function seat(q: THREE.Quaternion, pivot: THREE.Vector3, k: number): THREE.Matrix4 {
  const rot = new THREE.Matrix4()
    .makeTranslation(pivot)
    .multiply(new THREE.Matrix4().makeRotationFromQuaternion(q))
    .multiply(new THREE.Matrix4().makeTranslation(pivot.clone().negate()));
  // a rotation about the pivot leaves the pivot where it is
  return new THREE.Matrix4().makeTranslation(unit(k).multiplyScalar(-pivot.getComponent(k))).multiply(rot);
}

/**
 * `used`: planes already given a face (in order); `plane`: the plane for this face; `flip`: false = the solid lies on
 * the positive side (the face's outward normal points to −axis), true = the other way round.
 */
export function orientFace(used: Plane[], plane: Plane, flip: boolean, face: OrientFace): OrientResult {
  if (used.length >= 3 || used.includes(plane)) return { ok: false, message: ORIENT_MSG.again };
  const n = face.normal.clone();
  if (!(n.lengthSq() > 1e-18)) return { ok: false, message: ORIENT_MSG.notPlanar };
  n.normalize();
  const k = PLANE_AXIS[plane];
  const target = unit(k).multiplyScalar(flip ? 1 : -1);
  const q = new THREE.Quaternion();
  if (used.length === 0) {
    // smallest rotation taking the normal onto the target direction (any perpendicular axis when opposite)
    q.setFromUnitVectors(n, target);
  } else if (used.length === 1) {
    // only a turn about the first plane's axis, so the first face stays where it is
    const a = unit(PLANE_AXIS[used[0]]);
    const flat = n.clone().addScaledVector(a, -n.dot(a));
    if (flat.length() < SIN_1DEG) return { ok: false, message: ORIENT_MSG.parallel };
    flat.normalize();
    q.setFromAxisAngle(a, Math.atan2(a.dot(flat.clone().cross(target)), flat.dot(target)));
  } else if (Math.abs(n.getComponent(k)) < COS_1DEG) {
    return { ok: false, message: ORIENT_MSG.fixed(plane) };
  }
  return { ok: true, matrix: seat(q, face.point, k) };
}
