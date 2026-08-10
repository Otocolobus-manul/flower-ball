/**
 * 文档构造、校验与版本迁移。
 * golden path 默认值来自 00-decisions.md 的第一条链路。
 */
import {
  SCHEMA_VERSION,
  SKELETON_SOLIDS,
  isSkeletonPath,
  type PaperBallDocument,
  type Point3Mm,
  type SkeletalModuleUnit,
  type StripFrameUnit,
} from './types.ts';

export const DEFAULT_PALETTE: readonly string[] = [
  '#e05263', '#f4b942', '#3aa17e', '#3c6ea5', '#8a5fbf', '#d2d6db',
];

let idCounter = 0;
/** 稳定 ID：同一会话内单调递增；跨会话由前缀 + 随机后缀保证不冲突 */
export function newId(prefix: string): string {
  idCounter += 1;
  const rand = Math.random().toString(36).slice(2, 8);
  return `${prefix}_${Date.now().toString(36)}${idCounter.toString(36)}${rand}`;
}

export function createDefaultDocument(seed = 'paper-ball-001'): PaperBallDocument {
  const now = new Date().toISOString();
  const unit: StripFrameUnit = {
    id: 'unit_frame_a',
    family: 'strip-frame',
    label: '正五边形纸带框',
    path: { kind: 'regular-polygon', sides: 5, edgeLengthMm: 51.5 },
    // V 折二面角 90°、山脊统一朝外、全长不翻转（基础花球的折法）。
    // 边长 51.5 mm / 宽 5.5 mm 是为这个折法选的：交叉处标称间距够，折向余量 +0.50 mm，
    // 且整条纸带正好是 1 片模板（不必拼接）——见 docs/05-implementation.md §2.6。
    strip: {
      widthMm: 5.5,
      previewThicknessMm: 0.25,
      miterLimit: 4,
      vFold: { angleDeg: 90, orientation: 'outward' },
    },
    ports: [],
  };
  return {
    schemaVersion: SCHEMA_VERSION,
    id: newId('design'),
    name: '未命名花球',
    createdAt: now,
    updatedAt: now,
    seed,
    // golden path 的默认值经过参数扫描：12 个正五边形框、每对相邻单元交织两次、
    // parity 无冲突、山脊朝外即可让开（无 crimp 翻转）、净空为正、模板可在单张 A4 上排下。
    carrier: { family: 'dodecahedron', circumradiusMm: 48 },
    units: [unit],
    placements: [{
      id: 'placement_main',
      label: '五边形框',
      anchorDomain: 'faces',
      symmetry: 'icosahedral-rotation',
      anchorFilter: [],
      colorOffset: 0,
      layers: [{
        id: 'layer_0',
        unitId: unit.id,
        scale: 1,
        radialOffsetMm: 0,
        phaseDeg: 0,
        handedness: 'right',
        colorIndex: 0,
        colorPerGroup: false,
      }],
    }],
    weave: {
      mode: 'alternating',
      safetyGapMm: 0.4,
      crossingToleranceMm: 12,
      minCrossingAngleDeg: 12,
      endpointGuardMm: 1.5,
      overrides: [],
    },
    fabrication: {
      paper: 'A4',
      paperThicknessMm: 0.25,
      minStripWidthMm: 5,
      foldAllowanceMm: 0,
      join: 'glue-tab',
      glueTabLengthMm: 15,
      spliceTabLengthMm: 15,
      pageMarginMm: 10,
      measuredPrintScalePercent: 100,
      notes: '',
    },
    palette: [...DEFAULT_PALETTE],
  };
}

/** 正四面体棱长 / 外接半径 = 2√2/√3 */
export const TETRAHEDRON_EDGE_PER_CIRCUMRADIUS = (2 * Math.SQRT2) / Math.sqrt(3);

/**
 * Five Intersecting Tetrahedra（五个互穿四面体）预设。
 *
 * 十二面体的 20 个顶点里含 5 个立方体，每个立方体的交错顶点是一个内接正四面体；
 * 取其中一个手性的 5 个，正好是十二面体旋转群下的一条轨道（稳定子阶 12，60/12 = 5）。
 * 因此这里用 `carrier` 锚点：单元已经按母体坐标系画好，只需要被对称群复制。
 *
 * 尺寸依据（docs/03-research-and-implementations.md §1.1b）：
 * 不同四面体的棱之间最小距离 = 棱长 / 13.544，山脊统一朝外时纸带宽上限约棱长 / 7.2。
 * 默认取棱长 / 9.8，留出余量。
 */
export function createFitDocument(seed = 'fit-001'): PaperBallDocument {
  const now = new Date().toISOString();
  const circumradiusMm = 48;
  // 四面体顶点落在十二面体顶点上：棱长由母体半径决定
  const edgeLengthMm = Math.round(circumradiusMm * TETRAHEDRON_EDGE_PER_CIRCUMRADIUS * 2) / 2;
  const unit: SkeletalModuleUnit = {
    id: 'unit_tetra',
    family: 'skeletal-module',
    label: '正四面体棱骨架',
    path: { kind: 'polyhedral-skeleton', solid: 'tetrahedron', edgeLengthMm },
    strip: {
      widthMm: 8,
      previewThicknessMm: 0.25,
      miterLimit: 4,
      vFold: { angleDeg: 90, orientation: 'outward' },
    },
    joint: { kind: 'vertex-tab-lock', tabLengthMm: 12 },
    ports: [],
  };
  return {
    schemaVersion: SCHEMA_VERSION,
    id: newId('design'),
    name: '五个互穿四面体',
    createdAt: now,
    updatedAt: now,
    seed,
    carrier: { family: 'dodecahedron', circumradiusMm },
    units: [unit],
    placements: [{
      id: 'placement_main',
      label: '四面体骨架',
      anchorDomain: 'carrier',
      symmetry: 'icosahedral-rotation',
      anchorFilter: [],
      colorOffset: 0,
      layers: [{
        id: 'layer_0',
        unitId: unit.id,
        scale: 1,
        radialOffsetMm: 0,
        phaseDeg: 0,
        handedness: 'right',
        colorIndex: 0,
        // 经典配色：五个四面体各一色
        colorPerGroup: true,
      }],
    }],
    weave: {
      // 交织关系不是解出来的，而是**复合体几何本身给定的**：五个四面体的棱是
      // 一组确定的异面直线，谁在外谁在内没有自由度。强行要求「沿每条棱严格交替」
      // 反而无解——每条棱有 4 处交叉，真实的 FIT 不是交替模式。
      mode: 'none',
      safetyGapMm: 0.4,
      // 只有「棱长/13.5」那一档接触算交叉；下一档（棱长/8.6）本来就让得开，
      // 不该被当成交织关系（有效阈值还会被两条纸带的半宽之和抬高）
      crossingToleranceMm: 6,
      minCrossingAngleDeg: 12,
      endpointGuardMm: 1.5,
      overrides: [],
    },
    fabrication: {
      paper: 'A4',
      paperThicknessMm: 0.25,
      minStripWidthMm: 5,
      foldAllowanceMm: 0,
      join: 'glue-tab',
      glueTabLengthMm: 15,
      spliceTabLengthMm: 15,
      pageMarginMm: 10,
      measuredPrintScalePercent: 100,
      notes: '',
    },
    palette: [...DEFAULT_PALETTE],
  };
}

/**
 * 组合（compound）预设：内层 12 个五边形框 + 外层 20 个三角形框（06-form-space.md §7）。
 *
 * 两族各自都是 §5.3 目录里的形状——内层是默认花球（faces / p5），
 * 外层是顶点锚点上的 20 三角形（vertices / p3，3 | 3 所以轨道折叠成 20 份）。
 * 合起来 32 个实例，跨族 lk 谱是 60 对 lk ≠ 0：每个五边形锁住 5 个三角形、
 * 每个三角形锁住 3 个五边形，正好是十二面体的面-顶点关联。
 *
 * **母体半径是 80 mm 而不是默认的 48 mm，这是被判据逼出来的**：
 * 在 R = 48 上，真正互锁（而不是「外层套在外面」）的那些参数点二分出来的
 * 最大纸带宽只有 3.62 mm，低于 5 mm 材料下限——按 §5.2 的 R_min 倒推需要
 * R ≥ 66 mm。取 80 mm 留出余量，交付宽 5.5 mm 时折向余量 +0.67 mm。
 * 代价是纸带变长：五边形框要拼接成 2 片，模板占 3 页。
 *
 * 参数 (φ = 110°, s = 0.6, d = 1.1) 由扫描选出：它在「跨族 lk 全部非零」的点里
 * 二分出的最大纸带宽最大。s / d 的含义见 06-form-space.md §2。
 */
export function createCompoundDocument(seed = 'compound-001'): PaperBallDocument {
  const now = new Date().toISOString();
  const circumradiusMm = 80;
  const base = createDefaultDocument(seed);
  const baseUnit = base.units[0] as StripFrameUnit;
  const widthMm = 5.5;
  const inner: StripFrameUnit = {
    ...baseUnit,
    id: 'unit_pentagon',
    label: '正五边形纸带框',
    // 默认花球的比例（边长/R = 51.5/48）随母体线性放大
    path: { kind: 'regular-polygon', sides: 5, edgeLengthMm: 85.8 },
    strip: { ...baseUnit.strip, widthMm },
  };
  const outer: StripFrameUnit = {
    ...inner,
    id: 'unit_triangle',
    label: '正三边形纸带框',
    // s = 0.6：外接半径 = 0.6 R，于是边长 = 2 · 0.6 R · sin60°
    path: { kind: 'regular-polygon', sides: 3, edgeLengthMm: 83.1 },
  };
  return {
    ...base,
    id: newId('design'),
    name: '五边形 + 三角形组合',
    createdAt: now,
    updatedAt: now,
    carrier: { family: 'dodecahedron', circumradiusMm },
    units: [inner, outer],
    placements: [
      {
        id: 'placement_pentagons',
        label: '内层五边形',
        anchorDomain: 'faces',
        symmetry: 'icosahedral-rotation',
        anchorFilter: [],
        colorOffset: 0,
        layers: [{
          id: 'layer_pentagons',
          unitId: inner.id,
          scale: 1,
          radialOffsetMm: 0,
          phaseDeg: 0,
          handedness: 'right',
          colorIndex: 0,
          colorPerGroup: false,
        }],
      },
      {
        id: 'placement_triangles',
        label: '外层三角形',
        anchorDomain: 'vertices',
        symmetry: 'icosahedral-rotation',
        anchorFilter: [],
        // 族级偏移把外层推到调色板的第 2 位：内层一色、外层一色是一个控制项
        colorOffset: 2,
        layers: [{
          id: 'layer_triangles',
          unitId: outer.id,
          scale: 1,
          // d = 1.1：顶点锚点半径就是 R，所以偏移 = 1.1 R − R
          radialOffsetMm: 0.1 * circumradiusMm,
          phaseDeg: 110,
          handedness: 'right',
          colorIndex: 0,
          colorPerGroup: false,
        }],
      },
    ],
    // §6：复合体的上下关系是几何给定的，交替 parity 在这里必然冲突
    weave: { ...base.weave, mode: 'none' },
  };
}

/**
 * 十二面体棱心（2 次轴锚点）到球心的距离 / 外接半径 = (3+√5)/(√3(1+√5))。
 * 预设里要用它把「轴距 d」换算成文档存的 `radialOffsetMm`，
 * 而 `domain/` 不依赖 `kernel/`，所以这里写成常量，由测试对着
 * `anchorsFor(mesh,'edges')` 复核，防止两边悄悄漂移。
 */
export const DODECAHEDRON_EDGE_ANCHOR_PER_CIRCUMRADIUS = (3 + Math.sqrt(5))
  / (Math.sqrt(3) * (1 + Math.sqrt(5)));

/**
 * 十二面体面心（5 次轴锚点）到球心的距离 / 外接半径 = 内切半径比 ≈ 0.7946545。
 * 与上面那条同一个理由与同一份守卫（`prism.test.ts` 对着 `anchorsFor(mesh,'faces')` 复核）。
 * 顶点锚点不需要常量——它就是外接半径本身，比值恒为 1。
 */
export const DODECAHEDRON_FACE_ANCHOR_PER_CIRCUMRADIUS = Math.sqrt((25 + 11 * Math.sqrt(5)) / 10)
  / ((Math.sqrt(3) * (1 + Math.sqrt(5))) / 2);

/**
 * 30 个互穿菱形（06-form-space.md §10 第 6 条）。
 *
 * 第一个**非正多边形**单元：菱形有 4 个顶点，旋转对称阶却是 **2**，
 * 所以它只在 2 次棱轴上折叠成 30 份——相容律读的是对称阶不是顶点数，
 * 这个预设就是那条规则的活样本（换到面/顶点锚点上会立刻散成 60 份并报警）。
 *
 * 参数由扫描选出：锐角 82°、边长 98 mm、φ = 15°、d = 1.10。
 * 扫描的目标函数仍是 §5.2 的「最小杆间距 / 边长」，再对候选点二分最大纸带宽。
 *
 * **黄金菱形（锐角 63.435°，菱形三十面体的面）也是互锁的**——扫过的域里有 2538 个
 * 互锁点——但它二分出来的最好结果是 `边长/最大宽 ≈ 37.9`、`R_min ≈ 97 mm`，
 * 属于「要么很大要么很窄」那一档；82° 的同一指标是 15.9 / 46 mm。
 * 也就是说球更喜欢一个接近正方形的菱形，而不是那个有名字的。
 * UI 上的「菱形锐角」可以直接调到 63.435° 去做那一版，代价是球要大一倍。
 */
export function createRhombiDocument(seed = 'rhombi-001'): PaperBallDocument {
  const now = new Date().toISOString();
  const circumradiusMm = 56;
  const base = createDefaultDocument(seed);
  const baseUnit = base.units[0] as StripFrameUnit;
  const acuteDeg = 82;
  const edgeLengthMm = 98;
  // rhombusPath 的等价写法：半对角线 = 边长 × cos/sin(锐角/2)，绕原点给出
  const half = (acuteDeg * Math.PI) / 360;
  const px = edgeLengthMm * Math.cos(half);
  const py = edgeLengthMm * Math.sin(half);
  const unit: StripFrameUnit = {
    ...baseUnit,
    id: 'unit_rhombus',
    label: '菱形纸带框',
    path: { kind: 'polygon', verticesMm: [[px, 0], [0, py], [-px, 0], [0, -py]] },
    strip: { ...baseUnit.strip, widthMm: 5.5 },
  };
  return {
    ...base,
    id: newId('design'),
    name: '三十个互穿菱形',
    createdAt: now,
    updatedAt: now,
    carrier: { family: 'dodecahedron', circumradiusMm },
    units: [unit],
    placements: [{
      id: 'placement_rhombi',
      label: '菱形框',
      anchorDomain: 'edges',
      symmetry: 'icosahedral-rotation',
      anchorFilter: [],
      colorOffset: 0,
      layers: [{
        id: 'layer_rhombi',
        unitId: unit.id,
        scale: 1,
        radialOffsetMm: 1.1 * circumradiusMm
          - DODECAHEDRON_EDGE_ANCHOR_PER_CIRCUMRADIUS * circumradiusMm,
        // 相位周期是 360/2 = 180°（旋转对称阶 2），不是 90°
        phaseDeg: 15,
        handedness: 'right',
        colorIndex: 2,
        colorPerGroup: false,
      }],
    }],
    // §6：复合体的上下关系是几何给定的
    weave: { ...base.weave, mode: 'none' },
  };
}

/**
 * 20 个尖角三角形（06-form-space.md §10 第 2 条）。
 *
 * 参考照片外层那种「三角形每个角伸出长尖」的外观。它**不是** {p/q} 星形：
 * 星形多边形在自身平面内自交，交点处两条纸带的标称分离量恰好是 0，
 * 山脊朝外时怎么都让不开（`unit/self-intersecting`）。尖角多边形是
 * **简单闭合曲线**——6 个顶点交替落在外半径 38.4 mm 与内半径 16 mm 上，
 * 6 条边等长，凹角是真凹的（尖角比 2.4 > 拉直阈值 1/cos60° = 2）。
 *
 * 旋转对称阶是 **3 不是 6**：尖角数才是对称阶，所以它落在 3 次顶点轴上
 * 折叠成 20 份。参数 (φ = 20°, d = 0.975, 尖角比 2.4) 由扫描选出，
 * 目标函数仍是二分出来的最大纸带宽。
 *
 * **它比默认花球还好折**：同样用 5 mm 下限的纸带，默认 12 五边形要做到
 * 成品半径 45 mm 才折得出来，这个只要 33 mm——尖角互相插进去之后，
 * 杆件之间反而空得多。这是 §5.3 那张表上没有的一档。
 */
export function createSpikedDocument(seed = 'spiked-001'): PaperBallDocument {
  const now = new Date().toISOString();
  const circumradiusMm = 48;
  const base = createDefaultDocument(seed);
  const baseUnit = base.units[0] as StripFrameUnit;
  // spikedPolygonPath(3, …, 2.4) 的等价写法：尖角在 0/120/240°，凹角在中间且半径小 2.4 倍。
  // 这里展开写是因为 domain/ 不依赖 kernel/；`polygon.test.ts` 对着构造函数复核。
  const outer = 38.4;
  const inner = outer / 2.4;
  const verticesMm: [number, number][] = [];
  for (let j = 0; j < 3; j++) {
    const a = (2 * Math.PI * j) / 3;
    const b = a + Math.PI / 3;
    verticesMm.push([outer * Math.cos(a), outer * Math.sin(a)]);
    verticesMm.push([inner * Math.cos(b), inner * Math.sin(b)]);
  }
  const unit: StripFrameUnit = {
    ...baseUnit,
    id: 'unit_spiked_triangle',
    label: '尖角三角形纸带框',
    path: { kind: 'polygon', verticesMm },
    strip: { ...baseUnit.strip, widthMm: 5.5 },
  };
  return {
    ...base,
    id: newId('design'),
    name: '二十个尖角三角形',
    createdAt: now,
    updatedAt: now,
    carrier: { family: 'dodecahedron', circumradiusMm },
    units: [unit],
    placements: [{
      id: 'placement_spikes',
      label: '尖角三角形',
      anchorDomain: 'vertices',
      symmetry: 'icosahedral-rotation',
      anchorFilter: [],
      colorOffset: 0,
      layers: [{
        id: 'layer_spikes',
        unitId: unit.id,
        scale: 1,
        // d = 0.975：顶点锚点半径就是 R，所以偏移 = (0.975 − 1) R
        radialOffsetMm: -0.025 * circumradiusMm,
        // 相位周期是 360/3 = 120°（旋转对称阶 3），不是 60°
        phaseDeg: 20,
        handedness: 'right',
        colorIndex: 4,
        colorPerGroup: false,
      }],
    }],
    // §6：复合体的上下关系是几何给定的
    weave: { ...base.weave, mode: 'none' },
  };
}

/**
 * 二十根三次轴上各叠三个三角形（06-form-space.md §12）。
 *
 * 参考照片里「多个三角形单元为一组、在临近方向上堆叠」的那一档：
 * 单元还是 §5.3 里那个 20 三角形，但每根顶点轴上不是一片而是**一摞三片**，
 * 层间差一个固定的相位 / 轴距 / 缩放。多出来的两层正是把单层框中间那个大洞填上的东西。
 *
 * 参数由 `searchStack` 在 R = 80 的单层代表点上搜出来后圆整
 * （φ = 100°、s = 0.63、d = 0.93，Δφ = 10°、Δd = 0.20、Δs = 0.12），
 * 圆整前后指标不变，`stack.test.ts` 对着完整管线复核。
 *
 * **它和组合预设是同一个教训**（§7.2）：堆叠不是「白送的丰富度」，
 * 而是一个对尺寸提出新要求的形状。往一根轴上多插一层只会**减小**最小杆间距，
 * 于是 R_min 从单层的 36 mm 涨到 66 mm——所以母体取 R = 80 mm，
 * 缩回默认的 48 mm 的话 5.5 mm 的纸带就折不出来了。
 */
export function createStackedDocument(seed = 'stacked-001'): PaperBallDocument {
  const now = new Date().toISOString();
  const circumradiusMm = 80;
  const base = createDefaultDocument(seed);
  const baseUnit = base.units[0] as StripFrameUnit;
  const unit: StripFrameUnit = {
    ...baseUnit,
    id: 'unit_stack_triangle',
    label: '三角形纸带框',
    path: { kind: 'regular-polygon', sides: 3, edgeLengthMm: 87 },
    strip: { ...baseUnit.strip, widthMm: 5.5 },
  };
  // 层参数以中间那层为中心对称展开：调层数不会把整摞往外推。
  // 顶点锚点的半径就是 R，所以 radialOffsetMm = (d − 1)·R。
  const layers = [-1, 0, 1].map((t, i) => ({
    id: `layer_stack_${i}`,
    unitId: unit.id,
    // 一摞层共用同一份单元，尺寸差只能落在层缩放上
    scale: 1 + t * 0.12,
    radialOffsetMm: (0.93 + t * 0.2 - 1) * circumradiusMm,
    // 相位周期是 360/3 = 120°
    phaseDeg: 100 + t * 10,
    handedness: 'right' as const,
    // 逐层换色：不然一摞层在视口里是一坨同色的东西，看不出叠了几层
    colorIndex: i,
    colorPerGroup: false,
  }));
  return {
    ...base,
    id: newId('design'),
    name: '二十摞三角形（每摞三层）',
    createdAt: now,
    updatedAt: now,
    carrier: { family: 'dodecahedron', circumradiusMm },
    units: [unit],
    placements: [{
      id: 'placement_stack',
      label: '三角形摞',
      anchorDomain: 'vertices',
      symmetry: 'icosahedral-rotation',
      anchorFilter: [],
      colorOffset: 0,
      layers,
    }],
    // §6：复合体的上下关系是几何给定的
    weave: { ...base.weave, mode: 'none' },
  };
}

/**
 * 棱柱预设（06-form-space.md §14）。
 *
 * 参考照片（`ced61fa…jpg` / `d78bcce…jpg`）里的单元不是平面框，是**斜棱柱线框**：
 * 六边形外轮廓 + 中间一根竖杆、两端各一个三向节点，正是三棱柱斜看的投影。
 * 它落在既有的 `skeleton-graph` 上——2n 个顶点、3n 条棱、处处 3 价——
 * 与 FIT 的四面体单元同一族，几何内核一行都不用改。
 *
 * 三条连续坐标的含义逐字不变（见 `kernel/prism.ts` 文件头）：
 * `φ` 是棱柱绕自身中轴的相位、`s` 是棱柱外接半径 / R、`d` 是**中平面**到球心的距离 / R。
 * 两个预设都取 `d = 0`（中平面过球心）与 §4 的折叠相位——两者缺一，
 * 轨道就从「锚点数 / 2」翻倍回「锚点数」，在当前尺寸域里必然互穿。
 *
 * **`s` 对这两个预设是纯缩放**：`d = 0` 时整个结构不碰母体，改 `s` 只是等比放大，
 * 间距比一点不变（实测沿 s 轴恒为 0.0477）。所以 `s = 1` 是一个规范化选择——
 * 棱柱外接半径就等于 R，成品球的大小直接读 R。
 */
interface PrismPreset {
  readonly id: string;
  readonly name: string;
  readonly anchorDomain: 'faces' | 'vertices';
  /** 锚点半径 / R：面心是内切半径比，顶点就是 1 */
  readonly anchorPerCircumradius: number;
  readonly sides: number;
  readonly circumradiusMm: number;
  /** 长细比 h / r */
  readonly aspect: number;
  /** §4 的折叠相位之一（度）；`kernel/prism.ts` 的 `foldPhasesDeg` 解出来的 */
  readonly phaseDeg: number;
  readonly widthMm: number;
  readonly note: string;
}

export const PRISM_PRESETS: Readonly<Record<'penta6' | 'tri10', PrismPreset>> = {
  // 6 个五棱柱、90 条纸带。**两个预设的参数都是形状搜索自己找出来的**
  // （`searchForms({ kinds: ['prism'] })` 的两条候选），不是手调的：
  // 这样「枚举器能复现交付的预设」是一件可断言的事（`prism.test.ts` 守着）。
  penta6: {
    id: 'penta6',
    name: '六个互穿五棱柱',
    anchorDomain: 'faces',
    anchorPerCircumradius: DODECAHEDRON_FACE_ANCHOR_PER_CIRCUMRADIUS,
    sides: 5,
    circumradiusMm: 60,
    aspect: 0.2386,
    phaseDeg: 0,
    widthMm: 5.5,
    note: '5 次面轴上的 12 个锚点因中平面过球心而两两重合，剩 6 份',
  },
  // 10 个三棱柱、90 条纸带。它比五棱柱紧一档：R = 60 上 5 mm 纸带余量 +0.97 mm，
  // R = 56 掉到 +0.61，再小就为负。要更宽的纸带只能放大球。
  tri10: {
    id: 'tri10',
    name: '十个互穿三棱柱',
    anchorDomain: 'vertices',
    anchorPerCircumradius: 1,
    sides: 3,
    circumradiusMm: 60,
    aspect: 0.4168,
    phaseDeg: 30,
    widthMm: 5,
    note: '3 次顶点轴上的 20 个锚点两两重合，剩 10 份',
  },
};

/**
 * `kernel/prism.ts` 的 `prismPath` 的等价写法（`domain/` 不依赖 `kernel/`）。
 * 两者逐点相同由 `prism.test.ts` 守着——顶点与棱的**顺序**也必须一致，
 * 模板编号是按棱序给的。
 */
function prismVertices(sides: number, capRadiusMm: number, capDistanceMm: number): Point3Mm[] {
  const out: Point3Mm[] = [];
  for (const sign of [1, -1]) {
    for (let k = 0; k < sides; k++) {
      const a = (2 * Math.PI * k) / sides;
      out.push([capRadiusMm * Math.cos(a), capRadiusMm * Math.sin(a), sign * capDistanceMm]);
    }
  }
  return out;
}

function prismEdges(sides: number): [number, number][] {
  const out: [number, number][] = [];
  for (let k = 0; k < sides; k++) out.push([k, (k + 1) % sides]);
  for (let k = 0; k < sides; k++) out.push([sides + k, sides + ((k + 1) % sides)]);
  for (let k = 0; k < sides; k++) out.push([k, sides + k]);
  return out;
}

export function createPrismDocument(
  presetId: keyof typeof PRISM_PRESETS = 'penta6',
  seed = `prism-${presetId}`,
): PaperBallDocument {
  const now = new Date().toISOString();
  const p = PRISM_PRESETS[presetId];
  const base = createDefaultDocument(seed);
  const capRadiusMm = p.circumradiusMm / Math.hypot(1, p.aspect);
  const capDistanceMm = capRadiusMm * p.aspect;
  const unit: SkeletalModuleUnit = {
    id: 'unit_prism',
    family: 'skeletal-module',
    label: `${p.sides} 棱柱棱骨架`,
    path: {
      kind: 'skeleton-graph',
      verticesMm: prismVertices(p.sides, capRadiusMm, capDistanceMm),
      edges: prismEdges(p.sides),
    },
    strip: {
      widthMm: p.widthMm,
      previewThicknessMm: 0.25,
      miterLimit: 4,
      vFold: { angleDeg: 90, orientation: 'outward' },
    },
    joint: { kind: 'vertex-tab-lock', tabLengthMm: 10 },
    ports: [],
  };
  return {
    ...base,
    id: newId('design'),
    name: p.name,
    createdAt: now,
    updatedAt: now,
    carrier: { family: 'dodecahedron', circumradiusMm: p.circumradiusMm },
    units: [unit],
    placements: [{
      id: 'placement_prism',
      label: `${p.sides} 棱柱`,
      anchorDomain: p.anchorDomain,
      symmetry: 'icosahedral-rotation',
      anchorFilter: [],
      colorOffset: 0,
      layers: [{
        id: 'layer_prism',
        unitId: unit.id,
        scale: 1,
        // d = 0：中平面过球心。这不是一个可调值，是这个结构成立的条件（§4）
        radialOffsetMm: -p.anchorPerCircumradius * p.circumradiusMm,
        phaseDeg: p.phaseDeg,
        handedness: 'right',
        colorIndex: 0,
        // 经典配色：每根棱柱一色
        colorPerGroup: true,
      }],
    }],
    weave: {
      ...base.weave,
      // §6：复合体的上下关系是几何给定的，交替 parity 在这里必然冲突。
      // 其余 weave 参数保持默认（交叉容差 12 mm）——形状搜索交付的文档也是这一份，
      // 于是「预设 = 搜索找到的那个点」在指标上逐项可比。
      mode: 'none',
    },
  };
}

export function touchDocument(doc: PaperBallDocument): PaperBallDocument {
  return { ...doc, updatedAt: new Date().toISOString() };
}

export class DocumentValidationError extends Error {}

/**
 * 结构校验。只检查「文档是否是一份合法文档」，
 * 几何/制作可行性属于 diagnostics，不在这里判断。
 */
export function validateDocument(value: unknown): PaperBallDocument {
  if (typeof value !== 'object' || value === null) {
    throw new DocumentValidationError('文档不是对象');
  }
  const doc = value as Partial<PaperBallDocument>;
  const require = (cond: boolean, message: string): void => {
    if (!cond) throw new DocumentValidationError(message);
  };

  require(typeof doc.schemaVersion === 'string', '缺少 schemaVersion');
  require(typeof doc.id === 'string' && doc.id.length > 0, '缺少 id');
  require(typeof doc.seed === 'string', '缺少 seed');
  require(!!doc.carrier && doc.carrier.family === 'dodecahedron', '母体族不受支持（M1 仅十二面体）');
  require(typeof doc.carrier?.circumradiusMm === 'number' && doc.carrier.circumradiusMm > 0, '母体半径非法');
  require(Array.isArray(doc.units) && doc.units.length > 0, '缺少单元');
  require(Array.isArray(doc.placements) && doc.placements.length > 0, '缺少布置');
  require(!!doc.weave && !!doc.fabrication, '缺少 weave 或 fabrication');
  require(Array.isArray(doc.palette) && doc.palette.length > 0, '缺少配色');

  const unitIds = new Set<string>();
  for (const unit of doc.units!) {
    require(
      unit.family === 'strip-frame' || unit.family === 'skeletal-module',
      `单元 ${unit.id} 的族 ${unit.family} 未实现`,
    );
    require(!unitIds.has(unit.id), `单元 ID 重复: ${unit.id}`);
    unitIds.add(unit.id);
    if (unit.family === 'skeletal-module') {
      require(isSkeletonPath(unit.path), 'skeletal-module 需要骨架路径');
      if (unit.path.kind === 'polyhedral-skeleton') {
        require(
          (SKELETON_SOLIDS as readonly string[]).includes(unit.path.solid),
          `未支持的骨架: ${unit.path.solid}`,
        );
        require(unit.path.edgeLengthMm > 0, '棱长需为正');
      } else if (unit.path.kind === 'skeleton-graph') {
        const vs = unit.path.verticesMm;
        const es = unit.path.edges;
        require(Array.isArray(vs) && vs.length >= 2, '一般骨架至少需要 2 个顶点');
        require(
          vs.every((v) => Array.isArray(v) && v.length === 3 && v.every(Number.isFinite)),
          '一般骨架的顶点必须是三个有限数',
        );
        require(Array.isArray(es) && es.length >= 1, '一般骨架至少需要 1 条棱');
        require(
          es.every(([a, b]) => Number.isInteger(a) && Number.isInteger(b)
            && a >= 0 && b >= 0 && a < vs.length && b < vs.length && a !== b),
          '一般骨架的棱必须是两个互不相同的合法顶点下标',
        );
        // 重复的棱会让同一根杆生成两条纸带——正是融合要消掉的那件事，
        // 不能在写回之后又重新引入
        const seen = new Set<string>();
        require(
          es.every(([a, b]) => {
            const key = a < b ? `${a}|${b}` : `${b}|${a}`;
            if (seen.has(key)) return false;
            seen.add(key);
            return true;
          }),
          '一般骨架存在重复的棱',
        );
        // 孤立顶点上没有棱可贴，折片无从谈起
        const used = new Set(es.flatMap(([a, b]) => [a, b]));
        require(used.size === vs.length, '一般骨架存在没有落在任何棱上的孤立顶点');
        require(
          es.every(([a, b]) => Math.hypot(
            vs[a][0] - vs[b][0], vs[a][1] - vs[b][1], vs[a][2] - vs[b][2],
          ) > 1e-6),
          '一般骨架存在长度为零的棱',
        );
      }
      require(unit.joint?.kind === 'vertex-tab-lock', `单元 ${unit.id} 的节点类型未实现`);
      require(unit.joint.tabLengthMm > 0, '端头折片长度需为正');
    } else if (unit.path.kind === 'regular-polygon') {
      require(unit.path.sides >= 3 && unit.path.sides <= 12, '边数需在 3..12');
    } else {
      require(unit.path.kind === 'polygon', `未支持的路径类型: ${String(unit.path.kind)}`);
      const vs = unit.path.verticesMm;
      require(Array.isArray(vs) && vs.length >= 3, '一般多边形至少需要 3 个顶点');
      require(
        vs.every((v) => Array.isArray(v) && v.length === 2 && v.every(Number.isFinite)),
        '一般多边形的顶点必须是两个有限数',
      );
      // 相邻重合的顶点会让段方向无定义，进而让 frame 与折角全部退化
      require(
        vs.every((v, i) => {
          const w = vs[(i + 1) % vs.length];
          return Math.hypot(v[0] - w[0], v[1] - w[1]) > 1e-6;
        }),
        '一般多边形存在重合的相邻顶点',
      );
    }
    // 正多边形的边长；骨架的尺寸已在上面按各自的写法查过
    // （polyhedral-skeleton 查 edgeLengthMm，skeleton-graph 查逐棱长度）
    if (unit.path.kind === 'regular-polygon') require(unit.path.edgeLengthMm > 0, '边长需为正');
    require(unit.strip.widthMm > 0, '纸带宽度需为正');
    require(
      typeof unit.strip.vFold?.angleDeg === 'number'
      && unit.strip.vFold.angleDeg > 0 && unit.strip.vFold.angleDeg <= 180,
      `单元 ${unit.id} 的 V 折二面角需在 (0, 180]`,
    );
    require(
      unit.strip.vFold.orientation === 'outward' || unit.strip.vFold.orientation === 'per-crossing',
      `单元 ${unit.id} 的 V 折折向策略非法`,
    );
  }
  const placementIds = new Set<string>();
  for (const placement of doc.placements!) {
    require(!placementIds.has(placement.id), `布置 ID 重复: ${placement.id}`);
    placementIds.add(placement.id);
    require(typeof placement.label === 'string', `布置 ${placement.id} 缺少族名`);
    require(
      Number.isInteger(placement.colorOffset) && placement.colorOffset >= 0,
      `布置 ${placement.id} 的族级调色板偏移需为非负整数`,
    );
    require(placement.layers.length > 0, `布置 ${placement.id} 没有层`);
    for (const layer of placement.layers) {
      require(unitIds.has(layer.unitId), `层 ${layer.id} 引用了不存在的单元 ${layer.unitId}`);
      require(layer.scale > 0, '层缩放需为正');
      // carrier 锚点是整块母体：相位与径向偏移会破坏单元与母体的对齐，
      // 轨道也就不再折叠。这里明确拒绝，而不是悄悄忽略。
      if (placement.anchorDomain === 'carrier') {
        require(layer.phaseDeg === 0, 'carrier 锚点下相位必须为 0');
        require(layer.radialOffsetMm === 0, 'carrier 锚点下径向偏移必须为 0');
      }
    }
  }
  return doc as PaperBallDocument;
}

/** 默认 V 折二面角（度）。0.1.0 的文档没有这个字段，迁移时按平纸带处理。 */
export const LEGACY_V_FOLD_ANGLE_DEG = 180;

/**
 * 逐版本迁移。每一步只做一件事，禁止静默丢字段。
 * 0.1.0 → 0.2.0：纸带增加中心 V 折；老文档没有折过，按 180°（平）迁入。
 * 0.2.0 → 0.3.0：V 折增加折向策略；0.2.0 的几何是逐交叉翻转出来的，按 per-crossing 迁入，
 *                这样老设计的预览与模板不会因为升级而改变。
 */
const MIGRATIONS: Record<string, (doc: Record<string, unknown>) => Record<string, unknown>> = {
  '0.1.0': (doc) => ({
    ...doc,
    schemaVersion: '0.2.0',
    units: (doc.units as { strip: Record<string, unknown> }[]).map((unit) => ({
      ...unit,
      strip: { ...unit.strip, vFold: { angleDeg: LEGACY_V_FOLD_ANGLE_DEG } },
    })),
  }),
  '0.2.0': (doc) => ({
    ...doc,
    schemaVersion: '0.3.0',
    units: (doc.units as { strip: { vFold: Record<string, unknown> } }[]).map((unit) => ({
      ...unit,
      strip: { ...unit.strip, vFold: { ...unit.strip.vFold, orientation: 'per-crossing' } },
    })),
  }),
  // 0.3.0 → 0.4.0：加入 skeletal-module 单元族与按拷贝配色。
  // 老文档都是单回路的 strip-frame，一份拷贝只有一条纸带，按拷贝配色没有意义。
  '0.3.0': (doc) => ({
    ...doc,
    schemaVersion: '0.4.0',
    placements: (doc.placements as { layers: Record<string, unknown>[] }[]).map((placement) => ({
      ...placement,
      layers: placement.layers.map((layer) => ({ ...layer, colorPerGroup: false })),
    })),
  }),
  // 0.4.0 → 0.5.0：placement 升为显式的「族」，带族名与族级调色板偏移。
  // 老文档都是单族的，偏移取 0 即可保持配色逐字不变。
  '0.4.0': (doc) => ({
    ...doc,
    schemaVersion: '0.5.0',
    placements: (doc.placements as Record<string, unknown>[]).map((placement, i) => ({
      ...placement,
      label: typeof placement.label === 'string' ? placement.label : `族 ${i + 1}`,
      colorOffset: 0,
    })),
  }),
  // 0.5.0 → 0.6.0：`skeletal-module` 的路径从「只有 4 个硬编码柏拉图立体」
  // 扩成可辨识联合，多出一支 `skeleton-graph`（显式顶点表 + 棱表，06-form-space.md §13）。
  // 纯加法：老文档里的 `polyhedral-skeleton` 一个字段都不用动，
  // 迁移只是把版本号推上去。写成显式的一步而不是让版本号自己跳，
  // 是因为「迁移表里有没有这一格」正是 migrateDocument 判断能不能迁的依据。
  '0.5.0': (doc) => ({ ...doc, schemaVersion: '0.6.0' }),
};

export function migrateDocument(raw: unknown): PaperBallDocument {
  if (typeof raw !== 'object' || raw === null) throw new DocumentValidationError('文档不是对象');
  let current = raw as Record<string, unknown>;
  for (let step = 0; current.schemaVersion !== SCHEMA_VERSION; step++) {
    const migrate = typeof current.schemaVersion === 'string'
      ? MIGRATIONS[current.schemaVersion]
      : undefined;
    if (!migrate || step > 8) {
      throw new DocumentValidationError(
        `schemaVersion ${String(current.schemaVersion)} 无法迁移到 ${SCHEMA_VERSION}`,
      );
    }
    current = migrate(current);
  }
  return validateDocument(current);
}

export function documentToJson(doc: PaperBallDocument): string {
  return JSON.stringify(doc, null, 2);
}

export function documentFromJson(text: string): PaperBallDocument {
  return migrateDocument(JSON.parse(text));
}
