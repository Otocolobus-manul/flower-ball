import { useState, type ReactNode } from 'react';

interface NumberFieldProps {
  readonly label: string;
  readonly value: number;
  readonly min: number;
  readonly max: number;
  readonly step: number;
  readonly unit?: string;
  readonly hint?: string;
  readonly disabled?: boolean;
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

/**
 * 输入框用 `type="text"` 而不是 `type="number"`。
 *
 * `type="number"` 上**打不进负号**：Chrome 在缓冲区还是 `-`（一个不完整的数）时
 * 把 `e.target.value` 报成空串，于是 `Number("") === 0` 是个有限数、被当成一次真实输入
 * 提交下去，受控组件立刻用 0 重渲染，把浏览器缓冲区里那个 `-` 抹掉——
 * 光标永远停在 0 上。清空输入框会掉进同一个坑（也读成 0）。
 * 「径向偏移」要调到负数（`−锚点半径` 才是单元平面过球心）才暴露出这件事。
 *
 * 用 `text` + 一份**草稿字符串**：编辑期间显示用户实际敲的内容，
 * 只有解析成有限数时才向上提交，失焦后回到规范显示。
 * 于是 `-`、`-0.`、空串这些中间态都能存在，而它们一个都不会被当成一次输入。
 * 代价是没有原生上下箭头——旁边就是滑块，够用。
 */
export function NumberField(props: NumberFieldProps): JSX.Element {
  const { label, value, min, max, step, unit, hint, disabled, onChange } = props;
  const [draft, setDraft] = useState<string | null>(null);
  return (
    <label className={disabled ? 'field disabled' : 'field'}>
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
        disabled={disabled}
        onChange={(e) => onChange(Number(e.target.value))}
      />
      <input
        className="field-number"
        type="text"
        inputMode="decimal"
        value={draft ?? String(value)}
        disabled={disabled}
        onChange={(e) => {
          const raw = e.target.value;
          setDraft(raw);
          if (raw.trim() === '') return;
          const next = Number(raw);
          if (Number.isFinite(next)) onChange(next);
        }}
        onBlur={() => setDraft(null)}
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
