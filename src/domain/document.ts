/**
 * 文档构造、校验与版本迁移。
 * golden path 默认值来自 00-decisions.md 的第一条链路。
 */
import {
  SCHEMA_VERSION,
  type PaperBallDocument,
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
      anchorDomain: 'faces',
      symmetry: 'icosahedral-rotation',
      anchorFilter: [],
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
      anchorDomain: 'carrier',
      symmetry: 'icosahedral-rotation',
      anchorFilter: [],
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
      require(unit.path.kind === 'polyhedral-skeleton', 'skeletal-module 需要 polyhedral-skeleton 路径');
      require(unit.path.solid === 'tetrahedron', `未支持的骨架: ${unit.path.solid}`);
      require(unit.joint?.kind === 'vertex-tab-lock', `单元 ${unit.id} 的节点类型未实现`);
      require(unit.joint.tabLengthMm > 0, '端头折片长度需为正');
    } else {
      require(unit.path.kind === 'regular-polygon', '仅支持 regular-polygon 路径');
      require(unit.path.sides >= 3 && unit.path.sides <= 12, '边数需在 3..12');
    }
    require(unit.path.edgeLengthMm > 0, '边长需为正');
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
  for (const placement of doc.placements!) {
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
