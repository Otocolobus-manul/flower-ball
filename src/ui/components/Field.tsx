import type { ReactNode } from 'react';

interface NumberFieldProps {
  readonly label: string;
  readonly value: number;
  readonly min: number;
  readonly max: number;
  readonly step: number;
  readonly unit?: string;
  readonly hint?: string;
  readonly onChange: (value: number) => void;
}

/**
 * 只截显示，不动数据：形状搜索给出的相位与径向偏移必须保持精确
 * （过心折叠依赖精确值），但 52.22133184820165 这种读数没有意义。
 * 小数位数跟着步长走，够分辨一步即可。
 */
function display(value: number, step: number): string {
  if (!Number.isFinite(value)) return String(value);
  const digits = step >= 1 ? 0 : step >= 0.1 ? 1 : 2;
  return value.toFixed(digits).replace(/\.0+$/, '');
}

export function NumberField(props: NumberFieldProps): JSX.Element {
  const { label, value, min, max, step, unit, hint, onChange } = props;
  return (
    <label className="field">
      <span className="field-label">
        {label}
        <em>{display(value, step)}{unit ? ` ${unit}` : ''}</em>
      </span>
      <input
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        onChange={(e) => onChange(Number(e.target.value))}
      />
      <input
        className="field-number"
        type="number"
        min={min}
        max={max}
        step={step}
        value={value}
        onChange={(e) => {
          const next = Number(e.target.value);
          if (Number.isFinite(next)) onChange(next);
        }}
      />
      {hint && <small>{hint}</small>}
    </label>
  );
}

interface SelectFieldProps<T extends string | number> {
  readonly label: string;
  readonly value: T;
  readonly options: readonly { value: T; label: string }[];
  readonly onChange: (value: T) => void;
  readonly hint?: string;
}

export function SelectField<T extends string | number>(props: SelectFieldProps<T>): JSX.Element {
  const { label, value, options, onChange, hint } = props;
  return (
    <label className="field">
      <span className="field-label">{label}</span>
      <select
        value={String(value)}
        onChange={(e) => {
          const option = options.find((o) => String(o.value) === e.target.value);
          if (option) onChange(option.value);
        }}
      >
        {options.map((o) => (
          <option key={String(o.value)} value={String(o.value)}>{o.label}</option>
        ))}
      </select>
      {hint && <small>{hint}</small>}
    </label>
  );
}

export function Section(props: { title: string; children: ReactNode; note?: string }): JSX.Element {
  return (
    <section className="panel-section">
      <h3>{props.title}</h3>
      {props.note && <p className="section-note">{props.note}</p>}
      {props.children}
    </section>
  );
}
