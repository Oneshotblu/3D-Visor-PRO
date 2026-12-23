import * as THREE from 'three';
import { lookOf, type AssignedMaterial } from '../materials';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { TransformControls } from 'three/examples/jsm/controls/TransformControls.js';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import { Line2 } from 'three/examples/jsm/lines/Line2.js';
import { LineGeometry } from 'three/examples/jsm/lines/LineGeometry.js';
import { LineMaterial } from 'three/examples/jsm/lines/LineMaterial.js';
import { topology, isFeatureEdge, isCorner, onFeature, regionOf, edgeChain, toWorld, sameEntity, measurePair, describeOne, arcPoint, holeAxes, type AxisFeature, type CentreFeature, type ResultLine, type Entity, type WorldEntity, type MeasureOutcome, type EntityKind } from './measure';
export type { EntityKind };
import { orientFace, ORIENT_MSG, PLANES, type Plane } from './orient';
export type { Plane };
import { computeBoundsTree, disposeBoundsTree, acceleratedRaycast } from 'three-mesh-bvh';

// fast picking on heavy models: a search tree per body (built in "indirect" mode, so the triangles keep
// their order — measures, face regions and drawings rely on it)
THREE.BufferGeometry.prototype.computeBoundsTree = computeBoundsTree;
THREE.BufferGeometry.prototype.disposeBoundsTree = disposeBoundsTree;
THREE.Mesh.prototype.raycast = acceleratedRaycast;

export type DisplayMode = 'shaded' | 'edges' | 'wire' | 'xray';
export type LightLevel = 0 | 1 | 2 | 3;
export type ViewName = 'iso' | 'front' | 'back' | 'left' | 'right' | 'top' | 'bottom';
export type Axis = 'x' | 'y' | 'z';

export interface ModelStats {
  triangles: number;
  meshes: number;
  parts: number;
  size: THREE.Vector3; // mm, along model axes
  area: number | null; // mm² (null when too big to measure)
  volume: number | null; // mm³ (only meaningful for closed shapes)
}

export type MeasurePick = 'auto' | 'vertex' | 'edge' | 'face' | 'point';
/** a flat face picked in the 3D (file frame, mm), or a message when the click was not on one */
export type FacePickCb = (f: { point: [number, number, number]; normal: [number, number, number] } | string) => void;

export interface MeasureItem {
  id: number;
  title: string;
  main: string | null;
  lines: ResultLine[];
  highlight: boolean; // picked elements shown in colour
  changed: boolean; // value differs from when it was taken (parts moved)
  area: boolean;
}

interface DoneMeasure {
  id: number;
  picks: Entity[];
  hl?: boolean;
  origMain?: string | null;
}

export interface MeasureInfo {
  items: MeasureItem[];
  pending: { label: string; main: string | null; lines: ResultLine[] } | null;
}

export type MoveMode = 'translate' | 'rotate';

/** state of the "Orienta" tool, sent to the interface after every change */
export interface OrientInfo {
  used: Plane[]; // planes that already have a face, in order
  next: Plane | null; // the plane to suggest for the next face
  message: string | null; // why the last click did nothing
  ok: boolean;
  oriented: boolean; // the model no longer stands as it was loaded
  rev: number; // grows every time the model is moved as a whole (sizes and the like must be read again)
}

/** continuous dimensions: values from the zero (progressive) and from the previous point */
export interface OrdinateInfo {
  axis: Axis;
  kind: 'prog' | 'chain';
  hasZero: boolean;
  items: { n: number; value: number; step: number }[];
}

export interface WeightInfo {
  grams: number; // weight of the bodies that have a material
  volume: number; // mm³ of all bodies
  withMaterial: number; // bodies with a material
  without: number; // bodies without a material
  open: number; // bodies that are not closed (volume only approximate)
  materials: string[]; // names used
}

/** a picked element, by position in the model tree (saved in project files) */
export interface ProjectEntity {
  kind: string;
  mesh: number[];
  vertex?: number;
  local?: number[];
  chain?: { verts: number[]; closed: boolean };
  tri?: number;
  axis?: number;
  centre?: [number, number];
}

export interface ProjectViewState {
  nodes: { path: number[]; visible: boolean; material?: AssignedMaterial; color?: string; pos?: number[]; quat?: [number, number, number, number] }[];
  measures: { picks: ProjectEntity[]; hl: boolean; origMain: string | null; offset?: { x: number; y: number } }[];
  orient?: { pos: number[]; quat: [number, number, number, number]; used: Plane[] };
}

interface Snapshot {
  doneHl?: boolean;
  mats: Map<THREE.Object3D, AssignedMaterial | undefined>;
  colors: Map<THREE.Object3D, string | undefined>;
  done: DoneMeasure[];
  vis: Map<THREE.Object3D, boolean>;
  xf: Map<THREE.Object3D, { p: THREE.Vector3; q: THREE.Quaternion }>;
  orient: { p: THREE.Vector3; q: THREE.Quaternion; used: Plane[] };
}

const VIEW_DIRS: Record<ViewName, [number, number, number]> = {
  iso: [1, 0.8, 1.2],
  front: [0, 0, 1],
  back: [0, 0, -1],
  left: [-1, 0, 0],
  right: [1, 0, 0],
  top: [0, 1, 0.0001],
  bottom: [0, -1, 0.0001],
};

export class Viewer {
  readonly renderer: THREE.WebGLRenderer;
  readonly scene = new THREE.Scene();
  private overlay = new THREE.Scene(); // drawn after the model, without the section cut
  private persp: THREE.PerspectiveCamera;
  private ortho: THREE.OrthographicCamera;
  camera: THREE.PerspectiveCamera | THREE.OrthographicCamera;
  controls: OrbitControls;
  private container = new THREE.Group(); // handles up-axis
  // the "Orienta" placement of the whole model, between the container and the model (identity as loaded)
  private orient = new THREE.Group();
  private orienting = false;
  private orientOpts: { plane: Plane; flip: boolean } = { plane: 'XY', flip: false };
  private orientUsed: Plane[] = [];
  private orientRev = 0;
  private model: THREE.Object3D | null = null;
  private grid: THREE.Group = new THREE.Group();
  private keyLight = new THREE.DirectionalLight(0xffffff, 2.2);
  private hemi = new THREE.HemisphereLight(0xffffff, 0x8e8e8e, 2.05);
  private ambient = new THREE.AmbientLight(0xffffff, 0.56);
  private fill = new THREE.DirectionalLight(0xffffff, 0.95);
  private shadowCatcher = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.ShadowMaterial({ opacity: 0.5, depthWrite: false }));
  private lighting: LightLevel = 1;
  private shadowsBuilt = false;
  private renderScale = 1;
  private selMat = new THREE.LineBasicMaterial({ color: 0x2f9bff, transparent: true, opacity: 0.95, depthTest: true });
  private _dirty = true;
  // on-demand draw loop: it runs only while something changes and stops ~10 idle frames later
  private raf = 0;
  private idle = 0;
  private interacting = false;
  private disposed = false;
  private get dirty() {
    return this._dirty;
  }
  private set dirty(v: boolean) {
    this._dirty = v;
    if (v) this.wake();
  }
  private wake() {
    this.idle = 0;
    if (!this.raf && !this.disposed) this.raf = requestAnimationFrame(this.loop);
  }
  private loop = () => {
    this.raf = 0;
    this.tick();
    if (this.anim || this._dirty || this.interacting || this.idle++ < 10) {
      if (!this.raf && !this.disposed) this.raf = requestAnimationFrame(this.loop);
    }
  };
  private host: HTMLElement;
  private ro: ResizeObserver;
  private radius = 100;
  private center = new THREE.Vector3();
  private mode: DisplayMode = 'shaded';
  private edgesCache = new WeakMap<THREE.Mesh, THREE.LineSegments>();
  private selected: THREE.Object3D | null = null;
  private clipPlane = new THREE.Plane(new THREE.Vector3(1, 0, 0), 0);
  private clipState: { enabled: boolean; axis: Axis; pos: number; flip: boolean } = { enabled: false, axis: 'x', pos: 0.5, flip: false };
  private explodeFactor = 0;
  private explodeParts: { obj: THREE.Object3D; base: THREE.Vector3; dir: THREE.Vector3 }[] = [];
  private anim: { from: THREE.Vector3; to: THREE.Vector3; tFrom: THREE.Vector3; tTo: THREE.Vector3; upFrom: THREE.Vector3; upTo: THREE.Vector3; start: number; dur: number } | null = null;
  private measuring = false;
  private measureMode: MeasurePick = 'auto';
  private picks: Entity[] = [];
  private hoverEnt: Entity | null = null;
  private hoverGroup = new THREE.Group();
  private hoverQueued = false;
  private lastPointer: PointerEvent | null = null;
  private measureGroup = new THREE.Group();
  private done: DoneMeasure[] = [];
  private activeMeasure: number | null = null;
  onActiveMeasure: (id: number | null) => void = () => {};
  private measureSeq = 0;
  private undoStack: Snapshot[] = [];
  // solid section: stencil helpers per mesh and one cap on the cutting plane
  private capSolid = false;
  private capHatch = true;
  private stencils = new WeakMap<THREE.Mesh, THREE.Group>();
  private capMesh: THREE.Mesh | null = null;
  private orthoKey = '';
  private redoStack: Snapshot[] = [];
  onHistory: (canUndo: boolean, canRedo: boolean) => void = () => {};
  private labels: { el: HTMLDivElement; at: THREE.Vector3; key: string; line: SVGLineElement | null }[] = [];
  private labelOffsets = new Map<string, { x: number; y: number }>();
  private leaderSvg!: SVGSVGElement;
  private showAxes = false;
  private axesGroup = new THREE.Group();
  private axisItems: { kind: 'axis' | 'centre'; mesh: THREE.Mesh; axis?: AxisFeature; centre?: CentreFeature; world: THREE.Vector3[] }[] = [];
  private tc: TransformControls;
  private moving = false;
  private tcJustDragged = false;
  private moveStep = { t: 0, r: 0 };
  // the handles sit on a helper at the part's centre; the part follows the helper
  private proxy = new THREE.Object3D();
  private moveTarget: THREE.Object3D | null = null;
  private proxyStartInv = new THREE.Matrix4();
  private partStartWorld = new THREE.Matrix4();
  private gizmoScene = new THREE.Scene();
  private gizmoCam = new THREE.OrthographicCamera(-1.6, 1.6, 1.6, -1.6, 0.1, 10);
  private gizmoLabels: { el: HTMLDivElement; pos: THREE.Vector3 }[] = [];
  private labelLayer: HTMLDivElement;
  private downAt: { x: number; y: number } | null = null;
  private upAxis: 'y' | 'z' = 'z';

  onSelect: (o: THREE.Object3D | null) => void = () => {};
  onMeasure: (m: MeasureInfo | null) => void = () => {};
  onMoved: () => void = () => {};
  onMoveTarget: (o: THREE.Object3D | null) => void = () => {};
  onOrient: (i: OrientInfo) => void = () => {};

  constructor(host: HTMLElement) {
    this.host = host;
    this.renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, preserveDrawingBuffer: true, stencil: true });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.localClippingEnabled = false;
    this.renderer.autoClear = false;
    host.appendChild(this.renderer.domElement);
    this.renderer.domElement.className = 'viewer-canvas';

    this.persp = new THREE.PerspectiveCamera(35, 1, 0.1, 1e7);
    this.ortho = new THREE.OrthographicCamera(-1, 1, 1, -1, -1e7, 1e7);
    this.camera = this.persp;
    this.persp.position.set(200, 160, 240);

    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.12;
    this.controls.screenSpacePanning = true;
    this.controls.zoomToCursor = true;
    this.controls.addEventListener('change', () => (this.dirty = true));
    // a held, still pointer fires no event until it moves: keep the loop alive between start and end
    this.controls.addEventListener('start', () => {
      this.interacting = true;
      this.wake();
    });
    this.controls.addEventListener('end', () => (this.interacting = false));
    this.controls.mouseButtons = { LEFT: THREE.MOUSE.ROTATE, MIDDLE: THREE.MOUSE.ROTATE, RIGHT: THREE.MOUSE.PAN };

    // neutral (white) lights balanced so a face turned towards you shows the part's real colour,
    // without washing bright colours out or tinting them
    this.scene.add(this.hemi);
    this.scene.add(this.ambient);
    this.scene.add(this.keyLight);
    this.scene.add(this.keyLight.target);
    this.fill.position.set(-1, 0.3, -0.8);
    this.scene.add(this.fill);
    this.shadowCatcher.visible = false;
    this.shadowCatcher.receiveShadow = true;
    this.shadowCatcher.renderOrder = -1;
    this.scene.add(this.shadowCatcher);
    this.scene.add(this.container);
    this.container.add(this.orient);
    // floor grid, measures, hole axes and the move handles are drawn in a second pass,
    // so the section plane never cuts them
    this.overlay.add(this.grid);
    this.overlay.add(this.measureGroup);
    this.overlay.add(this.hoverGroup);
    this.overlay.add(this.axesGroup);

    this.tc = new TransformControls(this.camera, this.renderer.domElement);
    this.tc.setSize(0.9);
    this.tc.addEventListener('dragging-changed', (ev) => {
      const dragging = !!(ev as unknown as { value: boolean }).value;
      this.controls.enabled = !dragging;
      if (dragging) this.record();
      if (!dragging) {
        this.tcJustDragged = true;
        setTimeout(() => (this.tcJustDragged = false), 0);
      }
    });
    this.tc.addEventListener('change', () => (this.dirty = true));
    this.tc.addEventListener('objectChange', () => {
      this.followProxy();
      this.dirty = true;
      this.afterTransform();
      this.onMoved();
    });
    this.overlay.add(this.tc.getHelper());
    this.scene.add(this.proxy);

    this.labelLayer = document.createElement('div');
    this.labelLayer.className = 'viewer-labels';
    host.appendChild(this.labelLayer);
    this.leaderSvg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    this.leaderSvg.setAttribute('class', 'leaders');
    this.labelLayer.appendChild(this.leaderSvg);
    this.buildGizmo();

    const el = this.renderer.domElement;
    el.addEventListener('pointerdown', (e) => (this.downAt = { x: e.clientX, y: e.clientY }));
    el.addEventListener('pointerup', (e) => {
      if (!this.downAt || e.button !== 0) return;
      const moved = Math.hypot(e.clientX - this.downAt.x, e.clientY - this.downAt.y);
      this.downAt = null;
      if (moved < 4) this.handleClick(e);
    });
    el.addEventListener('pointermove', (e) => {
      if (!this.measuring && !this.faceMode) return;
      this.lastPointer = e;
      if (this.hoverQueued) return;
      this.hoverQueued = true;
      requestAnimationFrame(() => {
        this.hoverQueued = false;
        const ev = this.lastPointer;
        if (!ev || (!this.measuring && !this.faceMode)) return;
        if (ev.buttons !== 0) return this.setHover(null);
        this.setHover(this.pickEntity(ev, this.faceMode ? 'face' : undefined));
      });
    });
    el.addEventListener('pointerleave', () => this.setHover(null));
    el.addEventListener('dblclick', (e) => {
      const hit = this.pick(e);
      if (hit) this.animateTo(this.camera.position.clone().sub(this.controls.target).add(hit.point), hit.point);
    });

    this.ro = new ResizeObserver(() => this.resize());
    this.ro.observe(host);
    this.resize();
    this.wake();
  }

  dispose() {
    this.disposed = true;
    cancelAnimationFrame(this.raf);
    this.raf = 0;
    this.ro.disconnect();
    this.controls.dispose();
    this.clear();
    this.envTex?.dispose();
    disposeTree(this.shadowCatcher);
    if (this.capMesh) disposeTree(this.capMesh);
    disposeTree(this.overlay);
    this.renderer.dispose();
    this.renderer.domElement.remove();
    this.labelLayer.remove();
  }

  private buildGizmo() {
    const axes: [Axis, number, string][] = [
      ['x', 0xe5534b, 'X'],
      ['y', 0x57ab5a, 'Y'],
      ['z', 0x539bf5, 'Z'],
    ];
    for (const [a, col, label] of axes) {
      const dir = new THREE.Vector3(a === 'x' ? 1 : 0, a === 'y' ? 1 : 0, a === 'z' ? 1 : 0);
      const arrow = new THREE.ArrowHelper(dir, new THREE.Vector3(), 1, col, 0.28, 0.16);
      (arrow.line.material as THREE.LineBasicMaterial).linewidth = 2;
      this.gizmoScene.add(arrow);
      const el = document.createElement('div');
      el.className = 'gizmo-label';
      el.textContent = label;
      el.style.color = '#' + new THREE.Color(col).getHexString();
      this.labelLayer.appendChild(el);
      this.gizmoLabels.push({ el, pos: dir.clone().multiplyScalar(1.3) });
    }
  }

  /** model axes shown on the gizmo: for Z-up models the world Y axis is the model Z axis */
  private refreshGizmoAxes() {
    const up = this.upAxis;
    const dirs: THREE.Vector3[] = up === 'z' ? [new THREE.Vector3(1, 0, 0), new THREE.Vector3(0, 0, -1), new THREE.Vector3(0, 1, 0)] : [new THREE.Vector3(1, 0, 0), new THREE.Vector3(0, 1, 0), new THREE.Vector3(0, 0, 1)];
    const arrows = this.gizmoScene.children as THREE.ArrowHelper[];
    arrows.forEach((ar, i) => ar.setDirection(dirs[i]));
    this.gizmoLabels.forEach((l, i) => l.pos.copy(dirs[i]).multiplyScalar(1.32));
  }

  /** lighting from the lightest to the heaviest for the graphics card:
   *  0 flat light only · 1 standard lights · 2 studio reflections · 3 studio reflections and shadows */
  setLighting(level: LightLevel) {
    this.lighting = level;
    const env = level >= 2;
    this.hemi.intensity = level === 0 ? 2.9 : env ? 1.35 : 2.05;
    this.ambient.intensity = level === 0 ? 0.9 : env ? 0.32 : 0.56;
    this.keyLight.visible = level >= 1;
    this.fill.visible = level >= 1;
    this.keyLight.intensity = env ? 1.9 : 2.2;
    this.scene.environment = env ? this.studioEnv() : null;
    this.scene.environmentIntensity = 0.75;
    const shadows = level >= 3;
    this.renderer.shadowMap.enabled = shadows;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.keyLight.castShadow = shadows;
    this.shadowCatcher.visible = shadows && !!this.model;
    this.model?.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh && !o.userData.isEdges) {
        m.castShadow = shadows;
        m.receiveShadow = shadows; // parts shade each other too
      }
    });
    if (shadows) this.placeShadow();
    // switching shadows on or off needs new shaders; otherwise (a new model, another level) it does not
    if (shadows !== this.shadowsBuilt) {
      this.shadowsBuilt = shadows;
      (this.shadowCatcher.material as THREE.Material).needsUpdate = true;
      this.model?.traverse((o) => {
        const m = o as THREE.Mesh;
        if (!m.isMesh) return;
        for (const mt of Array.isArray(m.material) ? m.material : [m.material]) mt.needsUpdate = true;
      });
    }
    this.dirty = true;
  }

  /** the shadow light and the floor that catches the shadow follow the model */
  private placeShadow() {
    const box = this.worldBox();
    if (box.isEmpty()) return;
    const size = box.getSize(new THREE.Vector3());
    const c = box.getCenter(new THREE.Vector3());
    const r = size.length() / 2;
    this.shadowCatcher.scale.set(r * 6, r * 6, 1);
    this.shadowCatcher.rotation.set(-Math.PI / 2, 0, 0);
    this.shadowCatcher.position.set(c.x, box.min.y - Math.max(size.y * 0.003, size.length() * 3e-4), c.z);
    const cam = this.keyLight.shadow.camera as THREE.OrthographicCamera;
    cam.left = -r * 1.6;
    cam.right = r * 1.6;
    cam.top = r * 1.6;
    cam.bottom = -r * 1.6;
    cam.left = -r * 3;
    cam.right = r * 3;
    cam.top = r * 3;
    cam.bottom = -r * 3;
    cam.near = r * 0.05;
    cam.far = r * 14;
    cam.updateProjectionMatrix();
    this.keyLight.shadow.mapSize.set(2048, 2048);
    this.keyLight.shadow.bias = -0.0004;
    this.keyLight.shadow.normalBias = r * 0.002;
  }

  /** drawing resolution: below 1 lighter (a little blurred), above 1 sharper and heavier */
  setRenderScale(s: number) {
    this.renderScale = Math.max(0.4, Math.min(2, s));
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2) * this.renderScale);
    this.resize();
  }

  /** which graphics card draws the view (as reported by the browser) */
  gpuInfo(): { renderer: string; vendor: string; software: boolean; maxTexture: number } {
    const gl = this.renderer.getContext();
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    const renderer = String(ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER));
    const vendor = String(ext ? gl.getParameter(ext.UNMASKED_VENDOR_WEBGL) : gl.getParameter(gl.VENDOR));
    const software = /swiftshader|llvmpipe|software|basic render/i.test(renderer);
    return { renderer, vendor, software, maxTexture: gl.getParameter(gl.MAX_TEXTURE_SIZE) as number };
  }

  resize() {
    const w = Math.max(1, this.host.clientWidth);
    const h = Math.max(1, this.host.clientHeight);
    this.renderer.setSize(w, h);
    this.persp.aspect = w / h;
    this.persp.updateProjectionMatrix();
    this.updateOrtho();
    this.dirty = true;
  }

  private updateOrtho() {
    const w = Math.max(1, this.host.clientWidth);
    const h = Math.max(1, this.host.clientHeight);
    const dist = this.persp.position.distanceTo(this.controls?.target ?? new THREE.Vector3());
    const halfH = Math.tan(THREE.MathUtils.degToRad(this.persp.fov / 2)) * dist;
    this.ortho.top = halfH;
    this.ortho.bottom = -halfH;
    this.ortho.left = (-halfH * w) / h;
    this.ortho.right = (halfH * w) / h;
    this.ortho.updateProjectionMatrix();
  }

  setOrthographic(on: boolean) {
    const target = this.controls.target.clone();
    if (on && this.camera !== this.ortho) {
      this.persp.position.copy(this.camera.position);
      this.ortho.position.copy(this.persp.position);
      this.ortho.up.copy(this.persp.up);
      this.ortho.zoom = 1;
      this.updateOrtho();
      this.camera = this.ortho;
    } else if (!on && this.camera !== this.persp) {
      const dir = this.ortho.position.clone().sub(target).normalize();
      const dist = this.persp.position.distanceTo(target) / this.ortho.zoom;
      this.persp.position.copy(target).addScaledVector(dir, dist);
      this.persp.up.copy(this.ortho.up);
      this.camera = this.persp;
    }
    this.controls.object = this.camera;
    this.tc.camera = this.camera;
    this.camera.lookAt(target);
    this.controls.update();
    this.dirty = true;
  }

  private tick() {
    if (this.anim) {
      const t = Math.min(1, (performance.now() - this.anim.start) / this.anim.dur);
      const k = t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
      this.camera.position.lerpVectors(this.anim.from, this.anim.to, k);
      this.controls.target.lerpVectors(this.anim.tFrom, this.anim.tTo, k);
      this.camera.up.lerpVectors(this.anim.upFrom, this.anim.upTo, k).normalize();
      this.camera.lookAt(this.controls.target);
      if (t >= 1) this.anim = null;
      this.dirty = true;
    }
    const changed = this.controls.update();
    if (changed) this.dirty = true;
    if (!this.dirty) return;
    this.dirty = false;
    if (this.camera === this.persp) {
      // keep near/far sensible for any model size
      const d = this.persp.position.distanceTo(this.controls.target);
      this.persp.near = Math.max(d / 1000, this.radius / 10000);
      this.persp.far = d + this.radius * 20;
      this.persp.updateProjectionMatrix();
    }
    // key light follows the camera; with shadows it stays high above, so the shadow falls on the floor in view
    if (this.lighting >= 3) {
      const side = this.camera.position.clone().sub(this.center).setY(0);
      if (side.lengthSq() < 1e-9) side.set(1, 0, 1);
      side.normalize().multiplyScalar(this.radius * 1.1);
      this.keyLight.position.copy(this.center).add(side).add(new THREE.Vector3(this.radius * 0.5, this.radius * 3, 0));
      this.keyLight.target.position.copy(this.center);
    } else {
      this.keyLight.position.copy(this.camera.position).add(new THREE.Vector3(this.radius * 0.6, this.radius * 1.2, 0));
      this.keyLight.target.position.copy(this.controls.target);
    }
    this.render();
  }

  private render() {
    const r = this.renderer;
    const w = this.host.clientWidth;
    const h = this.host.clientHeight;
    r.setViewport(0, 0, w, h);
    r.setScissorTest(false);
    r.clear();
    if (this.measureGroup.children.length || this.hoverGroup.children.length || this.axesGroup.children.length) this.updateOverlays();
    const gridWas = this.grid.visible;
    if (this.printMode) this.grid.visible = false;
    // the shadow floor would be cut in half by the section: no floor shadow while cutting
    const catcherWas = this.shadowCatcher.visible;
    if (this.clipState.enabled) this.shadowCatcher.visible = false;
    r.clippingPlanes = this.clipState.enabled ? [this.clipPlane] : [];
    r.render(this.scene, this.camera);
    r.clippingPlanes = [];
    this.shadowCatcher.visible = catcherWas;
    // second pass, never cut: floor grid, measures, axes, handles (the depth of the model is kept)
    const shadowAuto = r.shadowMap.autoUpdate;
    r.shadowMap.autoUpdate = false;
    r.render(this.overlay, this.camera);
    r.shadowMap.autoUpdate = shadowAuto;
    this.grid.visible = gridWas;
    this.placeRulerLabels();
    // axis gizmo in the bottom-left corner
    for (const l of this.gizmoLabels) l.el.style.display = this.model && !this.printMode ? '' : 'none';
    if (!this.model || this.printMode) return;
    const size = 96;
    r.clearDepth();
    r.setScissorTest(true);
    r.setScissor(8, 8, size, size);
    r.setViewport(8, 8, size, size);
    const dir = this.camera.position.clone().sub(this.controls.target).normalize();
    this.gizmoCam.position.copy(dir.multiplyScalar(4));
    this.gizmoCam.up.copy(this.camera.up);
    this.gizmoCam.lookAt(0, 0, 0);
    r.render(this.gizmoScene, this.gizmoCam);
    r.setScissorTest(false);
    for (const l of this.gizmoLabels) {
      const p = l.pos.clone().project(this.gizmoCam);
      l.el.style.left = `${8 + ((p.x + 1) / 2) * size}px`;
      l.el.style.top = `${h - 8 - ((p.y + 1) / 2) * size}px`;
    }
    this.placeLabels();
  }

  requestRender() {
    this.dirty = true;
  }

  clear() {
    if (this.model) {
      this.orient.remove(this.model);
      this.model.traverse((o) => {
        const m = o as THREE.Mesh;
        if (m.geometry) m.geometry.dispose();
        const mats = m.material ? (Array.isArray(m.material) ? m.material : [m.material]) : [];
        mats.forEach((mm) => mm.dispose());
      });
    }
    this.tc.detach();
    this.orient.position.set(0, 0, 0);
    this.orient.quaternion.identity();
    this.orientUsed = [];
    clearGroup(this.axesGroup);
    this.axisItems = [];
    this.shadowCatcher.visible = false;
    this.clearOrdinate();
    this.model = null;
    this.selected = null;
    this.explodeParts = [];
    this.explodeFactor = 0;
    this.picks = [];
    this.done = [];
    this.rebuildMeasures();
    this.undoStack = [];
    this.redoStack = [];
    this.onHistory(false, false);
    this.dirty = true;
  }

  setModel(root: THREE.Object3D, upAxis: 'y' | 'z') {
    this.clear();
    this.upAxis = upAxis;
    this.container.rotation.set(upAxis === 'z' ? -Math.PI / 2 : 0, 0, 0);
    this.orient.add(root);
    this.model = root;
    this.container.updateMatrixWorld(true);
    this.refreshGizmoAxes();
    this.applyMode();
    this.prepareExplode();
    this.fit(false);
    this.buildGrid();
    if (this.showAxes) this.refreshAxes();
    this.updateCaps();
    this.setLighting(this.lighting);
    this.dirty = true;
  }

  getModel() {
    return this.model;
  }

  worldBox(obj?: THREE.Object3D | null) {
    const box = new THREE.Box3();
    const target = obj ?? this.model;
    if (!target) return box;
    target.updateWorldMatrix(true, true);
    target.traverseVisible((o) => {
      const m = o as THREE.Mesh;
      if ((m.isMesh || (o as THREE.Points).isPoints) && m.geometry) {
        if (!m.geometry.boundingBox) m.geometry.computeBoundingBox();
        const b = m.geometry.boundingBox!.clone().applyMatrix4(m.matrixWorld);
        box.union(b);
      }
    });
    return box;
  }

  private buildGrid() {
    this.overlay.remove(this.grid);
    disposeTree(this.grid);
    const visible = this.grid.visible;
    this.grid = new THREE.Group();
    this.grid.visible = visible;
    const box = this.worldBox();
    if (box.isEmpty()) return;
    const size = box.getSize(new THREE.Vector3());
    const span = Math.max(size.x, size.z) * 2.2;
    const step = Math.pow(10, Math.floor(Math.log10(Math.max(span / 10, 1e-3))));
    const divisions = Math.min(200, Math.ceil(span / step));
    const g = new THREE.GridHelper(divisions * step, divisions, 0x5b6b7d, 0x3a4552);
    const mats = Array.isArray(g.material) ? g.material : [g.material];
    mats.forEach((m) => {
      m.transparent = true;
      m.opacity = 0.55;
      m.depthWrite = false;
    });
    const c = box.getCenter(new THREE.Vector3());
    // just under the model, never at the same height (flat parts would flicker against the grid)
    g.position.set(c.x, box.min.y - Math.max(size.y * 0.002, size.length() * 2e-4), c.z);
    this.grid.add(g);
    this.overlay.add(this.grid);
  }

  setGrid(on: boolean) {
    this.grid.visible = on;
    this.dirty = true;
  }

  // distanza per inquadrare una sfera: in verticale (telefono) è il campo visivo orizzontale, più stretto, a decidere
  private fitDist(radius: number) {
    const half = THREE.MathUtils.degToRad(this.persp.fov / 2);
    const halfH = Math.atan(Math.tan(half) * this.persp.aspect);
    return (radius / Math.sin(Math.min(half, halfH))) * 1.08;
  }

  fit(animate = true, obj?: THREE.Object3D | null) {
    const box = this.worldBox(obj);
    if (box.isEmpty()) return;
    const sphere = box.getBoundingSphere(new THREE.Sphere());
    if (!obj) {
      this.radius = Math.max(sphere.radius, 1e-3);
      this.center.copy(sphere.center);
    }
    const dist = this.fitDist(sphere.radius);
    const dir = this.camera.position.clone().sub(this.controls.target);
    if (dir.lengthSq() < 1e-9 || !animate) dir.set(...VIEW_DIRS.iso);
    dir.normalize();
    const to = sphere.center.clone().addScaledVector(dir, dist);
    this.controls.minDistance = this.radius / 200;
    this.controls.maxDistance = this.radius * 60;
    if (this.camera === this.ortho) {
      this.ortho.zoom = 1;
      this.persp.position.copy(to);
      this.controls.target.copy(sphere.center);
      this.updateOrtho();
    }
    if (animate) this.animateTo(to, sphere.center);
    else {
      this.camera.position.copy(to);
      this.controls.target.copy(sphere.center);
      this.camera.lookAt(sphere.center);
      this.controls.update();
    }
    this.dirty = true;
  }

  setView(v: ViewName) {
    const box = this.worldBox();
    if (box.isEmpty()) return;
    const sphere = box.getBoundingSphere(new THREE.Sphere());
    const dist = this.fitDist(sphere.radius);
    const dir = new THREE.Vector3(...VIEW_DIRS[v]).normalize();
    const up = v === 'top' ? new THREE.Vector3(0, 0, -1) : v === 'bottom' ? new THREE.Vector3(0, 0, 1) : new THREE.Vector3(0, 1, 0);
    if (this.camera === this.ortho) this.ortho.zoom = 1, this.ortho.updateProjectionMatrix();
    this.animateTo(sphere.center.clone().addScaledVector(dir, dist), sphere.center, up);
  }

  private animateTo(pos: THREE.Vector3, target: THREE.Vector3, up?: THREE.Vector3) {
    this.anim = {
      from: this.camera.position.clone(),
      to: pos.clone(),
      tFrom: this.controls.target.clone(),
      tTo: target.clone(),
      upFrom: this.camera.up.clone(),
      upTo: (up ?? new THREE.Vector3(0, 1, 0)).clone(),
      start: performance.now(),
      dur: 450,
    };
    this.dirty = true;
  }

  // ---------- display modes ----------
  setMode(mode: DisplayMode) {
    this.mode = mode;
    this.applyMode();
  }

  private edgesFor(mesh: THREE.Mesh) {
    let e = this.edgesCache.get(mesh);
    if (!e) {
      const pos = mesh.geometry.getAttribute('position');
      if (!pos || pos.count > 1_500_000) return null;
      const eg = new THREE.EdgesGeometry(mesh.geometry, 28);
      e = new THREE.LineSegments(eg, new THREE.LineBasicMaterial({ color: 0x1b2229, transparent: true, opacity: 0.75 }));
      e.userData.isEdges = true;
      e.raycast = () => {};
      this.edgesCache.set(mesh, e);
      mesh.add(e);
    }
    return e;
  }

  private applyMode() {
    if (!this.model) return;
    const meshes: THREE.Mesh[] = [];
    this.model.traverse((o) => {
      if ((o as THREE.Mesh).isMesh && !o.userData.isEdges) meshes.push(o as THREE.Mesh);
    });
    for (const m of meshes) {
      const mats = Array.isArray(m.material) ? m.material : [m.material];
      for (const mat of mats as THREE.MeshStandardMaterial[]) {
        if (mat.userData.baseOpacity === undefined) {
          mat.userData.baseOpacity = mat.opacity;
          mat.userData.baseTransparent = mat.transparent;
        }
        mat.wireframe = this.mode === 'wire';
        const x = this.mode === 'xray';
        const ghost = !!m.userData.ghost; // "other parts see-through"
        const transparent = x || ghost || !!mat.userData.baseTransparent;
        // only a change of transparency needs new shaders; opacity, wireframe and depth do not
        if (mat.transparent !== transparent) mat.needsUpdate = true;
        mat.transparent = transparent;
        mat.opacity = ghost ? 0.1 : x ? 0.28 : mat.userData.baseOpacity;
        mat.depthWrite = !x && !ghost;
      }
      const wantEdges = this.mode === 'edges' || this.mode === 'xray';
      const existing = this.edgesCache.get(m);
      if (wantEdges) {
        const e = this.edgesFor(m);
        if (e) {
          e.visible = true;
          (e.material as THREE.LineBasicMaterial).opacity = m.userData.ghost ? 0.12 : 0.75;
        }
      } else if (existing) existing.visible = false;
    }
    this.dirty = true;
  }

  // ---------- selection ----------
  private pick(e: MouseEvent) {
    if (!this.model) return null;
    const rect = this.renderer.domElement.getBoundingClientRect();
    const ndc = new THREE.Vector2(((e.clientX - rect.left) / rect.width) * 2 - 1, -((e.clientY - rect.top) / rect.height) * 2 + 1);
    this.ray.setFromCamera(ndc, this.camera);
    this.ray.params.Points = { threshold: this.radius / 200 };
    // only the bodies on show (hidden or see-through ones are skipped, not tested and thrown away)
    const hits = this.ray.intersectObjects(this.pickables(), false).filter((h) => {
      if (this.clipState.enabled && this.clipPlane.distanceToPoint(h.point) < 0) return false;
      return true;
    });
    return hits[0] ?? null;
  }

  private ray = new THREE.Raycaster();
  private bvhFor: THREE.Object3D | null = null;

  /** the bodies that can be picked; heavy ones get their search tree the first time */
  private pickables(): THREE.Object3D[] {
    const out: THREE.Object3D[] = [];
    const build = this.bvhFor !== this.model;
    this.model?.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh && !o.userData.isEdges) {
        const g = m.geometry;
        if (build && !g.boundsTree) {
          const n = (g.index ? g.index.count : (g.getAttribute('position')?.count ?? 0)) / 3;
          if (n > 4000) g.computeBoundsTree({ indirect: true });
        }
        if (!o.userData.ghost && isShown(o)) out.push(o);
      } else if ((o as THREE.Points).isPoints && isShown(o)) out.push(o);
    });
    this.bvhFor = this.model;
    return out;
  }

  private handleClick(e: MouseEvent) {
    if (this.facePicker) {
      this.handleFacePick(e);
      return;
    }
    if (this.orienting) {
      this.handleOrientClick(e);
      return;
    }
    if (this.measuring) {
      this.handleMeasureClick(e);
      return;
    }
    if (this.moving && (this.tcJustDragged || this.tc.dragging || this.tc.axis !== null)) return;
    const hit = this.pick(e);
    if (this.moving) {
      if (!hit) {
        this.attachMove(null);
        return;
      }
      const part = this.partOf(hit.object);
      this.attachMove(part);
      this.select(part);
      this.onSelect(part);
      return;
    }
    if (!hit) {
      this.select(null);
      this.onSelect(null);
      return;
    }
    let o: THREE.Object3D = hit.object;
    // choose the part the clicked body belongs to
    let p: THREE.Object3D | null = o;
    while (p && p !== this.model) {
      if (p.userData.kind === 'part' || p.userData.kind === 'missing') {
        o = p;
        break;
      }
      p = p.parent;
    }
    if (this.selected === o) o = hit.object;
    this.select(o);
    this.onSelect(o);
  }

  /** outline colour of the selection: blue for clicks, fluo green while browsing with the arrow keys */
  setSelectionColor(kind: 'normal' | 'browse') {
    this.selMat.color.setHex(kind === 'browse' ? 0x39ff14 : 0x2f9bff);
    this.dirty = true;
  }

  select(o: THREE.Object3D | null) {
    // the selection is shown with a blue outline on the edges, so the part keeps its true colour
    const set = (obj: THREE.Object3D | null, on: boolean) => {
      const meshes: THREE.Mesh[] = [];
      obj?.traverse((n) => {
        const m = n as THREE.Mesh;
        if (m.isMesh && !n.userData.isEdges) meshes.push(m);
      });
      for (const m of meshes) {
        const old = m.children.filter((c) => c.userData.selEdge);
        old.forEach((c) => m.remove(c));
        if (!on) continue;
        const base = this.edgesFor(m);
        if (!base) continue;
        if (this.mode !== 'edges' && this.mode !== 'xray') base.visible = false;
        const sel = new THREE.LineSegments(base.geometry, this.selMat);
        sel.userData.isEdges = true;
        sel.userData.selEdge = true;
        sel.raycast = () => {};
        sel.renderOrder = 5;
        m.add(sel);
      }
    };
    set(this.selected, false);
    this.selected = o;
    set(o, true);
    this.dirty = true;
  }

  // ---------- visibility ----------
  setVisible(o: THREE.Object3D, v: boolean) {
    if (o.visible !== v) this.record();
    o.visible = v;
    if (this.showAxes) this.refreshAxes();
    this.dirty = true;
  }

  isolate(o: THREE.Object3D | null) {
    if (!this.model) return;
    this.record();
    if (!o) {
      this.model.traverse((n) => {
        if (!n.userData.isEdges && n.userData.kind) n.visible = n.userData.hiddenByFile ? false : true;
      });
    } else {
      const keep = new Set<THREE.Object3D>();
      o.traverse((n) => keep.add(n));
      let p: THREE.Object3D | null = o;
      while (p) {
        keep.add(p);
        p = p.parent;
      }
      this.model.traverse((n) => {
        if (n.userData.isEdges || !n.userData.kind) return;
        n.visible = keep.has(n);
      });
    }
    if (this.showAxes) this.refreshAxes();
    this.dirty = true;
  }

  // ---------- section ----------
  setSection(enabled: boolean, axis: Axis, pos: number, flip: boolean) {
    this.clipState = { enabled, axis, pos, flip };
    const wb = this.worldBox();
    if (wb.isEmpty()) return;
    this.container.updateMatrixWorld(true);
    const inv = this.container.matrixWorld.clone().invert();
    const mb = wb.clone().applyMatrix4(inv);
    const i = axis === 'x' ? 0 : axis === 'y' ? 1 : 2;
    const lo = mb.min.getComponent(i);
    const hi = mb.max.getComponent(i);
    const v = lo + (hi - lo) * pos;
    const n = new THREE.Vector3().setComponent(i, flip ? 1 : -1);
    // keeps the points where n·p + c >= 0 (in model coordinates), then moved to world space
    this.clipPlane.set(n, flip ? -v : v).applyMatrix4(this.container.matrixWorld);
    this.updateCaps();
    this.dirty = true;
  }

  /** solid: the cut is closed with a filled face (optionally hatched); surfaces: open shells */
  setSectionStyle(solid: boolean, hatch: boolean) {
    this.capSolid = solid;
    this.capHatch = hatch;
    this.updateCaps();
  }

  private makeStencil(mesh: THREE.Mesh) {
    const g = new THREE.Group();
    g.userData.isEdges = true;
    const mk = (side: THREE.Side, op: THREE.StencilOp) => {
      const mat = new THREE.MeshBasicMaterial({ depthWrite: false, depthTest: false, colorWrite: false, stencilWrite: true, stencilFunc: THREE.AlwaysStencilFunc, side });
      mat.stencilFail = op;
      mat.stencilZFail = op;
      mat.stencilZPass = op;
      const m = new THREE.Mesh(mesh.geometry, mat);
      m.renderOrder = 1;
      m.userData.isEdges = true;
      m.raycast = () => {};
      m.frustumCulled = false;
      g.add(m);
    };
    mk(THREE.BackSide, THREE.IncrementWrapStencilOp);
    mk(THREE.FrontSide, THREE.DecrementWrapStencilOp);
    return g;
  }

  private updateCaps() {
    const on = this.clipState.enabled && this.capSolid && !!this.model;
    if (this.model) {
      const meshes: THREE.Mesh[] = [];
      this.model.traverse((o) => {
        const m = o as THREE.Mesh;
        if (m.isMesh && !o.userData.isEdges) meshes.push(m);
      });
      for (const m of meshes) {
        let g = this.stencils.get(m);
        if (on && !g) {
          g = this.makeStencil(m);
          this.stencils.set(m, g);
          m.add(g);
        }
        // see-through ("Altri trasparenti") parts get no solid cut face
        if (g) g.visible = on && !m.userData.ghost;
      }
    }
    if (!this.capMesh) {
      const dpr = this.renderer.getPixelRatio();
      const mat = new THREE.ShaderMaterial({
        uniforms: {
          fill: { value: new THREE.Vector3(0.86, 0.66, 0.33) },
          ink: { value: new THREE.Vector3(0.27, 0.18, 0.06) },
          hatch: { value: 1 },
          spacing: { value: 9 * dpr },
          width: { value: 1.7 * dpr },
        },
        vertexShader: 'void main() { gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
        fragmentShader: `uniform vec3 fill; uniform vec3 ink; uniform float hatch; uniform float spacing; uniform float width;
          void main() {
            vec3 c = fill;
            if (hatch > 0.5 && mod(gl_FragCoord.x + gl_FragCoord.y, spacing) < width) c = ink;
            gl_FragColor = vec4(c, 1.0);
          }`,
        side: THREE.DoubleSide,
        stencilWrite: true,
        stencilRef: 0,
        stencilFunc: THREE.NotEqualStencilFunc,
        stencilFail: THREE.ReplaceStencilOp,
        stencilZFail: THREE.ReplaceStencilOp,
        stencilZPass: THREE.ReplaceStencilOp,
      });
      this.capMesh = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), mat);
      this.capMesh.renderOrder = 2;
      this.capMesh.frustumCulled = false;
      this.capMesh.raycast = () => {};
      this.scene.add(this.capMesh);
    }
    this.capMesh.visible = on;
    if (on) {
      const c = this.worldBox().getCenter(new THREE.Vector3());
      const p0 = this.clipPlane.projectPoint(c, new THREE.Vector3()).addScaledVector(this.clipPlane.normal, this.radius * 1e-5);
      this.capMesh.position.copy(p0);
      this.capMesh.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), this.clipPlane.normal);
      this.capMesh.scale.setScalar(this.radius * 8);
      (this.capMesh.material as THREE.ShaderMaterial).uniforms.hatch.value = this.capHatch ? 1 : 0;
    }
    this.dirty = true;
  }

  // ---------- explode ----------
  private prepareExplode() {
    this.explodeParts = [];
    if (!this.model) return;
    const parts: THREE.Object3D[] = [];
    this.model.traverse((o) => {
      if (o.userData.kind === 'part' || o.userData.kind === 'missing') {
        // only the outermost parts
        let p = o.parent;
        while (p && p !== this.model) {
          if (p.userData.kind === 'part') return;
          p = p.parent;
        }
        parts.push(o);
      }
    });
    let list = parts;
    if (list.length < 2) {
      list = [];
      this.model.traverse((o) => {
        if ((o as THREE.Mesh).isMesh && !o.userData.isEdges) list.push(o);
      });
    }
    if (list.length < 2) return;
    const all = this.worldBox();
    const C = all.getCenter(new THREE.Vector3());
    for (const obj of list) {
      const b = this.worldBox(obj);
      if (b.isEmpty()) continue;
      const c = b.getCenter(new THREE.Vector3());
      const worldOff = c.clone().sub(C);
      const parent = obj.parent!;
      const a = parent.worldToLocal(c.clone());
      const bb = parent.worldToLocal(c.clone().add(worldOff));
      this.explodeParts.push({ obj, base: obj.position.clone(), dir: bb.sub(a) });
    }
  }

  canExplode() {
    return this.explodeParts.length > 1;
  }

  setExplode(f: number) {
    this.explodeFactor = f;
    for (const p of this.explodeParts) p.obj.position.copy(p.base).addScaledVector(p.dir, f * 2);
    this.afterTransform();
    this.dirty = true;
  }

  // ---------- measuring ----------
  setMeasuring(on: boolean) {
    this.measuring = on;
    this.picks = [];
    this.setHover(null);
    this.rebuildMeasures();
    this.renderer.domElement.style.cursor = on ? 'crosshair' : '';
  }

  setMeasureMode(m: MeasurePick) {
    this.measureMode = m;
    this.setHover(null);
  }

  /** remove every measure (and the one being picked) */
  clearMeasure() {
    if (this.done.length) this.record();
    this.picks = [];
    this.done = [];
    this.rebuildMeasures();
  }

  /** select a measure (its label turns red); null clears */
  setActiveMeasure(id: number | null) {
    this.activeMeasure = id;
    this.onActiveMeasure(id);
    this.rebuildMeasures();
  }

  getActiveMeasure() {
    return this.activeMeasure;
  }

  /** show or hide the coloured elements of one measure */
  setMeasureHighlight(id: number, on: boolean) {
    this.done = this.done.map((d) => (d.id === id ? { ...d, hl: on } : d));
    this.rebuildMeasures();
  }

  removeLastMeasure() {
    if (this.activeMeasure !== null && this.done.some((d) => d.id === this.activeMeasure)) {
      this.removeMeasure(this.activeMeasure);
      return;
    }
    const last = this.done[this.done.length - 1];
    if (last) this.removeMeasure(last.id);
    else if (this.picks.length) {
      this.picks = [];
      this.rebuildMeasures();
    }
  }

  removeMeasure(id: number) {
    this.record();
    this.done = this.done.filter((d) => d.id !== id);
    if (this.activeMeasure === id) {
      this.activeMeasure = null;
      this.onActiveMeasure(null);
    }
    this.rebuildMeasures();
  }

  /** keep the single element being picked (diameter, length, area…) as a measure */
  pinPending() {
    if (this.picks.length !== 1) return;
    this.record();
    this.done.push({ id: ++this.measureSeq, picks: [this.picks[0]] });
    this.picks = [];
    this.rebuildMeasures();
  }

  /** size of one screen pixel at a world point */
  private pixelSize(p: THREE.Vector3) {
    const h = Math.max(1, this.host.clientHeight);
    if (this.camera === this.ortho) return (this.ortho.top - this.ortho.bottom) / this.ortho.zoom / h;
    const d = this.camera.position.distanceTo(p);
    return (2 * d * Math.tan(THREE.MathUtils.degToRad(this.persp.fov / 2))) / h;
  }

  private toScreen(p: THREE.Vector3) {
    const v = p.clone().project(this.camera);
    return { x: ((v.x + 1) / 2) * this.host.clientWidth, y: ((1 - v.y) / 2) * this.host.clientHeight, behind: v.z > 1 };
  }

  /** axes and centres near the mouse (screen distance) */
  private pickAxis(e: MouseEvent, mode = this.measureMode): Entity | null {
    if (!this.showAxes || !this.axisItems.length) return null;
    if (mode === 'face' || mode === 'point') return null;
    const rect = this.renderer.domElement.getBoundingClientRect();
    const mx = e.clientX - rect.left, my = e.clientY - rect.top;
    let bestC: Entity | null = null, dc = 11;
    let bestA: Entity | null = null, da = 7;
    for (const it of this.axisItems) {
      if (it.kind === 'centre') {
        const s = this.toScreen(it.world[0]);
        const d = Math.hypot(s.x - mx, s.y - my);
        if (!s.behind && d < dc && mode !== 'edge') {
          dc = d;
          bestC = { kind: 'centre', mesh: it.mesh, centre: it.centre };
        }
      } else if (mode !== 'vertex') {
        const a = this.toScreen(it.world[0]), b = this.toScreen(it.world[1]);
        if (a.behind || b.behind) continue;
        const vx = b.x - a.x, vy = b.y - a.y;
        const l2 = vx * vx + vy * vy || 1;
        const t = THREE.MathUtils.clamp(((mx - a.x) * vx + (my - a.y) * vy) / l2, 0, 1);
        const d = Math.hypot(a.x + vx * t - mx, a.y + vy * t - my);
        if (d < da) {
          da = d;
          bestA = { kind: 'axis', mesh: it.mesh, axis: it.axis };
        }
      }
    }
    return bestC ?? bestA;
  }

  private pickEntity(e: MouseEvent, mode = this.measureMode): Entity | null {
    const ax = this.pickAxis(e, mode);
    if (ax) return ax;
    const hit = this.pick(e);
    if (!hit) return null;
    const mesh = hit.object as THREE.Mesh;
    if (!mesh.isMesh || hit.faceIndex === undefined || hit.faceIndex === null) return null;
    const asPoint = (): Entity => ({ kind: 'point', mesh, local: mesh.worldToLocal(hit.point.clone()) });
    if (mode === 'point') return asPoint();
    const topo = topology(mesh.geometry);
    if (!topo) return mode === 'auto' ? asPoint() : null;
    const t = hit.faceIndex;
    const px = this.pixelSize(hit.point);
    const m = mesh.matrixWorld;
    const P = (id: number) => new THREE.Vector3().fromArray(topo.pos, id * 3).applyMatrix4(m);
    const vs = [topo.tri[t * 3], topo.tri[t * 3 + 1], topo.tri[t * 3 + 2]];
    if (mode === 'auto' || mode === 'vertex') {
      let best = -1;
      let bd = Infinity;
      // Auto snaps only to real corners; Vertice prefers points on edges, else any vertex
      const cands = mode === 'auto' ? vs.filter((v) => isCorner(topo, v)) : vs.some((v) => onFeature(topo, v)) ? vs.filter((v) => onFeature(topo, v)) : vs;
      for (const v of cands) {
        const d = P(v).distanceTo(hit.point);
        if (d < bd) {
          bd = d;
          best = v;
        }
      }
      if (best >= 0 && (mode === 'vertex' || bd < 9 * px)) return { kind: 'vertex', mesh, vertex: best };
    }
    if (mode === 'auto' || mode === 'edge') {
      let best: [number, number] | null = null;
      let bd = Infinity;
      const seg = new THREE.Line3();
      const q = new THREE.Vector3();
      for (let k = 0; k < 3; k++) {
        const v0 = vs[k], v1 = vs[(k + 1) % 3];
        if (v0 === v1 || !isFeatureEdge(topo, v0, v1)) continue;
        seg.set(P(v0), P(v1));
        seg.closestPointToPoint(hit.point, true, q);
        const d = q.distanceTo(hit.point);
        if (d < bd) {
          bd = d;
          best = [v0, v1];
        }
      }
      if (best && (mode === 'edge' || bd < 7 * px)) return { kind: 'edge', mesh, chain: edgeChain(topo, best[0], best[1]) };
      if (mode === 'edge') return null;
    }
    return { kind: 'face', mesh, region: regionOf(topo, t) };
  }

  // ---------- continuous dimensions (from a zero point along X, Y or Z) ----------
  private ord: { on: boolean; axis: Axis; kind: 'prog' | 'chain'; origin: Entity | null; picks: Entity[] } = { on: false, axis: 'x', kind: 'prog', origin: null, picks: [] };
  onOrdinate: (info: OrdinateInfo | null) => void = () => {};

  /** continuous dimensions on/off, the axis and the kind (progressive from 0, or each from the previous) */
  setOrdinate(on: boolean, axis: Axis, kind: 'prog' | 'chain') {
    this.ord.on = on;
    this.ord.axis = axis;
    this.ord.kind = kind;
    this.rebuildMeasures();
  }

  /** start again: the next click sets a new zero */
  clearOrdinate() {
    this.ord.origin = null;
    this.ord.picks = [];
    this.onOrdinate(null);
  }

  removeLastOrdinate() {
    if (this.ord.picks.length) this.ord.picks.pop();
    else this.ord.origin = null;
    this.rebuildMeasures();
  }

  private entPoint(e: Entity) {
    const w = toWorld(e);
    return (w.arc ? w.arc.c : w.circle ? w.circle.c : w.center).clone();
  }

  private drawOrdinate() {
    const o = this.ord;
    if (!o.origin) {
      this.onOrdinate(o.on ? { axis: o.axis, kind: o.kind, hasZero: false, items: [] } : null);
      return;
    }
    const k = o.axis === 'x' ? 0 : o.axis === 'y' ? 1 : 2;
    const O = this.entPoint(o.origin);
    const q = this.container.getWorldQuaternion(new THREE.Quaternion());
    const dir = new THREE.Vector3(k === 0 ? 1 : 0, k === 1 ? 1 : 0, k === 2 ? 1 : 0).applyQuaternion(q).normalize();
    const mo = this.toModel(O).getComponent(k);
    const COL = 0x7ee787;
    const AX = o.axis.toUpperCase();
    const proj = (P: THREE.Vector3) => O.clone().addScaledVector(dir, P.clone().sub(O).dot(dir));
    this.marker(O, COL, 4, this.measureGroup);
    this.addLabel(`${AX} 0`, O, 'ord zero', 'ord-0');
    const items: OrdinateInfo['items'] = [];
    let prevP = O;
    let prevV = 0;
    let far = O;
    o.picks.forEach((e, i) => {
      const P = this.entPoint(e);
      const v = this.toModel(P).getComponent(k) - mo;
      const J = proj(P);
      if (J.distanceTo(O) > far.distanceTo(O)) far = J;
      this.marker(P, COL, 3, this.measureGroup);
      if (P.distanceTo(J) > 1e-6) {
        const dash = { size: this.pixelSize(P) * 5, gap: this.pixelSize(P) * 4 };
        this.measureGroup.add(this.fatLine([P, J], COL, 1.4, 997, 0.8, dash));
      }
      if (o.kind === 'chain') {
        const PJ = proj(prevP);
        if (PJ.distanceTo(J) > 1e-9) this.dimLine(PJ, J, COL, 2);
        this.addLabel(`${AX} ${fmtLen(Math.abs(v - prevV))}`, PJ.clone().add(J).multiplyScalar(0.5), 'ord', `ord-${i + 1}`);
      } else {
        this.marker(J, COL, 2.5, this.measureGroup);
        this.addLabel(`${AX} ${fmtLen(v)}`, J, 'ord', `ord-${i + 1}`);
      }
      items.push({ n: i + 1, value: v, step: v - prevV });
      prevP = P;
      prevV = v;
    });
    // the axis line from the zero to the farthest point
    if (o.kind === 'prog' && far.distanceTo(O) > 1e-9) this.measureGroup.add(this.fatLine([O, far], COL, 2, 998, 0.9));
    this.onOrdinate({ axis: o.axis, kind: o.kind, hasZero: true, items });
  }

  private handleMeasureClick(e: MouseEvent) {
    const ent = this.pickEntity(e);
    if (!ent) return;
    if (this.ord.on) {
      if (!this.ord.origin) this.ord.origin = ent;
      else this.ord.picks.push(ent);
      this.hoverEnt = null;
      clearGroup(this.hoverGroup);
      this.rebuildMeasures();
      return;
    }
    if (this.picks.length === 1 && sameEntity(this.picks[0], ent)) this.picks = [];
    else this.picks.push(ent);
    if (this.picks.length === 2) {
      this.record();
      this.done.push({ id: ++this.measureSeq, picks: this.picks });
      this.picks = [];
    }
    this.hoverEnt = null;
    clearGroup(this.hoverGroup);
    this.rebuildMeasures();
  }

  private setHover(ent: Entity | null) {
    if (sameEntity(ent, this.hoverEnt) || (!ent && !this.hoverEnt)) return;
    this.hoverEnt = ent;
    clearGroup(this.hoverGroup);
    if (ent && !this.picks.some((p) => sameEntity(p, ent))) this.drawEntity(toWorld(ent), 0x37d7ff, this.hoverGroup, true);
    this.dirty = true;
  }

  // ---------- drawing helpers ----------
  /** thick line in screen pixels, always on top */
  private fatLine(points: THREE.Vector3[], color: number, width: number, order: number, opacity = 1, dash?: { size: number; gap: number }) {
    const geo = new LineGeometry();
    geo.setPositions(points.flatMap((p) => [p.x, p.y, p.z]));
    const mat = new LineMaterial({ color, linewidth: width, depthTest: false, depthWrite: false, transparent: true, opacity, dashed: !!dash });
    if (dash) {
      mat.dashSize = dash.size;
      mat.gapSize = dash.gap;
    }
    mat.resolution.set(this.host.clientWidth, this.host.clientHeight);
    if (opacity < 1) {
      // see-through lines: paint each pixel once, so the joints between segments don't show as darker beads
      const bit = color === 0x0b0f14 ? 0x80 : 0x40;
      mat.stencilWrite = true;
      mat.stencilRef = bit;
      mat.stencilFuncMask = bit;
      mat.stencilWriteMask = bit;
      mat.stencilFunc = THREE.NotEqualStencilFunc;
      mat.stencilZPass = THREE.ReplaceStencilOp;
    }
    const l = new Line2(geo, mat);
    l.computeLineDistances();
    l.renderOrder = order;
    l.userData.fat = true;
    return l;
  }

  /** sphere that keeps the same size on screen (radius in pixels) with a dark outline */
  private marker(p: THREE.Vector3, color: number, px: number, group: THREE.Group) {
    // a see-through ring: the coloured line, a faint fill and a tiny dot on the exact point
    const disc = (inner: number, outer: number, col: number, opacity: number, order: number, size: number) => {
      const m = new THREE.Mesh(
        new THREE.RingGeometry(inner, outer, 40),
        new THREE.MeshBasicMaterial({ color: col, transparent: true, opacity, depthTest: false, depthWrite: false, side: THREE.DoubleSide }),
      );
      m.position.copy(p);
      m.userData.px = size;
      m.userData.billboard = true;
      m.renderOrder = order;
      group.add(m);
    };
    disc(0, 1, color, 0.07, 1001, px);
    disc(1, 1.18, 0x0b0f14, 0.18, 1002, px);
    disc(0.82, 1, color, 0.5, 1003, px);
    disc(0, 1, color, 0.85, 1004, Math.min(1.8, px * 0.4));
  }

  /** arrowhead with its tip on `tip`, pointing away from `other`; flips outside when the dimension is short */
  private arrow(tip: THREE.Vector3, out: THREE.Vector3, other: THREE.Vector3 | null, color: number, group: THREE.Group, px = 15) {
    const geo = new THREE.ConeGeometry(0.36, 1, 14);
    geo.translate(0, -0.5, 0);
    const m = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ color, depthTest: false, depthWrite: false, transparent: true }));
    m.position.copy(tip);
    m.renderOrder = 1001;
    m.userData.px = px;
    m.userData.arrow = { out: out.clone().normalize(), other: other ? other.clone() : null };
    group.add(m);
  }

  private drawEntity(w: WorldEntity, color: number, group: THREE.Group, hover = false) {
    if (w.kind === 'vertex' || w.kind === 'point' || w.kind === 'centre') this.marker(w.points[0], color, hover ? 6 : 8, group);
    else if (w.kind === 'axis') {
      group.add(this.fatLine(w.points, 0x0b0f14, hover ? 6 : 8, 995, 0.2));
      group.add(this.fatLine(w.points, color, hover ? 3.5 : 5, 996, 0.5));
    } else if (w.kind === 'edge') {
      group.add(this.fatLine(w.points, 0x0b0f14, hover ? 7 : 9, 995, 0.2));
      group.add(this.fatLine(w.points, color, hover ? 4.5 : 6, 996, 0.5));
      if (!w.arc || !w.arc.full) {
        this.marker(w.points[0], color, hover ? 3.5 : 4.5, group);
        this.marker(w.points[w.points.length - 1], color, hover ? 3.5 : 4.5, group);
      }
      if (w.arc) this.marker(w.arc.c, color, hover ? 3.5 : 4.5, group);
    } else if (w.triangles) {
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.BufferAttribute(w.triangles, 3));
      const mat = new THREE.MeshBasicMaterial({ color, transparent: true, opacity: hover ? 0.22 : 0.32, side: THREE.DoubleSide, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -4 });
      const mesh = new THREE.Mesh(g, mat);
      mesh.renderOrder = 997;
      group.add(mesh);
    }
  }

  private dimLine(a: THREE.Vector3, b: THREE.Vector3, color: number, width = 2.5) {
    this.measureGroup.add(this.fatLine([a, b], 0x0b0f14, width + 2.5, 998, 0.8));
    this.measureGroup.add(this.fatLine([a, b], color, width, 999));
    this.arrow(a, a.clone().sub(b), b, color, this.measureGroup, width > 2 ? 15 : 12);
    this.arrow(b, b.clone().sub(a), a, color, this.measureGroup, width > 2 ? 15 : 12);
  }

  // ---------- labels in the 3D view ----------
  private addLabel(text: string, at: THREE.Vector3, cls = '', key = '') {
    const el = document.createElement('div');
    el.className = 'measure-label' + (cls ? ' ' + cls : '');
    el.textContent = text;
    el.title = 'Trascina per spostare la targhetta · doppio clic per rimetterla al suo posto';
    this.labelLayer.appendChild(el);
    const label = { el, at: at.clone(), key: key || `free-${this.labels.length}`, line: null as SVGLineElement | null };
    this.labels.push(label);
    el.addEventListener('pointerdown', (ev) => {
      if (ev.button !== 0) return;
      ev.preventDefault();
      ev.stopPropagation();
      el.setPointerCapture(ev.pointerId);
      el.classList.add('dragging');
      const start = { x: ev.clientX, y: ev.clientY, off: { ...(this.labelOffsets.get(label.key) ?? { x: 0, y: 0 }) } };
      let travelled = 0;
      const move = (e: PointerEvent) => {
        travelled = Math.max(travelled, Math.hypot(e.clientX - start.x, e.clientY - start.y));
        if (travelled < 3) return;
        this.labelOffsets.set(label.key, { x: start.off.x + e.clientX - start.x, y: start.off.y + e.clientY - start.y });
        this.placeLabels();
      };
      const up = () => {
        if (travelled < 3) {
          const m = /^m(\d+)/.exec(label.key);
          if (m) setTimeout(() => this.setActiveMeasure(+m[1]), 0);
        }
        el.classList.remove('dragging');
        el.removeEventListener('pointermove', move);
        el.removeEventListener('pointerup', up);
        el.removeEventListener('pointercancel', up);
      };
      el.addEventListener('pointermove', move);
      el.addEventListener('pointerup', up);
      el.addEventListener('pointercancel', up);
    });
    el.addEventListener('dblclick', (ev) => {
      ev.stopPropagation();
      this.labelOffsets.delete(label.key);
      this.placeLabels();
    });
  }

  private clearLabels() {
    for (const l of this.labels) {
      l.el.remove();
      l.line?.remove();
    }
    this.labels = [];
  }

  private placeLabels() {
    const host = this.host.getBoundingClientRect();
    for (const l of this.labels) {
      const s = this.toScreen(l.at);
      const off = this.labelOffsets.get(l.key) ?? { x: 0, y: 0 };
      l.el.style.display = s.behind ? 'none' : 'block';
      l.el.style.left = `${s.x + off.x}px`;
      l.el.style.top = `${s.y + off.y}px`;
      const moved = Math.hypot(off.x, off.y) > 4 && !s.behind;
      if (moved) {
        if (!l.line) {
          l.line = document.createElementNS('http://www.w3.org/2000/svg', 'line');
          this.leaderSvg.appendChild(l.line);
        }
        const r = l.el.getBoundingClientRect();
        const cx = r.left - host.left + r.width / 2, cy = r.top - host.top + r.height / 2;
        // stop the leader at the label's border
        const dx = cx - s.x, dy = cy - s.y;
        const k = Math.max(0, 1 - Math.min(r.width / 2 / Math.max(Math.abs(dx), 1e-6), r.height / 2 / Math.max(Math.abs(dy), 1e-6)));
        l.line.setAttribute('x1', String(s.x));
        l.line.setAttribute('y1', String(s.y));
        l.line.setAttribute('x2', String(s.x + dx * k));
        l.line.setAttribute('y2', String(s.y + dy * k));
      } else if (l.line) {
        l.line.remove();
        l.line = null;
      }
    }
  }

  /** Redraw all measures and the element being picked; recomputed after parts move. */
  rebuildMeasures() {
    clearGroup(this.measureGroup);
    this.clearLabels();
    const tm = (p: THREE.Vector3) => this.toModel(p);
    const items: MeasureItem[] = [];
    const DIM = 0xffffff;
    const numbered = this.done.length > 1;
    this.done.forEach((m, idx) => {
      const worlds = m.picks.map((p) => toWorld(p));
      const hl = m.hl !== false;
      if (hl) worlds.forEach((w) => this.drawEntity(w, 0xffb000, this.measureGroup));
      const outcome = worlds.length === 2 ? measurePair(worlds[0], worlds[1], fmtLen, tm) : describeOne(worlds[0], fmtLen, tm);
      if (m.origMain === undefined) m.origMain = outcome.main;
      const changed = outcome.main !== m.origMain;
      const isArea = worlds.length === 1 && worlds[0].kind === 'face';
      const cls = [isArea ? 'area' : '', changed ? 'changed' : '', this.activeMeasure === m.id ? 'active' : ''].filter(Boolean).join(' ');
      this.orthoKey = `m${m.id}`;
      if (outcome.from && outcome.to && outcome.from.distanceTo(outcome.to) > 1e-9) this.dimLine(outcome.from, outcome.to, DIM);
      if (outcome.ortho) this.drawOrtho(outcome.ortho.a, outcome.ortho.b);
      if (outcome.arc) {
        const a = outcome.arc;
        a.radius = Math.max(a.radius, this.pixelSize(a.center) * 55);
        outcome.labelAt = arcPoint(a, 0.5).addScaledVector(arcPoint(a, 0.5).sub(a.center).normalize(), a.radius * 0.25);
        const pts: THREE.Vector3[] = [];
        for (let i = 0; i <= 48; i++) pts.push(arcPoint(a, i / 48));
        for (const dir of [a.u, a.v]) {
          const e = [a.center, a.center.clone().addScaledVector(dir, a.radius * 1.12)];
          this.measureGroup.add(this.fatLine(e, 0x0b0f14, 4, 998, 0.7));
          this.measureGroup.add(this.fatLine(e, DIM, 1.6, 999, 0.9));
        }
        this.measureGroup.add(this.fatLine(pts, 0x0b0f14, 5, 998, 0.8));
        this.measureGroup.add(this.fatLine(pts, DIM, 2.5, 999));
        this.arrow(pts[0], pts[0].clone().sub(pts[1]), null, DIM, this.measureGroup);
        this.arrow(pts[48], pts[48].clone().sub(pts[47]), null, DIM, this.measureGroup);
        this.marker(a.center, DIM, 3.5, this.measureGroup);
      }
      if (worlds.length === 1) this.circleLeader(outcome);
      if (outcome.main && outcome.labelAt)
        this.addLabel(`${isArea ? '▦ ' : ''}${numbered ? `${idx + 1} · ` : ''}${outcome.main}`, outcome.labelAt, cls, `m${m.id}`);
      this.orthoKey = `m${m.id}`;
      items.push({ id: m.id, title: worlds.map((w) => entityLabel(w)).join(' → '), main: outcome.main, lines: outcome.lines, highlight: hl, changed, area: isArea });
    });
    let pending: MeasureInfo['pending'] = null;
    if (this.picks.length) {
      const w = toWorld(this.picks[0]);
      this.drawEntity(w, 0xffb000, this.measureGroup);
      const outcome = describeOne(w, fmtLen, tm);
      this.circleLeader(outcome);
      if (outcome.main && outcome.labelAt) this.addLabel(`${w.kind === 'face' ? '▦ ' : ''}${outcome.main}`, outcome.labelAt, w.kind === 'face' ? 'pending area' : 'pending', 'pending');
      pending = { label: entityLabel(w), main: outcome.main, lines: outcome.lines };
    }
    this.drawOrdinate();
    this.onMeasure(items.length || pending ? { items, pending } : null);
    this.dirty = true;
  }

  /** diameter / radius label: a leader that starts on the circle (arrow on the circumference) */
  private circleLeader(outcome: MeasureOutcome) {
    const ci = outcome.circle;
    if (!ci || ci.r <= 0) return;
    const n = ci.n.clone().normalize();
    const dir = new THREE.Vector3(1, 0, 0).applyQuaternion(this.camera.quaternion).add(new THREE.Vector3(0, 1, 0).applyQuaternion(this.camera.quaternion));
    dir.addScaledVector(n, -dir.dot(n));
    if (dir.lengthSq() < 1e-10) {
      dir.set(1, 0, 0);
      if (Math.abs(dir.dot(n)) > 0.9) dir.set(0, 1, 0);
      dir.addScaledVector(n, -dir.dot(n));
    }
    dir.normalize();
    const P = ci.c.clone().addScaledVector(dir, ci.r);
    const L = P.clone().addScaledVector(dir, Math.max(ci.r * 0.6, this.pixelSize(P) * 45));
    const dash = { size: this.pixelSize(P) * 6, gap: this.pixelSize(P) * 4 };
    this.measureGroup.add(this.fatLine([P, L], 0x0b0f14, 4, 998, 0.6, dash));
    this.measureGroup.add(this.fatLine([P, L], 0xffffff, 2, 999, 1, dash));
    outcome.labelAt = L;
  }

  /** the X / Y / Z legs between two points, along the model axes */
  private drawOrtho(a: THREE.Vector3, b: THREE.Vector3) {
    const ma = this.toModel(a), mb = this.toModel(b);
    const d = mb.clone().sub(ma);
    const q = this.container.getWorldQuaternion(new THREE.Quaternion());
    const axes: [string, number, THREE.Vector3, string][] = [
      ['X', d.x, new THREE.Vector3(1, 0, 0).applyQuaternion(q), 'leg-x'],
      ['Y', d.y, new THREE.Vector3(0, 1, 0).applyQuaternion(q), 'leg-y'],
      ['Z', d.z, new THREE.Vector3(0, 0, 1).applyQuaternion(q), 'leg-z'],
    ];
    const tol = Math.max(a.distanceTo(b) * 1e-4, 1e-6);
    if (axes.filter(([, v]) => Math.abs(v) > tol).length < 2) return;
    const colors: Record<string, number> = { X: 0xe5534b, Y: 0x57ab5a, Z: 0x539bf5 };
    let p = a.clone();
    for (const [name, v, dir, cls] of axes) {
      if (Math.abs(v) <= tol) continue;
      const next = p.clone().addScaledVector(dir, v);
      this.measureGroup.add(this.fatLine([p, next], 0x0b0f14, 4, 997, 0.6));
      this.measureGroup.add(this.fatLine([p, next], colors[name], 2, 998, 1, { size: this.radius / 50, gap: this.radius / 120 }));
      this.arrow(p, p.clone().sub(next), next, colors[name], this.measureGroup, 10);
      this.arrow(next, next.clone().sub(p), p, colors[name], this.measureGroup, 10);
      this.addLabel(`${name} ${fmtLen(Math.abs(v))}`, p.clone().add(next).multiplyScalar(0.5), cls, `${this.orthoKey}-${name}`);
      p = next;
    }
  }

  // ---------- hole axes and circle centres ----------
  setShowAxes(on: boolean) {
    this.showAxes = on;
    this.refreshAxes();
  }

  refreshAxes() {
    clearGroup(this.axesGroup);
    this.axisItems = [];
    if (!this.showAxes || !this.model) {
      this.dirty = true;
      return;
    }
    const COL = 0x3ddc84;
    this.model.updateWorldMatrix(true, true);
    this.model.traverse((o) => {
      const mesh = o as THREE.Mesh;
      if (!mesh.isMesh || o.userData.isEdges || !isShown(o)) return;
      for (const ax of holeAxes(mesh.geometry)) {
        const m = mesh.matrixWorld;
        const a = ax.a.clone().applyMatrix4(m), b = ax.b.clone().applyMatrix4(m);
        const len = a.distanceTo(b);
        this.axesGroup.add(this.fatLine([a, b], COL, 1.8, 990, 0.95, { size: len / 9, gap: len / 30 }));
        this.axisItems.push({ kind: 'axis', mesh, axis: ax, world: [a, b] });
        for (const ce of ax.centres) {
          const c = ce.c.clone().applyMatrix4(m);
          const u = new THREE.Vector3(1, 0, 0);
          if (Math.abs(u.dot(ce.n)) > 0.9) u.set(0, 1, 0);
          u.addScaledVector(ce.n, -u.dot(ce.n)).normalize();
          const w = ce.n.clone().cross(u).normalize();
          const r = ce.r * 1.25;
          for (const dir of [u, w]) {
            const p1 = ce.c.clone().addScaledVector(dir, -r).applyMatrix4(m);
            const p2 = ce.c.clone().addScaledVector(dir, r).applyMatrix4(m);
            this.axesGroup.add(this.fatLine([p1, p2], COL, 1.4, 990, 0.9));
          }
          this.marker(c, COL, 3, this.axesGroup);
          this.axisItems.push({ kind: 'centre', mesh, centre: ce, world: [c] });
        }
      }
    });
    this.dirty = true;
  }

  /** keep markers, arrows and thick lines the right size on screen */
  private updateOverlays() {
    const w = this.host.clientWidth;
    const h = this.host.clientHeight;
    const up = new THREE.Vector3(0, 1, 0);
    const visit = (o: THREE.Object3D) => {
      if (o.userData.fat) ((o as Line2).material as LineMaterial).resolution.set(w, h);
      if (o.userData.px) {
        const s = this.pixelSize(o.position) * o.userData.px;
        o.scale.setScalar(s);
        const ar = o.userData.arrow as { out: THREE.Vector3; other: THREE.Vector3 | null } | undefined;
        if (ar) {
          let dir = ar.out;
          if (ar.other) {
            const lenPx = o.position.distanceTo(ar.other) / this.pixelSize(o.position);
            if (lenPx < 2.4 * o.userData.px) dir = ar.out.clone().negate();
          }
          o.quaternion.setFromUnitVectors(up, dir);
        }
        if (o.userData.billboard) o.quaternion.copy(this.camera.quaternion);
      }
    };
    this.measureGroup.traverse(visit);
    this.hoverGroup.traverse(visit);
    this.axesGroup.traverse(visit);
  }

  private afterTransform() {
    if (this.done.length || this.picks.length || this.ord.origin) this.rebuildMeasures();
    if (this.showAxes) this.refreshAxes();
    // parts moved: the shadow floor and the shadow camera follow the new size
    if (this.lighting >= 3) this.placeShadow();
  }

  // ---------- moving parts ----------
  private partOf(o: THREE.Object3D): THREE.Object3D {
    let p: THREE.Object3D | null = o;
    while (p && p !== this.model) {
      if (p.userData.kind === 'part' || p.userData.kind === 'missing') return p;
      p = p.parent;
    }
    return o;
  }

  setMoving(on: boolean) {
    if (on === this.moving) return;
    this.moving = on;
    if (on) {
      this.setExplode(0);
      this.renderer.domElement.style.cursor = 'pointer';
    } else {
      this.tc.detach();
      this.moveTarget = null;
      this.onMoveTarget(null);
      this.renderer.domElement.style.cursor = '';
      this.prepareExplode();
    }
    this.dirty = true;
  }

  isMoving() {
    return this.moving;
  }

  attachMove(o: THREE.Object3D | null) {
    if (!this.moving) return;
    if (!o || o === this.model) {
      this.tc.detach();
      this.moveTarget = null;
      this.onMoveTarget(null);
      this.dirty = true;
      return;
    }
    if (!o.userData.origPos) {
      o.userData.origPos = o.position.clone();
      o.userData.origQuat = o.quaternion.clone();
    }
    this.moveTarget = o;
    o.updateWorldMatrix(true, false);
    const box = this.worldBox(o);
    this.proxy.position.copy(box.isEmpty() ? o.getWorldPosition(new THREE.Vector3()) : box.getCenter(new THREE.Vector3()));
    o.getWorldQuaternion(this.proxy.quaternion);
    this.proxy.scale.set(1, 1, 1);
    this.proxy.updateMatrixWorld(true);
    this.proxyStartInv.copy(this.proxy.matrixWorld).invert();
    this.partStartWorld.copy(o.matrixWorld);
    this.tc.attach(this.proxy);
    this.applySnap();
    this.onMoveTarget(o);
    this.dirty = true;
  }

  private followProxy() {
    const o = this.moveTarget;
    if (!o || !o.parent) return;
    this.proxy.updateMatrixWorld(true);
    const delta = new THREE.Matrix4().multiplyMatrices(this.proxy.matrixWorld, this.proxyStartInv);
    const world = new THREE.Matrix4().multiplyMatrices(delta, this.partStartWorld);
    o.parent.updateWorldMatrix(true, false);
    const local = new THREE.Matrix4().copy(o.parent.matrixWorld).invert().multiply(world);
    const scale = new THREE.Vector3();
    local.decompose(o.position, o.quaternion, scale);
    o.updateMatrixWorld(true);
  }

  setMoveMode(m: MoveMode) {
    this.tc.setMode(m);
    this.dirty = true;
  }

  setMoveSpace(space: 'local' | 'world') {
    this.tc.setSpace(space);
    this.dirty = true;
  }

  /** snapping: translation step in mm, rotation step in degrees (0 = free) */
  setMoveSnap(t: number, r: number) {
    this.moveStep = { t, r };
    this.applySnap();
  }

  private applySnap() {
    this.tc.setTranslationSnap(this.moveStep.t ? this.moveStep.t : null);
    this.tc.setRotationSnap(this.moveStep.r ? THREE.MathUtils.degToRad(this.moveStep.r) : null);
  }

  movedParts(): THREE.Object3D[] {
    const out: THREE.Object3D[] = [];
    this.model?.traverse((o) => {
      if (o.userData.origPos && (!o.position.equals(o.userData.origPos) || !o.quaternion.equals(o.userData.origQuat))) out.push(o);
    });
    return out;
  }

  resetMoved(only?: THREE.Object3D | null) {
    const list = only ? [only] : this.movedParts();
    if (list.some((o) => o.userData.origPos && (!o.position.equals(o.userData.origPos) || !o.quaternion.equals(o.userData.origQuat)))) this.record();
    for (const o of list) {
      if (!o.userData.origPos) continue;
      o.position.copy(o.userData.origPos);
      o.quaternion.copy(o.userData.origQuat);
    }
    this.afterTransform();
    if (this.moveTarget) this.attachMove(this.moveTarget);
    this.onMoved();
    this.dirty = true;
  }

  // ---------- Orienta: flat faces onto the planes XY, XZ, YZ of the file ----------
  setOrienting(on: boolean) {
    if (on === this.orienting) return;
    this.orienting = on;
    this.setHover(null);
    // closing must not wipe the cursor of the tool that took over (Misura, Sposta)
    this.renderer.domElement.style.cursor = on || this.measuring ? 'crosshair' : this.moving ? 'pointer' : '';
    if (on) this.onOrient(this.orientInfo());
  }

  /** the plane for the next face and the side of the solid (flip: the solid lies on the negative side) */
  setOrientOptions(plane: Plane, flip: boolean) {
    this.orientOpts = { plane, flip };
  }

  /** the model no longer stands as it was loaded */
  isOriented() {
    return this.orient.position.lengthSq() > 0 || !this.orient.quaternion.equals(new THREE.Quaternion());
  }

  private orientInfo(message: string | null = null, after?: Plane): OrientInfo {
    // suggest the first unused plane after the one just used
    const from = after ? PLANES.indexOf(after) : -1;
    const next = [1, 2, 3].map((j) => PLANES[(from + j) % 3]).find((p) => !this.orientUsed.includes(p)) ?? null;
    return { used: this.orientUsed.slice(), next, message, ok: message === null, oriented: this.isOriented(), rev: this.orientRev };
  }

  private handleOrientClick(e: MouseEvent) {
    const ent = this.pickEntity(e, 'face');
    const region = ent?.region;
    if (!ent || !region) return;
    if (!region.planar) {
      this.onOrient(this.orientInfo(ORIENT_MSG.notPlanar));
      return;
    }
    const { normal, point } = this.faceInFileFrame(ent.mesh, region);
    const { plane, flip } = this.orientOpts;
    const res = orientFace(this.orientUsed, plane, flip, { normal, point });
    if (!res.ok) {
      this.onOrient(this.orientInfo(res.message));
      return;
    }
    this.record();
    const m = new THREE.Matrix4().compose(this.orient.position, this.orient.quaternion, new THREE.Vector3(1, 1, 1)).premultiply(res.matrix);
    m.decompose(this.orient.position, this.orient.quaternion, new THREE.Vector3());
    this.orientUsed.push(plane);
    this.afterOrient(true);
    this.onOrient(this.orientInfo(null, plane));
  }

  /** the face just picked as it stands now, in the file frame (the frame the names XY, XZ, YZ and the axis gizmo belong to) */
  private faceInFileFrame(mesh: THREE.Mesh, region: NonNullable<Entity['region']>) {
    this.container.updateMatrixWorld(true);
    mesh.updateWorldMatrix(true, false);
    const fromWorld = new THREE.Matrix4().copy(this.container.matrixWorld).invert();
    const toFile = new THREE.Matrix4().multiplyMatrices(fromWorld, mesh.matrixWorld);
    const normal = region.normal.clone().applyNormalMatrix(new THREE.Matrix3().getNormalMatrix(toFile)).normalize();
    // the side you see is the outside: a normal turned away from the eye means the face was wound the other way
    if (normal.dot(this.ray.ray.direction.clone().transformDirection(fromWorld)) > 0) normal.negate();
    return { normal, point: region.point.clone().applyMatrix4(toFile) };
  }

  // ---------- Sezione DXF: pick a flat face, show the cutting plane ----------
  private facePicker: FacePickCb | null = null;
  private cutPlane: THREE.Group | null = null;
  private get faceMode() {
    return this.orienting || !!this.facePicker;
  }

  /** while set, the next click on a flat face calls back with its point and outward normal (file frame, mm), or with a message; null stops */
  setFacePicker(cb: FacePickCb | null) {
    this.facePicker = cb;
    this.setHover(null);
    this.renderer.domElement.style.cursor = cb || this.orienting || this.measuring ? 'crosshair' : this.moving ? 'pointer' : '';
  }

  private handleFacePick(e: MouseEvent) {
    const ent = this.pickEntity(e, 'face');
    const region = ent?.region;
    if (!ent || !region) return;
    if (!region.planar) return this.facePicker?.(ORIENT_MSG.notPlanar);
    const { normal, point } = this.faceInFileFrame(ent.mesh, region);
    this.facePicker?.({ point: point.toArray() as [number, number, number], normal: normal.toArray() as [number, number, number] });
  }

  /** a translucent sheet where the cut will fall (file frame, mm): rect = [umin, umax, vmin, vmax] along u and v; null removes it */
  setCutPlane(p: { origin: [number, number, number]; u: [number, number, number]; v: [number, number, number]; rect: [number, number, number, number] } | null) {
    if (this.cutPlane) {
      this.overlay.remove(this.cutPlane);
      disposeTree(this.cutPlane);
      this.cutPlane = null;
    }
    if (p) {
      const [u0, u1, v0, v1] = p.rect;
      const U = new THREE.Vector3(...p.u), V = new THREE.Vector3(...p.v);
      const o = new THREE.Vector3(...p.origin);
      const corners = [[u0, v0], [u1, v0], [u1, v1], [u0, v1]].map(([a, b]) => o.clone().addScaledVector(U, a).addScaledVector(V, b));
      const geo = new THREE.BufferGeometry().setFromPoints([corners[0], corners[1], corners[2], corners[0], corners[2], corners[3]]);
      const fill = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ color: 0x37d7ff, transparent: true, opacity: 0.22, side: THREE.DoubleSide, depthWrite: false }));
      const edge = new THREE.LineLoop(new THREE.BufferGeometry().setFromPoints(corners), new THREE.LineBasicMaterial({ color: 0x37d7ff, depthTest: false, transparent: true }));
      fill.renderOrder = 980;
      edge.renderOrder = 981;
      const g = new THREE.Group();
      g.add(fill, edge);
      this.container.updateMatrixWorld(true);
      g.matrixAutoUpdate = false;
      g.matrix.copy(this.container.matrixWorld);
      g.matrixWorldNeedsUpdate = true;
      this.overlay.add(g);
      this.cutPlane = g;
    }
    this.dirty = true;
  }

  /** "Orientamento originale": the placement the file had when it was opened */
  resetOrient() {
    if (!this.isOriented() && !this.orientUsed.length) return;
    this.record();
    this.orient.position.set(0, 0, 0);
    this.orient.quaternion.identity();
    this.orientUsed = [];
    this.afterOrient(true);
    this.onOrient(this.orientInfo());
  }

  /** "Ricomincia": forget the faces chosen so far, the model stays as it stands */
  restartOrient() {
    this.orientUsed = [];
    this.onOrient(this.orientInfo());
  }

  /** the model moved as a whole: redraw what depends on where it is */
  private afterOrient(dropMeasures: boolean) {
    this.orientRev++;
    this.orient.updateMatrixWorld(true);
    this.setHover(null);
    if (dropMeasures) {
      // the X / Y / Z legs and the continuous dimensions would be wrong now: start from a clean sheet
      this.picks = [];
      this.done = [];
      if (this.activeMeasure !== null) {
        this.activeMeasure = null;
        this.onActiveMeasure(null);
      }
      this.clearOrdinate();
    }
    this.buildGrid();
    if (this.clipState.enabled) {
      const c = this.clipState;
      this.setSection(c.enabled, c.axis, c.pos, c.flip);
    }
    if (this.ruler) this.setRuler(true);
    if (this.lighting >= 3) this.placeShadow();
    if (this.showAxes) this.refreshAxes();
    this.rebuildMeasures();
    this.fit(true);
    this.dirty = true;
  }

  // ---------- materials and weight ----------
  /** give a part (and everything inside it that has no own material) a material; null removes it */
  setMaterial(o: THREE.Object3D, m: AssignedMaterial | null, clearChildren = false) {
    this.record();
    if (m) o.userData.material = m;
    else delete o.userData.material;
    if (clearChildren)
      o.traverse((n) => {
        if (n !== o) delete n.userData.material;
      });
    this.refreshAppearance();
    this.onHistory(this.undoStack.length > 0, this.redoStack.length > 0);
  }

  // ---------- part colours and material looks ----------
  private showLooks = false;
  private envTex: THREE.Texture | null = null;

  /** soft studio reflections, used by the material looks (metals need something to reflect) */
  private studioEnv() {
    if (!this.envTex) {
      const pmrem = new THREE.PMREMGenerator(this.renderer);
      this.envTex = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
      pmrem.dispose();
    }
    return this.envTex;
  }

  /** show (or not) each assigned material with its own look */
  setShowMaterialLooks(on: boolean) {
    this.showLooks = on;
    this.refreshAppearance();
  }

  /** colour a part (and everything inside it); null goes back to the original colour */
  setPartColor(o: THREE.Object3D, color: string | null, record = true) {
    if (record) this.record();
    if (color) o.userData.customColor = color;
    else delete o.userData.customColor;
    // a colour chosen for an assembly wins over the colours set on its parts before
    o.traverse((n) => {
      if (n !== o && color) delete n.userData.customColor;
    });
    this.refreshAppearance();
    if (record) this.onHistory(this.undoStack.length > 0, this.redoStack.length > 0);
  }

  /** the colour chosen for an object or its nearest ancestor */
  colorOf(o: THREE.Object3D | null): string | null {
    let p: THREE.Object3D | null = o;
    while (p) {
      if (p.userData.customColor) return p.userData.customColor as string;
      if (p === this.model) break;
      p = p.parent;
    }
    return null;
  }

  /** current colour shown for an object (its first body), as #rrggbb */
  shownColorOf(o: THREE.Object3D): string {
    let hex = '#b8c2cc';
    o.traverse((n) => {
      const m = n as THREE.Mesh;
      if (hex !== '#b8c2cc' || !m.isMesh || n.userData.isEdges) return;
      const mat = (Array.isArray(m.material) ? m.material[0] : m.material) as THREE.MeshStandardMaterial;
      if (mat?.color) hex = '#' + mat.color.getHexString();
    });
    return hex;
  }

  /** apply part colours and material looks on top of each body's original appearance */
  refreshAppearance() {
    if (!this.model) return;
    const replaced = new Set<THREE.Material>();
    this.model.traverse((n) => {
      const mesh = n as THREE.Mesh;
      if (!mesh.isMesh || n.userData.isEdges) return;
      // own copies, so materials shared between bodies change one body only
      const list = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
      const own = list.map((mt) => {
        if (mt.userData.ownerId === mesh.id) return mt;
        const c = mt.clone();
        c.userData.ownerId = mesh.id;
        replaced.add(mt);
        return c;
      });
      mesh.material = Array.isArray(mesh.material) ? own : own[0];
      const mat = this.materialOf(mesh);
      const look = this.showLooks && mat ? lookOf(mat.id) : null;
      const custom = this.colorOf(mesh);
      for (const mt of own as THREE.MeshStandardMaterial[]) {
        if (!mt.color) continue;
        const u = mt.userData;
        if (!u.orig) {
          u.orig = {
            color: '#' + mt.color.getHexString(),
            metalness: mt.metalness ?? 0,
            roughness: mt.roughness ?? 0.5,
            opacity: u.baseOpacity ?? mt.opacity,
            transparent: u.baseTransparent ?? mt.transparent,
          };
        }
        const o = u.orig as { color: string; metalness: number; roughness: number; opacity: number; transparent: boolean };
        mt.color.set(custom ?? look?.color ?? o.color);
        if ('envMap' in mt) {
          mt.envMap = look ? this.studioEnv() : null;
          mt.envMapIntensity = look ? 0.9 : 1;
        }
        if (mt.metalness !== undefined) mt.metalness = look ? look.metalness : o.metalness;
        if (mt.roughness !== undefined) mt.roughness = look ? look.roughness : o.roughness;
        const op = look?.opacity ?? o.opacity;
        u.baseOpacity = op;
        u.baseTransparent = op < 1 || (!look && o.transparent);
        // colour, metalness, roughness and reflections need no new shaders (three.js notices the reflections by itself)
      }
    });
    // the file's own materials, now replaced by the per-body copies: free them
    for (const mt of replaced) mt.dispose();
    // keep the selection highlight and the display mode on the new copies
    const sel = this.selected;
    this.selected = null;
    this.select(sel);
    this.applyMode();
  }

  /** the material that applies to an object: its own or the nearest one above it */
  materialOf(o: THREE.Object3D | null): AssignedMaterial | null {
    let p: THREE.Object3D | null = o;
    while (p) {
      if (p.userData.material) return p.userData.material as AssignedMaterial;
      if (p === this.model) break;
      p = p.parent;
    }
    return null;
  }

  /** volume of one body in mm³ (cached) and whether it is a closed solid */
  private bodyVolume(mesh: THREE.Mesh): { v: number; closed: boolean | null } {
    const cached = mesh.userData.volInfo as { v: number; closed: boolean | null } | undefined;
    if (cached) return cached;
    const g = mesh.geometry;
    const pos = g.getAttribute('position');
    const info = { v: 0, closed: null as boolean | null };
    if (pos) {
      // body scale relative to the model (millimetres), without the placement in the assembly
      const inv = new THREE.Matrix4().copy(this.container.matrixWorld).invert();
      mesh.updateWorldMatrix(true, false);
      const mat = new THREE.Matrix4().multiplyMatrices(inv, mesh.matrixWorld);
      const idx = g.index;
      const n = idx ? idx.count : pos.count;
      const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3();
      let vol = 0;
      for (let i = 0; i + 2 < n; i += 3) {
        a.fromBufferAttribute(pos, idx ? idx.getX(i) : i).applyMatrix4(mat);
        b.fromBufferAttribute(pos, idx ? idx.getX(i + 1) : i + 1).applyMatrix4(mat);
        c.fromBufferAttribute(pos, idx ? idx.getX(i + 2) : i + 2).applyMatrix4(mat);
        vol += a.dot(b.cross(c)) / 6;
      }
      info.v = Math.abs(vol);
      const t = topology(g);
      if (t) {
        let open = false;
        for (const l of t.edgeTris.values()) {
          if (l.length !== 2) {
            open = true;
            break;
          }
        }
        info.closed = !open;
      }
    }
    mesh.userData.volInfo = info;
    return info;
  }

  weightOf(o: THREE.Object3D | null): WeightInfo {
    const out: WeightInfo = { grams: 0, volume: 0, withMaterial: 0, without: 0, open: 0, materials: [] };
    const target = o ?? this.model;
    if (!target) return out;
    const names = new Set<string>();
    target.traverse((n) => {
      const m = n as THREE.Mesh;
      if (!m.isMesh || n.userData.isEdges) return;
      const { v, closed } = this.bodyVolume(m);
      out.volume += v;
      if (closed === false) out.open++;
      const mat = this.materialOf(m);
      if (mat) {
        out.grams += (v / 1000) * mat.density; // mm³ → cm³ × g/cm³
        out.withMaterial++;
        names.add(mat.name);
      } else out.without++;
    });
    out.materials = [...names];
    return out;
  }

  /** the one material of the whole model (null with none or several) and the total weight in grams */
  materialSummary(): { material: AssignedMaterial | null; several: boolean; any: boolean; complete: boolean; grams: number } {
    const out = { material: null as AssignedMaterial | null, several: false, any: false, complete: false, grams: 0 };
    if (!this.model) return out;
    const seen = new Map<string, AssignedMaterial>();
    let without = 0;
    let grams = 0;
    this.model.traverse((n) => {
      const m = n as THREE.Mesh;
      if (!m.isMesh || n.userData.isEdges) return;
      const mat = this.materialOf(m);
      if (!mat) {
        without++;
        return;
      }
      seen.set(`${mat.id}|${mat.name}|${mat.density}`, mat);
      grams += (this.bodyVolume(m).v / 1000) * mat.density;
    });
    out.any = seen.size > 0;
    out.several = seen.size > 1 || (seen.size === 1 && without > 0);
    out.material = seen.size === 1 && without === 0 ? [...seen.values()][0] : null;
    out.complete = out.any && without === 0;
    out.grams = grams;
    return out;
  }

  /** how many bodies are on show (not hidden, not see-through) out of all, and the triangles */
  focusInfo(): { shown: number; total: number; shownParts: number; totalParts: number } {
    const out = { shown: 0, total: 0, shownParts: 0, totalParts: 0 };
    const parts = new Set<THREE.Object3D>(), shownParts = new Set<THREE.Object3D>();
    this.model?.traverse((o) => {
      const m = o as THREE.Mesh;
      if (!m.isMesh || o.userData.isEdges) return;
      out.total++;
      const part = this.partOf(o);
      parts.add(part);
      if (isShown(o) && !o.userData.ghost) {
        out.shown++;
        shownParts.add(part);
      }
    });
    out.totalParts = parts.size;
    out.shownParts = shownParts.size;
    return out;
  }

  /** a copy of the model with only the bodies on show (where they are now), for a lighter project file,
   *  plus the measures, materials and colours that belong to them */
  prunedCopy(): { root: THREE.Object3D; state: ProjectViewState } | null {
    if (!this.model) return null;
    this.model.updateMatrixWorld(true);
    const map = new Map<THREE.Object3D, THREE.Object3D>();
    const clean = (o: THREE.Object3D) => {
      const u: Record<string, unknown> = { kind: o.userData.kind };
      if (o.userData.material) u.material = o.userData.material;
      if (o.userData.customColor) u.customColor = o.userData.customColor;
      return u;
    };
    const copy = (o: THREE.Object3D): THREE.Object3D | null => {
      if (o.userData.isEdges) return null;
      const m = o as THREE.Mesh;
      let c: THREE.Object3D;
      if (m.isMesh) {
        if (!isShown(o) || o.userData.ghost) return null;
        const mats = (Array.isArray(m.material) ? m.material : [m.material]).map((mt) => {
          const s = mt as THREE.MeshStandardMaterial;
          const orig = s.userData.orig as { color: string; metalness: number; roughness: number; opacity: number; transparent: boolean } | undefined;
          return new THREE.MeshStandardMaterial({
            color: orig?.color ?? (s.color ? '#' + s.color.getHexString() : '#b8c2cc'),
            metalness: orig?.metalness ?? s.metalness ?? 0.1,
            roughness: orig?.roughness ?? s.roughness ?? 0.5,
            transparent: orig?.transparent ?? false,
            opacity: orig?.opacity ?? 1,
            side: THREE.DoubleSide,
          });
        });
        c = new THREE.Mesh(m.geometry, mats.length === 1 ? mats[0] : mats);
      } else {
        if (!o.visible) return null;
        c = new THREE.Group();
      }
      c.name = o.name;
      c.position.copy(o.position);
      c.quaternion.copy(o.quaternion);
      c.scale.copy(o.scale);
      c.userData = clean(o);
      for (const ch of o.children) {
        const cc = copy(ch);
        if (cc) c.add(cc);
      }
      if (!m.isMesh && c.children.length === 0 && o !== this.model) return null;
      map.set(o, c);
      return c;
    };
    const root = copy(this.model);
    if (!root) return null;
    // measures whose elements are all still there, with their paths in the copy
    const pathIn = (o: THREE.Object3D): number[] | null => {
      const c = map.get(o);
      if (!c) return null;
      const path: number[] = [];
      let p: THREE.Object3D | null = c;
      while (p && p !== root) {
        const parent: THREE.Object3D | null = p.parent;
        if (!parent) return null;
        path.unshift(parent.children.indexOf(p));
        p = parent;
      }
      return path;
    };
    const full = this.exportState();
    const measures = full.measures.filter((ms) => ms.picks.every((pk) => !!this.nodeAt(pk.mesh) && map.has(this.nodeAt(pk.mesh)!)));
    for (const ms of measures) for (const pk of ms.picks) pk.mesh = pathIn(this.nodeAt(pk.mesh)!)!;
    return { root, state: { nodes: [], measures, orient: full.orient } };
  }

  // ---------- focus: hide or see through the other parts ----------
  /** the parts outside `o` become see-through (null: everything solid again) */
  setGhost(o: THREE.Object3D | null) {
    const keep = new Set<THREE.Object3D>();
    o?.traverse((n) => keep.add(n));
    this.model?.traverse((n) => {
      if ((n as THREE.Mesh).isMesh && !n.userData.isEdges) n.userData.ghost = !!o && !keep.has(n);
    });
    this.applyMode();
    if (this.clipState.enabled) this.updateCaps();
  }

  // ---------- picture of the model (recent files, Explorer thumbnails) ----------
  /** a square picture of the whole model seen from the isometric direction, transparent around it */
  thumbnail(size = 256): { png: Uint8Array; px: Uint8Array; url: string } | null {
    if (!this.model) return null;
    const box = this.worldBox();
    if (box.isEmpty()) return null;
    const sphere = box.getBoundingSphere(new THREE.Sphere());
    const S = size * 2;
    const cam = new THREE.PerspectiveCamera(22, 1, Math.max(sphere.radius / 1000, 1e-4), sphere.radius * 100);
    const dist = sphere.radius / Math.sin(THREE.MathUtils.degToRad(11)) * 1.02;
    cam.position.copy(sphere.center).addScaledVector(new THREE.Vector3(...VIEW_DIRS.iso).normalize(), dist);
    cam.up.set(0, 1, 0);
    cam.lookAt(sphere.center);
    cam.updateMatrixWorld(true);
    const keyWas = this.keyLight.position.clone();
    const tgtWas = this.keyLight.target.position.clone();
    this.keyLight.position.copy(cam.position).add(new THREE.Vector3(sphere.radius * 0.6, sphere.radius * 1.2, 0));
    this.keyLight.target.position.copy(sphere.center);
    this.keyLight.target.updateMatrixWorld();
    // only the model: no floor shadow (it would widen the picture's frame), no ruler
    const hidden = [this.shadowCatcher, ...(this.ruler ? [this.ruler] : [])].map((o) => [o, o.visible] as const);
    hidden.forEach(([o]) => (o.visible = false));
    const sel = this.selected;
    this.select(null);
    const rt = new THREE.WebGLRenderTarget(S, S, { depthBuffer: true, stencilBuffer: true });
    rt.texture.colorSpace = THREE.SRGBColorSpace;
    const r = this.renderer;
    const clearWas = r.getClearColor(new THREE.Color());
    const alphaWas = r.getClearAlpha();
    const buf = new Uint8Array(S * S * 4);
    try {
      r.setRenderTarget(rt);
      r.setClearColor(0x000000, 0);
      r.clear(true, true, true);
      r.render(this.scene, cam);
      r.readRenderTargetPixels(rt, 0, 0, S, S, buf);
    } finally {
      r.setRenderTarget(null);
      r.setClearColor(clearWas, alphaWas);
      rt.dispose();
      hidden.forEach(([o, v]) => (o.visible = v));
      this.keyLight.position.copy(keyWas);
      this.keyLight.target.position.copy(tgtWas);
      this.select(sel);
      this.dirty = true;
    }
    // the drawn part only (bottom-up rows), with a small margin
    let x0 = S, y0 = S, x1 = -1, y1 = -1;
    for (let y = 0; y < S; y++)
      for (let x = 0; x < S; x++)
        if (buf[(y * S + x) * 4 + 3] > 8) {
          if (x < x0) x0 = x;
          if (x > x1) x1 = x;
          if (y < y0) y0 = y;
          if (y > y1) y1 = y;
        }
    if (x1 < 0) return null;
    const big = document.createElement('canvas');
    big.width = S;
    big.height = S;
    const bg = big.getContext('2d')!;
    const img = bg.createImageData(S, S);
    for (let y = 0; y < S; y++) img.data.set(buf.subarray((S - 1 - y) * S * 4, (S - y) * S * 4), y * S * 4);
    bg.putImageData(img, 0, 0);
    const side = Math.max(x1 - x0, y1 - y0) * 1.08 + 4;
    const cx = (x0 + x1) / 2, cy = S - 1 - (y0 + y1) / 2;
    const out = document.createElement('canvas');
    out.width = size;
    out.height = size;
    const g = out.getContext('2d')!;
    g.imageSmoothingQuality = 'high';
    g.drawImage(big, cx - side / 2, cy - side / 2, side, side, 0, 0, size, size);
    const url = out.toDataURL('image/png');
    const png = Uint8Array.from(atob(url.split(',')[1]), (c) => c.charCodeAt(0));
    // raw pixels for Explorer: "VPX1", width, height, premultiplied BGRA top-down
    const data = g.getImageData(0, 0, size, size).data;
    const px = new Uint8Array(12 + size * size * 4);
    px.set([0x56, 0x50, 0x58, 0x31]);
    new DataView(px.buffer).setUint32(4, size, true);
    new DataView(px.buffer).setUint32(8, size, true);
    for (let i = 0; i < size * size; i++) {
      const a = data[i * 4 + 3];
      px[12 + i * 4] = (data[i * 4 + 2] * a) / 255;
      px[12 + i * 4 + 1] = (data[i * 4 + 1] * a) / 255;
      px[12 + i * 4 + 2] = (data[i * 4] * a) / 255;
      px[12 + i * 4 + 3] = a;
    }
    return { png, px, url };
  }

  // ---------- project files: measures, materials, colours, visibility, moved parts ----------
  private nodePath(o: THREE.Object3D): number[] | null {
    const path: number[] = [];
    let p: THREE.Object3D | null = o;
    while (p && p !== this.model) {
      const parent: THREE.Object3D | null = p.parent;
      if (!parent) return null;
      path.unshift(parent.children.indexOf(p));
      p = parent;
    }
    return p === this.model ? path : null;
  }

  private nodeAt(path: number[]): THREE.Object3D | null {
    let p: THREE.Object3D | null = this.model;
    for (const i of path) {
      p = p?.children[i] ?? null;
      if (!p) return null;
    }
    return p;
  }

  exportState(): ProjectViewState {
    const nodes: ProjectViewState['nodes'] = [];
    this.model?.traverse((o) => {
      if (o.userData.isEdges || !o.userData.kind) return;
      const path = this.nodePath(o);
      if (!path) return;
      const moved = o.userData.origPos && (!o.position.equals(o.userData.origPos) || !o.quaternion.equals(o.userData.origQuat));
      if (o.visible && !o.userData.material && !o.userData.customColor && !moved) return;
      nodes.push({
        path,
        visible: o.visible,
        material: o.userData.material,
        color: o.userData.customColor,
        pos: moved ? o.position.toArray() : undefined,
        quat: moved ? (o.quaternion.toArray() as [number, number, number, number]) : undefined,
      });
    });
    const ent = (e: Entity): ProjectEntity | null => {
      const mesh = this.nodePath(e.mesh);
      if (!mesh) return null;
      const out: ProjectEntity = { kind: e.kind, mesh };
      if (e.vertex !== undefined) out.vertex = e.vertex;
      if (e.local) out.local = e.local.toArray();
      if (e.chain) out.chain = { verts: e.chain.verts.slice(), closed: e.chain.closed };
      if (e.region) out.tri = e.region.tris[0];
      const axes = e.axis || e.centre ? holeAxes(e.mesh.geometry) : [];
      if (e.axis) out.axis = axes.indexOf(e.axis);
      if (e.centre) {
        const ai = axes.findIndex((a) => a.centres.includes(e.centre!));
        out.centre = [ai, ai >= 0 ? axes[ai].centres.indexOf(e.centre) : -1];
      }
      return out;
    };
    const measures = this.done
      .map((m) => ({ picks: m.picks.map(ent), hl: m.hl !== false, origMain: m.origMain ?? null, id: m.id }))
      .filter((m) => m.picks.every((p) => p))
      .map((m) => ({ picks: m.picks as ProjectEntity[], hl: m.hl, origMain: m.origMain, offset: this.labelOffsets.get(`m${m.id}`) }));
    const oriented = this.isOriented() || this.orientUsed.length > 0;
    const orient = oriented ? { pos: this.orient.position.toArray(), quat: this.orient.quaternion.toArray() as [number, number, number, number], used: this.orientUsed.slice() } : undefined;
    return { nodes, measures, orient };
  }

  importState(st: ProjectViewState) {
    if (!this.model) return;
    for (const n of st.nodes ?? []) {
      const o = this.nodeAt(n.path);
      if (!o) continue;
      o.visible = n.visible;
      if (n.material) o.userData.material = n.material;
      if (n.color) o.userData.customColor = n.color;
      if (n.pos && n.quat) {
        if (!o.userData.origPos) {
          o.userData.origPos = o.position.clone();
          o.userData.origQuat = o.quaternion.clone();
        }
        o.position.fromArray(n.pos);
        o.quaternion.fromArray(n.quat);
      }
    }
    this.model.updateMatrixWorld(true);
    const ent = (p: ProjectEntity): Entity | null => {
      const mesh = this.nodeAt(p.mesh) as THREE.Mesh | null;
      if (!mesh || !(mesh as THREE.Mesh).isMesh) return null;
      const e: Entity = { kind: p.kind as EntityKind, mesh };
      if (p.vertex !== undefined) e.vertex = p.vertex;
      if (p.local) e.local = new THREE.Vector3().fromArray(p.local);
      if (p.chain) e.chain = { verts: p.chain.verts.slice(), closed: p.chain.closed };
      if (p.tri !== undefined) {
        const topo = topology(mesh.geometry);
        if (!topo) return null;
        e.region = regionOf(topo, p.tri);
      }
      if (p.axis !== undefined) {
        const ax = holeAxes(mesh.geometry)[p.axis];
        if (!ax) return null;
        e.axis = ax;
      }
      if (p.centre) {
        const ce = holeAxes(mesh.geometry)[p.centre[0]]?.centres[p.centre[1]];
        if (!ce) return null;
        e.centre = ce;
      }
      return e;
    };
    this.done = [];
    for (const m of st.measures ?? []) {
      const picks = m.picks.map(ent);
      if (picks.some((p) => !p)) continue;
      const id = ++this.measureSeq;
      this.done.push({ id, picks: picks as Entity[], hl: m.hl, origMain: m.origMain ?? undefined });
      if (m.offset) this.labelOffsets.set(`m${id}`, m.offset);
    }
    this.undoStack = [];
    this.redoStack = [];
    this.onHistory(false, false);
    this.refreshAppearance();
    this.rebuildMeasures();
    if (this.showAxes) this.refreshAxes();
    if (st.orient) {
      this.orient.position.fromArray(st.orient.pos);
      this.orient.quaternion.fromArray(st.orient.quat);
      this.orientUsed = (st.orient.used ?? []).filter((p) => PLANES.includes(p));
      this.afterOrient(false);
      this.onOrient(this.orientInfo());
    }
    this.onMoved();
    this.dirty = true;
  }

  // ---------- 2D drawings ----------
  /** visible bodies as world triangles (mm), hole circles and the active section plane */
  drawingInput(): {
    bodies: Float32Array[];
    faceIds: (Int32Array | null)[];
    circles: { c: [number, number, number]; n: [number, number, number]; r: number }[];
    section: { n: [number, number, number]; c: number } | null;
  } {
    const bodies: Float32Array[] = [];
    const faceIds: (Int32Array | null)[] = [];
    const circles: { c: [number, number, number]; n: [number, number, number]; r: number }[] = [];
    if (!this.model) return { bodies, faceIds, circles, section: null };
    this.model.updateWorldMatrix(true, true);
    const v = new THREE.Vector3();
    this.model.traverse((o) => {
      const m = o as THREE.Mesh;
      // only the parts on show: hidden and see-through ones stay out of the drawing
      if (!m.isMesh || o.userData.isEdges || o.userData.ghost || !isShown(o)) return;
      const g = m.geometry;
      const pos = g.getAttribute('position');
      if (!pos) return;
      const idx = g.index;
      const n = idx ? idx.count : pos.count;
      const arr = new Float32Array(Math.floor(n / 3) * 9);
      for (let i = 0; i + 2 < n; i += 3)
        for (let k = 0; k < 3; k++) {
          v.fromBufferAttribute(pos, idx ? idx.getX(i + k) : i + k).applyMatrix4(m.matrixWorld);
          arr[(i + k) * 3] = v.x;
          arr[(i + k) * 3 + 1] = v.y;
          arr[(i + k) * 3 + 2] = v.z;
        }
      bodies.push(arr);
      const fo = g.userData.faceOf as Int32Array | undefined;
      faceIds.push(fo && fo.length === Math.floor(n / 3) ? fo : null);
      for (const ax of holeAxes(g))
        for (const ce of ax.centres) {
          const c = ce.c.clone().applyMatrix4(m.matrixWorld);
          const nn = ce.n.clone().transformDirection(m.matrixWorld);
          const u = new THREE.Vector3(1, 0, 0);
          if (Math.abs(u.dot(ce.n)) > 0.9) u.set(0, 1, 0);
          u.addScaledVector(ce.n, -u.dot(ce.n)).normalize();
          const r = c.distanceTo(ce.c.clone().addScaledVector(u, ce.r).applyMatrix4(m.matrixWorld));
          if (ce.span >= 359) circles.push({ c: [c.x, c.y, c.z], n: [nn.x, nn.y, nn.z], r });
        }
    });
    const section = this.clipState.enabled ? { n: [this.clipPlane.normal.x, this.clipPlane.normal.y, this.clipPlane.normal.z] as [number, number, number], c: this.clipPlane.constant } : null;
    return { bodies, faceIds, circles, section };
  }

  // ---------- export ----------
  /** every body (or those of one part) as triangles in model millimetres, with parts where they are now */
  exportBodies(target: THREE.Object3D | null, onlyVisible: boolean, skipGhost = false): { name: string; positions: Float32Array }[] {
    const root = target ?? this.model;
    if (!root) return [];
    const inv = new THREE.Matrix4().copy(this.container.matrixWorld).invert();
    const out: { name: string; positions: Float32Array }[] = [];
    const v = new THREE.Vector3();
    root.updateWorldMatrix(true, true);
    root.traverse((o) => {
      const m = o as THREE.Mesh;
      if (!m.isMesh || o.userData.isEdges) return;
      if (onlyVisible && !isShown(o)) return;
      if (skipGhost && o.userData.ghost) return;
      const g = m.geometry;
      const pos = g.getAttribute('position');
      if (!pos) return;
      const mat = new THREE.Matrix4().multiplyMatrices(inv, m.matrixWorld);
      const idx = g.index;
      const n = idx ? idx.count : pos.count;
      const arr = new Float32Array(Math.floor(n / 3) * 9);
      for (let i = 0; i + 2 < n; i += 3)
        for (let k = 0; k < 3; k++) {
          v.fromBufferAttribute(pos, idx ? idx.getX(i + k) : i + k).applyMatrix4(mat);
          arr[(i + k) * 3] = v.x;
          arr[(i + k) * 3 + 1] = v.y;
          arr[(i + k) * 3 + 2] = v.z;
        }
      // name: the part the body belongs to
      let p: THREE.Object3D | null = o;
      let name = o.name;
      while (p && p !== this.model) {
        if (p.userData.kind === 'part') {
          name = p.name;
          break;
        }
        p = p.parent;
      }
      out.push({ name: name || 'Corpo', positions: arr });
    });
    return out;
  }

  // ---------- undo / redo ----------
  private snapshot(): Snapshot {
    const vis = new Map<THREE.Object3D, boolean>();
    const xf = new Map<THREE.Object3D, { p: THREE.Vector3; q: THREE.Quaternion }>();
    this.model?.traverse((o) => {
      if (o.userData.isEdges) return;
      if (o.userData.kind) vis.set(o, o.visible);
      if (o.userData.origPos) xf.set(o, { p: o.position.clone(), q: o.quaternion.clone() });
    });
    const mats = new Map<THREE.Object3D, AssignedMaterial | undefined>();
    const colors = new Map<THREE.Object3D, string | undefined>();
    this.model?.traverse((o) => {
      if (o.userData.kind && !o.userData.isEdges) {
        mats.set(o, o.userData.material);
        colors.set(o, o.userData.customColor);
      }
    });
    return { done: this.done.slice(), vis, xf, mats, colors, orient: { p: this.orient.position.clone(), q: this.orient.quaternion.clone(), used: this.orientUsed.slice() } };
  }

  /** remember the state before a change so it can be undone */
  private record() {
    if (!this.model) return;
    this.undoStack.push(this.snapshot());
    if (this.undoStack.length > 100) this.undoStack.shift();
    this.redoStack = [];
    this.onHistory(true, false);
  }

  private restore(st: Snapshot) {
    this.done = st.done.slice();
    this.picks = [];
    for (const [o, v] of st.vis) o.visible = v;
    for (const [o, m] of st.mats) {
      if (m) o.userData.material = m;
      else delete o.userData.material;
    }
    for (const [o, c] of st.colors) {
      if (c) o.userData.customColor = c;
      else delete o.userData.customColor;
    }
    this.refreshAppearance();
    for (const [o, t] of st.xf) {
      o.position.copy(t.p);
      o.quaternion.copy(t.q);
    }
    const o = st.orient;
    const placed = !this.orient.position.equals(o.p) || !this.orient.quaternion.equals(o.q);
    const faces = this.orientUsed.join() !== o.used.join();
    this.orient.position.copy(o.p);
    this.orient.quaternion.copy(o.q);
    this.orientUsed = o.used.slice();
    this.orient.updateMatrixWorld(true);
    if (this.moveTarget) this.attachMove(this.moveTarget);
    this.rebuildMeasures();
    if (this.showAxes) this.refreshAxes();
    if (placed) this.afterOrient(false);
    if (placed || faces) this.onOrient(this.orientInfo());
    this.onMoved();
    this.onHistory(this.undoStack.length > 0, this.redoStack.length > 0);
    this.dirty = true;
  }

  undo() {
    const st = this.undoStack.pop();
    if (!st) return false;
    this.redoStack.push(this.snapshot());
    this.restore(st);
    return true;
  }

  redo() {
    const st = this.redoStack.pop();
    if (!st) return false;
    this.undoStack.push(this.snapshot());
    this.restore(st);
    return true;
  }

  /** world point → model coordinates (mm) */
  toModel(p: THREE.Vector3) {
    if (!this.model) return p.clone();
    // undo the up-axis rotation only, keep millimetres
    const inv = new THREE.Matrix4().copy(this.container.matrixWorld).invert();
    return p.clone().applyMatrix4(inv);
  }

  // ---------- statistics ----------
  stats(obj?: THREE.Object3D | null): ModelStats {
    const target = obj ?? this.model;
    let triangles = 0;
    let meshes = 0;
    let parts = 0;
    let area = 0;
    let volume = 0;
    let skipped = false;
    const box = new THREE.Box3();
    const inv = new THREE.Matrix4().copy(this.container.matrixWorld).invert();
    const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3();
    const ab = new THREE.Vector3(), ac = new THREE.Vector3();
    target?.updateWorldMatrix(true, true);
    target?.traverse((o) => {
      if (o.userData.kind === 'part') parts++;
      const m = o as THREE.Mesh;
      if (!m.isMesh || o.userData.isEdges) return;
      meshes++;
      const g = m.geometry;
      const pos = g.getAttribute('position');
      if (!pos) return;
      const mat = new THREE.Matrix4().multiplyMatrices(inv, m.matrixWorld);
      const idx = g.index;
      const n = idx ? idx.count : pos.count;
      triangles += Math.floor(n / 3);
      const gb = (g.boundingBox ?? (g.computeBoundingBox(), g.boundingBox!)).clone().applyMatrix4(mat);
      box.union(gb);
      if (n > 60_000_000) {
        skipped = true;
        return;
      }
      for (let i = 0; i + 2 < n; i += 3) {
        const i0 = idx ? idx.getX(i) : i, i1 = idx ? idx.getX(i + 1) : i + 1, i2 = idx ? idx.getX(i + 2) : i + 2;
        a.fromBufferAttribute(pos, i0).applyMatrix4(mat);
        b.fromBufferAttribute(pos, i1).applyMatrix4(mat);
        c.fromBufferAttribute(pos, i2).applyMatrix4(mat);
        ab.subVectors(b, a);
        ac.subVectors(c, a);
        area += ab.cross(ac).length() / 2;
        volume += a.dot(b.clone().cross(c)) / 6;
      }
    });
    return { triangles, meshes, parts, size: box.isEmpty() ? new THREE.Vector3() : box.getSize(new THREE.Vector3()), area: skipped ? null : area, volume: !skipped && Math.abs(volume) > 1e-9 ? Math.abs(volume) : null };
  }

  private printMode = false;

  // ---------- 1:1 graduated square (scale check) ----------
  private ruler: THREE.Group | null = null;
  private rulerLabels: { el: HTMLDivElement; at: THREE.Vector3 }[] = [];

  /** an L-shaped graduated square in millimetres along the model's X and Y (and Z) edges */
  setRuler(on: boolean) {
    if (this.ruler) {
      this.ruler.removeFromParent();
      this.ruler = null;
    }
    for (const l of this.rulerLabels) l.el.remove();
    this.rulerLabels = [];
    if (on && this.model) {
      const inv = new THREE.Matrix4().copy(this.container.matrixWorld).invert();
      const box = this.worldBox().applyMatrix4(inv); // model coordinates (mm)
      const size = box.getSize(new THREE.Vector3());
      const span = Math.max(size.x, size.y, size.z);
      // tick spacing: 1 mm on small parts, otherwise 10 / 100 mm
      const minor = span <= 120 ? 1 : span <= 1200 ? 10 : 100;
      const major = minor * 10;
      const mid = minor * 5;
      const len = (n: number) => Math.ceil(n / major) * major + major;
      const o = box.min.clone().add(new THREE.Vector3(-minor * 3, -minor * 3, 0));
      const tick = (n: number) => (n % major === 0 ? minor * 3 : n % mid === 0 ? minor * 2 : minor * 1.2);
      const pts: number[] = [];
      const g = new THREE.Group();
      const axes: [THREE.Vector3, THREE.Vector3, number, string][] = [
        [new THREE.Vector3(1, 0, 0), new THREE.Vector3(0, -1, 0), len(size.x + minor * 3), 'X'],
        [new THREE.Vector3(0, 1, 0), new THREE.Vector3(-1, 0, 0), len(size.y + minor * 3), 'Y'],
        [new THREE.Vector3(0, 0, 1), new THREE.Vector3(-1, -1, 0).normalize(), len(size.z), 'Z'],
      ];
      for (const [dir, side, L, name] of axes) {
        if (name === 'Z' && size.z < minor) continue;
        const end = o.clone().addScaledVector(dir, L);
        pts.push(o.x, o.y, o.z, end.x, end.y, end.z);
        for (let n = 0; n <= L + 1e-9; n += minor) {
          const a = o.clone().addScaledVector(dir, n);
          const b = a.clone().addScaledVector(side, tick(n));
          pts.push(a.x, a.y, a.z, b.x, b.y, b.z);
          if (n % major === 0 && n > 0) {
            const el = document.createElement('div');
            el.className = 'ruler-label';
            el.textContent = `${n}`;
            this.labelLayer.appendChild(el);
            this.rulerLabels.push({ el, at: a.clone().addScaledVector(side, tick(n) * 2) });
          }
        }
        const el = document.createElement('div');
        el.className = 'ruler-label axis';
        el.textContent = `${name} mm`;
        this.labelLayer.appendChild(el);
        this.rulerLabels.push({ el, at: end.clone().addScaledVector(dir, minor * 3) });
      }
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3));
      const lines = new THREE.LineSegments(geo, new THREE.LineBasicMaterial({ color: 0xffd23f, depthTest: false, transparent: true }));
      lines.renderOrder = 990;
      g.add(lines);
      // ruler points are in model mm: place it in the container, which only turns the axes
      this.ruler = g;
      this.container.add(g);
      // labels are positioned in world coordinates
      for (const l of this.rulerLabels) l.at.applyMatrix4(this.container.matrixWorld);
    }
    this.dirty = true;
  }

  private placeRulerLabels() {
    for (const l of this.rulerLabels) {
      const s = this.toScreen(l.at);
      l.el.style.display = s.behind ? 'none' : 'block';
      l.el.style.left = `${s.x}px`;
      l.el.style.top = `${s.y}px`;
    }
  }

  /** picture of the view, with the stage background (or plain white, for printing) and the measure labels drawn in */
  screenshot(opts: { white?: boolean } = {}): string {
    this.dirty = true;
    this.printMode = !!opts.white;
    this.render();
    this.printMode = false;
    const src = this.renderer.domElement;
    const out = document.createElement('canvas');
    out.width = src.width;
    out.height = src.height;
    const g = out.getContext('2d')!;
    const k = src.width / Math.max(1, this.host.clientWidth);
    const css = getComputedStyle(document.documentElement);
    const top = css.getPropertyValue('--stage-top').trim() || '#3a4654';
    const bottom = css.getPropertyValue('--stage-bottom').trim() || '#12171d';
    const grad = g.createRadialGradient(out.width / 2, 0, 0, out.width / 2, 0, Math.max(out.width, out.height) * 0.9);
    grad.addColorStop(0, top);
    grad.addColorStop(1, bottom);
    g.fillStyle = opts.white ? '#ffffff' : grad;
    g.fillRect(0, 0, out.width, out.height);
    g.drawImage(src, 0, 0);
    const host = this.host.getBoundingClientRect();
    g.strokeStyle = opts.white ? 'rgba(40,40,40,0.85)' : 'rgba(255,255,255,0.85)';
    g.lineWidth = 1.5 * k;
    g.setLineDash([5 * k, 4 * k]);
    for (const l of this.labels) {
      if (!l.line) continue;
      g.beginPath();
      g.moveTo(+l.line.getAttribute('x1')! * k, +l.line.getAttribute('y1')! * k);
      g.lineTo(+l.line.getAttribute('x2')! * k, +l.line.getAttribute('y2')! * k);
      g.stroke();
    }
    g.setLineDash([]);
    for (const el of Array.from(this.labelLayer.children) as HTMLElement[]) {
      if (el.style.display === 'none' || !el.textContent) continue;
      if (opts.white && el.classList.contains('gizmo-label')) continue;
      const r = el.getBoundingClientRect();
      if (!r.width) continue;
      const cs = getComputedStyle(el);
      const x = (r.left - host.left) * k, y = (r.top - host.top) * k, w = r.width * k, h = r.height * k;
      const bg = cs.backgroundColor;
      if (bg && bg !== 'transparent' && !bg.endsWith(', 0)')) {
        g.fillStyle = bg;
        g.beginPath();
        g.roundRect(x, y, w, h, 6 * k);
        g.fill();
      }
      g.fillStyle = cs.color;
      g.font = `${cs.fontWeight} ${parseFloat(cs.fontSize) * k}px ${cs.fontFamily}`;
      g.textAlign = 'center';
      g.textBaseline = 'middle';
      g.fillText(el.textContent, x + w / 2, y + h / 2 + k * 0.5);
    }
    return out.toDataURL('image/png');
  }
}

/** free the graphics memory of an object and everything inside it */
function disposeTree(o: THREE.Object3D) {
  o.traverse((n) => {
    const m = n as THREE.Mesh;
    m.geometry?.dispose();
    const mats = m.material ? (Array.isArray(m.material) ? m.material : [m.material]) : [];
    mats.forEach((x) => x.dispose());
  });
}

/** empty an overlay group, freeing what it held (measure lines, markers, arrows are rebuilt often) */
function clearGroup(g: THREE.Group) {
  for (const c of g.children) disposeTree(c);
  g.clear();
}

function isShown(o: THREE.Object3D) {
  let p: THREE.Object3D | null = o;
  while (p) {
    if (!p.visible) return false;
    p = p.parent;
  }
  return true;
}

const fmtCache = new Map<number, Intl.NumberFormat>();
function fx(v: number, d: number) {
  let f = fmtCache.get(d);
  if (!f) {
    f = new Intl.NumberFormat('it-IT', { minimumFractionDigits: d, maximumFractionDigits: d });
    fmtCache.set(d, f);
  }
  return f.format(v);
}

function entityLabel(w: WorldEntity) {
  if (w.kind === 'vertex') return 'Vertice';
  if (w.kind === 'point') return 'Punto sulla superficie';
  if (w.kind === 'centre') return w.arc ? `Centro Ø ${fmtLen(w.arc.r * 2)}` : 'Centro';
  if (w.kind === 'axis') return `Asse Ø ${fmtLen((w.radius ?? 0) * 2)}`;
  if (w.kind === 'edge') return w.arc ? `Spigolo circolare Ø ${fmtLen(w.arc.r * 2)}` : w.line ? `Spigolo rettilineo ${fmtLen(w.length!)}` : `Spigolo curvo ${fmtLen(w.length!)}`;
  return w.plane ? 'Faccia piana' : 'Faccia curva';
}

export function fmtLen(mm: number) {
  const a = Math.abs(mm);
  if (a >= 10000) return `${fx(mm / 1000, 2)} m`;
  if (a >= 100) return `${fx(mm, 1)} mm`;
  if (a >= 1) return `${fx(mm, 2)} mm`;
  return `${fx(mm, 3)} mm`;
}
