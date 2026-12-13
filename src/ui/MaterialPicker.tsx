import { useEffect, useState } from 'react';
import { MATERIALS, MATERIAL_GROUPS, fmtWeight, lookOf, type AssignedMaterial } from '../materials';
import type { WeightInfo } from '../viewer/Viewer';

interface Props {
  own: AssignedMaterial | null; // set on this object
  inherited: AssignedMaterial | null; // coming from the assembly above
  weight: WeightInfo;
  onChange: (m: AssignedMaterial | null) => void;
  label?: string;
  showLooks: boolean;
  onShowLooks: (v: boolean) => void;
}

const nf = new Intl.NumberFormat('it-IT', { maximumFractionDigits: 3 });

function fmtVolume(mm3: number) {
  if (mm3 >= 1e6) return `${nf.format(mm3 / 1e6)} dm³`;
  if (mm3 >= 1000) return `${nf.format(mm3 / 1000)} cm³`;
  return `${nf.format(mm3)} mm³`;
}

export function MaterialPicker({ own, inherited, weight, onChange, label = 'Materiale', showLooks, onShowLooks }: Props) {
  const current = own ?? inherited;
  const [custom, setCustom] = useState(own?.id === 'custom' ? String(own.density).replace('.', ',') : '');
  useEffect(() => {
    if (own?.id === 'custom') setCustom(String(own.density).replace('.', ','));
  }, [own]);
  const value = own ? own.id : '';
  const applyCustom = (txt: string) => {
    setCustom(txt);
    const d = parseFloat(txt.replace(',', '.'));
    if (d > 0 && d < 30) onChange({ id: 'custom', name: `Densità ${nf.format(d)} g/cm³`, density: d });
  };
  const partial = weight.withMaterial > 0 && weight.without > 0;
  return (
    <div className="mat">
      <label className="mat-label">{label}</label>
      <select
        value={value}
        onChange={(e) => {
          const id = e.target.value;
          if (!id) onChange(null);
          else if (id === 'custom') applyCustom(custom || (current ? String(current.density).replace('.', ',') : '1'));
          else {
            const m = MATERIALS.find((x) => x.id === id)!;
            onChange({ id: m.id, name: m.name, density: m.density });
          }
        }}
      >
        <option value="">{inherited && !own ? `Come l’assieme (${inherited.name})` : '— Nessun materiale —'}</option>
        {MATERIAL_GROUPS.map((g) => (
          <optgroup key={g} label={g}>
            {MATERIALS.filter((m) => m.group === g).map((m) => (
              <option key={m.id} value={m.id}>
                {m.name} · {nf.format(m.density)} g/cm³
              </option>
            ))}
          </optgroup>
        ))}
        <optgroup label="Altro">
          <option value="custom">Densità personalizzata…</option>
        </optgroup>
      </select>
      <label className="check mat-look">
        <input type="checkbox" checked={showLooks} onChange={(e) => onShowLooks(e.target.checked)} />
        Mostra l’aspetto del materiale (colore, lucentezza, trasparenza)
        {current && showLooks && <span className="look-dot" style={{ background: lookOf(current.id).color }} />}
      </label>
      {value === 'custom' && (
        <div className="row mat-custom">
          <input inputMode="decimal" value={custom} onChange={(e) => applyCustom(e.target.value)} placeholder="es. 7,85" />
          <span className="muted small">g/cm³</span>
        </div>
      )}
      <dl className="mat-result">
        <dt>Volume</dt>
        <dd>{fmtVolume(weight.volume)}</dd>
        <dt>Peso</dt>
        <dd className="weight">{weight.withMaterial ? `${partial ? '≥ ' : '≈ '}${fmtWeight(weight.grams)}` : '—'}</dd>
      </dl>
      {weight.withMaterial === 0 && <p className="muted small">Scegli un materiale per calcolare il peso del pezzo pieno.</p>}
      {partial && (
        <p className="muted small">
          {weight.without === 1 ? '1 corpo non ha' : `${weight.without} corpi non hanno`} un materiale: non {weight.without === 1 ? 'è' : 'sono'} contat{weight.without === 1 ? 'o' : 'i'} nel peso.
        </p>
      )}
      {weight.open > 0 && <p className="warn-text small">Alcune superfici non sono chiuse: volume e peso sono indicativi.</p>}
      {weight.materials.length > 1 && <p className="muted small">Materiali: {weight.materials.join(', ')}</p>}
    </div>
  );
}
