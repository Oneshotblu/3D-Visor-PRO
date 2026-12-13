import { useState } from 'react';
import type * as THREE from 'three';
import { IconAssembly, IconBody, IconChevron, IconEye, IconEyeOff, IconMissing, IconPart, IconFocus } from './Icons';

interface Props {
  root: THREE.Object3D;
  selected: THREE.Object3D | null;
  browse?: boolean; // selection made with the arrow keys
  version: number; // bump to re-render after visibility changes
  expanded: Set<string>; // open nodes (uuid)
  onExpand: (o: THREE.Object3D, open: boolean) => void;
  onSelect: (o: THREE.Object3D) => void;
  onToggle: (o: THREE.Object3D, visible: boolean) => void;
  onIsolate: (o: THREE.Object3D) => void;
  onFocus: (o: THREE.Object3D) => void;
}

function treeChildren(o: THREE.Object3D) {
  return o.children.filter((c) => c.userData.kind && !c.userData.isEdges);
}

/** the rows shown under a node (a lone body that only repeats its part's name is left out) */
export function treeKids(node: THREE.Object3D): THREE.Object3D[] {
  const k = treeChildren(node);
  if (k.length === 1 && k[0].userData.kind === 'body' && treeChildren(k[0]).length === 0 && node.userData.kind === 'part') return [];
  return k;
}

/** the nodes open at the start: the first two levels */
export function initialExpanded(root: THREE.Object3D): Set<string> {
  const s = new Set<string>();
  const walk = (n: THREE.Object3D, depth: number) => {
    if (depth >= 2) return;
    s.add(n.uuid);
    for (const k of treeKids(n)) walk(k, depth + 1);
  };
  walk(root, 0);
  return s;
}

/** the rows visible in the tree, top to bottom */
export function visibleRows(root: THREE.Object3D, expanded: Set<string>): THREE.Object3D[] {
  const out: THREE.Object3D[] = [];
  const walk = (n: THREE.Object3D) => {
    out.push(n);
    if (expanded.has(n.uuid)) for (const k of treeKids(n)) walk(k);
  };
  walk(root);
  return out;
}

function KindIcon({ o }: { o: THREE.Object3D }) {
  const k = o.userData.kind;
  if (k === 'assembly')
    return (
      <span className="ti ti-asm">
        <IconAssembly size={15} />
      </span>
    );
  if (k === 'missing')
    return (
      <span className="ti ti-miss">
        <IconMissing size={15} />
      </span>
    );
  if (k === 'body')
    return (
      <span className="ti ti-body">
        <IconBody size={15} />
      </span>
    );
  return (
    <span className="ti ti-part">
      <IconPart size={15} />
    </span>
  );
}

function Row(props: Props & { node: THREE.Object3D; depth: number; filter: string }) {
  const { node, depth, filter } = props;
  const kids = treeKids(node);
  const open = props.expanded.has(node.uuid);
  const matches = (o: THREE.Object3D): boolean => !filter || o.name.toLowerCase().includes(filter) || treeChildren(o).some(matches);
  if (!matches(node)) return null;
  const isSel = props.selected === node;
  const visible = node.visible;
  return (
    <>
      <div
        className={`tree-row${isSel ? ' sel' : ''}${isSel && props.browse ? ' browse' : ''}${visible ? '' : ' hidden'}`}
        style={{ paddingLeft: 6 + depth * 14 }}
        onClick={() => props.onSelect(node)}
        onDoubleClick={() => props.onFocus(node)}
        title={node.name}
      >
        <button
          className={`twisty${kids.length ? '' : ' none'}${open || filter ? ' open' : ''}`}
          onClick={(e) => {
            e.stopPropagation();
            props.onExpand(node, !open);
          }}
          tabIndex={-1}
        >
          {kids.length ? <IconChevron size={13} /> : null}
        </button>
        <KindIcon o={node} />
        <span className="tree-name">{node.name || 'Senza nome'}</span>
        <span className="tree-actions">
          <button
            className="mini"
            title="Mostra solo questo"
            onClick={(e) => {
              e.stopPropagation();
              props.onIsolate(node);
            }}
          >
            <IconFocus size={14} />
          </button>
          <button
            className="mini"
            title={visible ? 'Nascondi' : 'Mostra'}
            onClick={(e) => {
              e.stopPropagation();
              props.onToggle(node, !visible);
            }}
          >
            {visible ? <IconEye size={14} /> : <IconEyeOff size={14} />}
          </button>
        </span>
      </div>
      {(open || filter) && kids.map((k) => <Row key={k.uuid} {...props} node={k} depth={depth + 1} />)}
    </>
  );
}

export function ModelTree(props: Props) {
  const [filter, setFilter] = useState('');
  const f = filter.trim().toLowerCase();
  return (
    <div className="tree">
      <input className="tree-filter" placeholder="Cerca nell’albero…" value={filter} onChange={(e) => setFilter(e.target.value)} />
      <div className="tree-scroll">
        <Row {...props} node={props.root} depth={0} filter={f} />
      </div>
      <div className="muted small tree-hint">↑ ↓ scorrono le righe · → apre · ← chiude</div>
    </div>
  );
}
