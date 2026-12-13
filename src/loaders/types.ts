import type * as THREE from 'three';

export interface SourceFile {
  name: string;
  path?: string; // full path on disk (desktop app only)
  data: Uint8Array;
  /** Read another file next to this one (assemblies that reference parts). */
  readRelated?: (pathOrName: string) => Promise<{ name: string; path?: string; data: Uint8Array } | null>;
}

export interface LoadedModel {
  root: THREE.Object3D; // millimetres, Z-up or Y-up handled by `upAxis`
  format: string;
  units: string;
  upAxis: 'y' | 'z';
  meta: Record<string, string>;
  warnings: string[];
  preview?: string; // object URL of an embedded preview picture
  notice?: string; // shown instead of / on top of the 3D view when there is nothing to show
  exactStep?: Uint8Array; // the original (exact) STEP data, when the model came from one
  source3mf?: Uint8Array; // the original 3MF file, for a cleaned 3MF export
}

export type NodeKind = 'assembly' | 'part' | 'body' | 'missing' | 'group';

export interface Progress {
  (text: string): void;
}
