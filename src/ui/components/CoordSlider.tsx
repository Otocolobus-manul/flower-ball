import { useEffect, useRef, useState } from 'react';
import { isSkeletonPath, type PaperBallDocument } from '../../domain/types.ts';
import { scaleFrameToEdgeLength } from '../../kernel/stripFrame.ts';
import {
  LEGALITY_LABEL, scanAxis,
  type CoordAxis, type LegalitySample,
} from '../../generator/legality.ts';

/**
 * 带**合法带**的坐标滑块（06-form-space.md §2 / §5）。
 *
 * 滑轨底下那条带是沿这一根轴扫出来的：每一格一个采样点，颜色说它合不合法，
 * 高度说它有多好折（间距比）。没有它的话，界面把参数域呈现成一条处处一样的滑轨，
 * 而实际上可行集是很薄的一层——用户只能靠拖到哪儿算哪儿。
 *
 * ### 为什么要分片跑
 *
 * 一个采样点要 4–12 ms（`sampleCenterlines` + lk），48 个点就是 0.2–0.6 s。
 * 一次算完会让整个界面卡住那么久，而且是在**每次改参数之后**。
 * 所以扫描走生成器，每帧消费一小段、逐步填色：先出来的格子先显示，
 * 拖动期间随时可以被下一次扫描取消。
 */

/** 每帧最多算几个点。太大就会掉帧，太小则带填得肉眼可见地慢 */
const SAMPLES_PER_FRAME = 4;

interface CoordSliderProps {
  readonly label: string;
  readonly unit?: string;
  readonly value: number;
  readonly min: number;
  readonly max: number;
  readonly step: number;
  readonly digits: number;
  readonly hint?: string;
  /** 派生读数：毫米值等，显示在标签右侧的括号里 */
  readonly derived?: string;
  readonly doc: PaperBallDocument;
  readonly placementIndex: number;
  readonly layerIndex: number;
  readonly axis: CoordAxis;
  readonly onChange: (value: number) => void;
}

export function CoordSlider(props: CoordSliderProps): JSX.Element {
  const {
    label, unit, value, min, max, step, digits, hint, derived,
    doc, placementIndex, layerIndex, axis, onChange,
  } = props;
  const samples = useLegalityScan(doc, placementIndex, layerIndex, axis, [min, max]);
  const [draft, setDraft] = useState<string | null>(null);

  return (
    <label className="field coord-field">
      <span className="field-label">
        {label}
        <em>
          {value.toFixed(digits)}{unit ? ` ${unit}` : ''}
          {derived && <small className="derived">{derived}</small>}
        </em>
      </span>
      <LegalityBand samples={samples} min={min} max={max} value={value} />
      <BandSummary samples={samples} value={value} digits={digits} onJump={onChange} />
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
        type="text"
        inputMode="decimal"
        value={draft ?? String(value)}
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

function LegalityBand(props: {
  samples: readonly LegalitySample[];
  min: number;
  max: number;
  value: number;
}): JSX.Element {
  const { samples, min, max, value } = props;
  // 高度按本次扫描里最好的那个合法点归一化：带是用来在**这一根轴上**比好坏的，
  // 拿一个全局常数当基准会让大多数结构的带整条贴底
  const best = samples.reduce((m, s) => (s.reason === null ? Math.max(m, s.gapRatio) : m), 0);
  const cursor = max > min ? ((value - min) / (max - min)) * 100 : 0;
  return (
    <div className="legality-band" role="presentation">
      {samples.map((s, i) => (
        <span
          key={i}
          className={`legality-cell ${s.reason ?? 'legal'}`}
          style={s.reason === null && best > 0
            ? { height: `${Math.max(12, (s.gapRatio / best) * 100)}%` }
            : undefined}
          title={s.reason
            ? `${s.value.toFixed(3)}：${LEGALITY_LABEL[s.reason]}`
            : `${s.value.toFixed(3)}：间距比 ${s.gapRatio.toFixed(4)}`}
        />
      ))}
      <span className="legality-cursor" style={{ left: `${cursor}%` }} />
    </div>
  );
}

/**
 * 带下面那一行字：当前点合不合法、这根轴上最好的合法点在哪里。
 *
 * 「跳过去」按钮是这条带唯一的**可操作**出口。只有带的话它仍然只是个仪表——
 * 用户看得见可行区在哪儿，还是得手拖过去，而最好的那一格往往只有一两个像素宽。
 * 注意它跳的是**这一根轴上**的最优，不是全局最优：另外两根轴不动。
 */
function BandSummary(props: {
  samples: readonly LegalitySample[];
  value: number;
  digits: number;
  onJump: (value: number) => void;
}): JSX.Element | null {
  const { samples, value, digits, onJump } = props;
  if (samples.length === 0) return <small>扫描中…</small>;

  const legal = samples.filter((s) => s.reason === null);
  // 当前点落在哪一格：带是离散采样，取最近的一格代表它
  const here = samples.reduce(
    (best, s) => (Math.abs(s.value - value) < Math.abs(best.value - value) ? s : best),
    samples[0],
  );
  if (legal.length === 0) {
    return <small className="band-summary bad">{`这根轴上没有合法点：${LEGALITY_LABEL[here.reason ?? 'orbit']}`}</small>;
  }
  const best = legal.reduce((a, b) => (b.gapRatio > a.gapRatio ? b : a));
  const atBest = Math.abs(best.value - value) < 1e-9;
  return (
    <small className="band-summary">
      {here.reason
        ? <span className="bad">{`当前不合法：${LEGALITY_LABEL[here.reason]}`}</span>
        : <span className="ok">{`当前合法，间距比 ${here.gapRatio.toFixed(4)}`}</span>}
      {!atBest && (
        <button
          type="button"
          className="ghost"
          onClick={(e) => { e.preventDefault(); onJump(best.value); }}
        >
          {`跳到本轴最好处 ${best.value.toFixed(digits)}（${best.gapRatio.toFixed(4)}）`}
        </button>
      )}
    </small>
  );
}

/**
 * 分片跑扫描。依赖变了就取消上一次——拖动时每一步都会重来，
 * 不取消的话几十个扫描会叠在一起把主线程占满。
 */
function useLegalityScan(
  doc: PaperBallDocument,
  placementIndex: number,
  layerIndex: number,
  axis: CoordAxis,
  range: readonly [number, number],
): readonly LegalitySample[] {
  const [samples, setSamples] = useState<LegalitySample[]>([]);
  const cancelled = useRef(false);
  // 只在**结构**变化时重扫，不跟着被拖的那一根轴的值变：
  // 沿这根轴扫出来的带与当前值无关，跟着它重扫等于每拖一格重算一整条带。
  const signature = scanSignature(doc, placementIndex, layerIndex, axis);

  useEffect(() => {
    cancelled.current = false;
    const collected: LegalitySample[] = [];
    const iterator = scanAxis(doc, placementIndex, layerIndex, axis, range);
    let handle = 0;
    const step = (): void => {
      if (cancelled.current) return;
      for (let i = 0; i < SAMPLES_PER_FRAME; i++) {
        const next = iterator.next();
        if (next.done) { setSamples([...collected]); return; }
        collected.push(next.value);
      }
      setSamples([...collected]);
      handle = requestAnimationFrame(step);
    };
    handle = requestAnimationFrame(step);
    return () => { cancelled.current = true; cancelAnimationFrame(handle); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [signature, range[0], range[1]]);

  return samples;
}

/**
 * 什么变了才需要重扫。**故意不含被扫的那根轴的当前值**——
 * 沿一根轴扫出来的带与你此刻停在哪一格无关，含进去会让每拖一格就重算一整条带。
 * 其余两根轴、单元形状、母体半径、锚点域、层数都会改变带的形状，必须含进来。
 */
function scanSignature(
  doc: PaperBallDocument,
  placementIndex: number,
  layerIndex: number,
  axis: CoordAxis,
): string {
  const placement = doc.placements[placementIndex];
  const layer = placement?.layers[layerIndex];
  const unit = doc.units.find((u) => u.id === layer?.unitId);
  // 单层时 `writeCoords` 把尺寸写进**单元路径**，所以扫 s 轴时路径本身会一直变。
  // 归一化到边长 1 只留形状：边数、菱形锐角、尖角比这些改了要重扫，
  // 单纯放大缩小不用——否则拖 s 会每一格重算一整条带。
  const shape = unit && !isSkeletonPath(unit.path) && axis === 'sizeFactor'
    ? scaleFrameToEdgeLength(unit.path, 1)
    : unit?.path;
  return JSON.stringify([
    doc.carrier,
    placement?.anchorDomain,
    placement?.symmetry,
    placement?.layers.length,
    doc.placements.map((p) => [p.anchorDomain, p.layers.length]),
    shape,
    axis === 'phaseDeg' ? null : layer?.phaseDeg,
    axis === 'distanceFactor' ? null : layer?.radialOffsetMm,
    axis === 'sizeFactor' ? null : layer?.scale,
    layer?.handedness,
    placementIndex,
    layerIndex,
    axis,
  ]);
}
