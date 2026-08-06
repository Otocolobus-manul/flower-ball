/**
 * Geometry Executor 的 M1 同线程实现（01-architecture.md §5.3）。
 * 输入 PaperBallDocument，输出全部派生数据；不持有任何 Three.js 对象。
 * 迁移到 Worker 时只需换掉调用侧，不改这里的输入输出。
 */
import { isSkeletonPath, type PaperBallDocument, type UnitProgram, type ValidationLevel } from '../domain/types.ts';
import { buildCarrier, type Carrier } from './carriers.ts';
import {
  ANCHOR_AXIS_ORDER, anchorsFor, compatibleSides, isOrbitFolded, type AnchorFrame,
} from './anchors.ts';
import { buildPlacements, type UnitInstance } from './placement.ts';
import {
  buildInstancePaths, detectCrossings, type Crossing, type InstancePath, type NearMiss,
} from './crossings.ts';
import { buildAlternatingConstraints, solveParity, type ParitySolution } from './parity.ts';
import { applyDisplacement, resolveWeaveGeometry, type WeaveResolution } from './weave.ts';
import {
  crossingSeparations, foldSectionSize, foldStateAt, outwardFoldSign, resolveFoldOrientation,
  MIN_FLIP_ROOM_MM, type FoldResolution, type FoldSign,
} from './vfold.ts';
import { measureClearance, type ClearanceReport } from './clearance.ts';
import { analyzeCompound, formatFamilyHistogram, type CompoundReport } from './compound.ts';
import { fuseInstances, type FusionReport } from './fusion.ts';
import { buildRibbonMesh, buildRibbonOutline, type RibbonMesh, type RibbonOutline } from './ribbon.ts';
import { hasErrors, type Diagnostic } from './diagnostics.ts';
import {
  framePlanarSelfIntersections, frameRotationalOrder, type UnitGeometry,
} from './stripFrame.ts';
import { DEG, type Vec3 } from './math.ts';

/** 闭环 frame 首尾一致的容差（弧度） */
export const CLOSURE_TWIST_TOLERANCE_RAD = 1e-6;
/** 位移量超过该值时提示模板与 3D 已出现可见偏差 */
export const DISPLACEMENT_NOTICE_MM = 1.0;
/** 预览中心线的重采样间距：要能分辨交叉处几毫米宽的位移与 V 折摊平窗口 */
export const PREVIEW_SAMPLE_SPACING_MM = 1.5;

export interface ModelMetrics {
  readonly instanceCount: number;
  readonly triangleCount: number;
  readonly crossingCount: number;
  readonly totalStripLengthMm: number;
  readonly paperAreaMm2: number;
  readonly minNonDesignClearanceMm: number;
  readonly minCrossingClearanceMm: number;
  readonly maxDisplacementMm: number;
  /** 纸带中心 V 折的目标二面角（度，多单元取最小值） */
  readonly vFoldAngleDeg: number;
  /** V 折槽深度（mm）：脊线到自由边在折向上的投影 */
  readonly vFoldDepthMm: number;
  /** 折向沿纸带翻转的总次数 */
  readonly foldFlipCount: number;
  /** 交叉处所需的最大中心线分离量（mm） */
  readonly maxCrossingSeparationMm: number;
  /** 最紧一处交叉的折向余量（标称间距 − 所需间距，mm）；负值表示标称几何本身穿模 */
  readonly minCrossingFoldMarginMm: number;
  /** 跨族回路对中 lk ≠ 0 的对数（单族文档为 0，见 compound.ts） */
  readonly crossFamilyLinkedPairs: number;
  readonly buildMs: number;
}

export interface DerivedModel {
  readonly documentId: string;
  readonly carrier: Carrier;
  readonly anchors: readonly AnchorFrame[];
  readonly instances: readonly UnitInstance[];
  readonly unitGeometries: ReadonlyMap<string, UnitGeometry>;
  readonly nominalPaths: readonly InstancePath[];
  /** 每个实例的纸面法向（单元局部 +Z），V 折的折向以它为基准 */
  readonly planeNormals: readonly Vec3[];
  readonly displacedPolylines: readonly (readonly Vec3[])[];
  readonly displacedPaths: readonly InstancePath[];
  readonly crossings: readonly Crossing[];
  readonly nearMisses: readonly NearMiss[];
  readonly parity: ParitySolution;
  readonly weave: WeaveResolution;
  readonly fold: FoldResolution;
  readonly clearance: ClearanceReport;
  /** 多族（多 placement）文档的跨族关系；单族时 links 为空 */
  readonly compound: CompoundReport;
  /** 刚性分量（06-form-space.md §13）：没有段重合时每个实例各自成一个分量 */
  readonly fusion: FusionReport;
  readonly outlines: readonly RibbonOutline[];
  readonly meshes: readonly RibbonMesh[];
  readonly diagnostics: readonly Diagnostic[];
  readonly metrics: ModelMetrics;
  /** 只由几何检查决定；能否升到 fabrication-candidate 由制作编译器判断 */
  readonly geometryLevel: ValidationLevel;
}

export function buildModel(doc: PaperBallDocument): DerivedModel {
  const started = typeof performance !== 'undefined' ? performance.now() : Date.now();
  const diagnostics: Diagnostic[] = [];
  const carrier = buildCarrier(doc.carrier.family, doc.carrier.circumradiusMm);
  const { instances, anchors, unitGeometries } = buildPlacements(doc, carrier);

  const unitById = new Map<string, UnitProgram>(doc.units.map((u) => [u.id, u]));
  const unitOf = (instanceIndex: number): UnitProgram => {
    const inst = instances[instanceIndex];
    const unit = unitById.get(inst.unitId);
    if (!unit) throw new Error(`实例 ${inst.id} 引用了不存在的单元`);
    return unit;
  };
  const widthOf = (i: number): number => unitOf(i).strip.widthMm;
  const thicknessOf = (i: number): number => unitOf(i).strip.previewThicknessMm;

  const nominalPaths = buildInstancePaths(instances, widthOf, thicknessOf);
  const { crossings, nearMisses } = detectCrossings(nominalPaths, instances, doc.weave);
  const constraints = doc.weave.mode === 'alternating'
    ? buildAlternatingConstraints(crossings, nominalPaths)
    : [];
  const parity = solveParity(crossings, constraints, doc.weave);

  // 纸面法向由单元几何给出（平面框是回路平面法向，骨架棱是棱中点的径向），
  // 布置时已经变换到世界坐标。交给 parallelTransport 自选种子会让每个实例
  // 绕自身轴倾斜一个任意角度。
  const planeNormals = instances.map((inst) => inst.planeNormal);
  // L1：解出每条纸带的 V 折折向。
  // - outward：山脊统一朝外、全长不翻转（基础花球的折法），折向由实例的径向决定；
  // - per-crossing：每处交叉两侧各朝远离对方的一侧折开，翻转点落在相邻两处交叉的中点。
  const fixedSignOf = (i: number): FoldSign | null => {
    if (unitOf(i).strip.vFold.orientation !== 'outward') return null;
    return outwardFoldSign(planeNormals[i], outwardDirectionOf(instances[i].points, planeNormals[i]));
  };
  const fold = resolveFoldOrientation(
    nominalPaths, crossings, parity, planeNormals,
    (i) => unitOf(i).strip.vFold.angleDeg * DEG,
    (i) => widthOf(i) / 2,
    fixedSignOf,
  );
  // L2：由 V 折截面算出每处交叉真正需要的中心线分离量
  const separations = crossingSeparations(
    nominalPaths, crossings, parity, fold.byInstance, planeNormals, doc.weave.safetyGapMm,
  );
  const weave = resolveWeaveGeometry(nominalPaths, crossings, parity, doc.weave, separations);
  // 每处交叉的折向余量：标称几何在 parity 要求的一侧留出的间距减去 V 折截面需要的间距。
  // 负值意味着标称几何本身穿模，只能靠位移救——而位移只作用于预览。
  const foldMargins = crossings.map((c, i) => {
    const oriented = (parity.aOverB[i] ?? true) ? c.signedSeparationMm : -c.signedSeparationMm;
    return oriented - separations[i];
  });

  // L3：施加交织位移，得到预览用中心线
  // 无论有没有位移都重采样：V 折的摊平窗口只有几毫米宽，
  // 直接用 5 个折角点采样不出任何局部变形。
  const displacedPolylines: Vec3[][] = instances.map((inst, i) => applyDisplacement(
    inst.points,
    inst.closed,
    weave.windowsByInstance.get(inst.index) ?? [],
    nominalPaths[i].totalLengthMm,
    PREVIEW_SAMPLE_SPACING_MM,
  ));
  const displacedInstances: UnitInstance[] = instances.map((inst, i) => ({
    ...inst, points: displacedPolylines[i],
  }));
  const displacedPaths = buildInstancePaths(displacedInstances, widthOf, thicknessOf);
  const clearance = measureClearance(displacedPaths, crossings, weave.requiredSeparationMm);
  // 跨族互锁判定（06-form-space.md §7 第 1 条）。用标称中心线而不是位移后的：
  // 位移只作用于预览，拓扑不该随它变。单族文档在 analyzeCompound 里直接短路。
  const compound = analyzeCompound(doc.placements, instances, crossings);
  // 刚性分量（06-form-space.md §13）。用标称中心线：位移只作用于预览，
  // 「两条纸带是不是同一根杆」是标称几何的性质，不该随预览变。
  const fusion = fuseInstances(instances);

  const outlines: RibbonOutline[] = [];
  const meshes: RibbonMesh[] = [];
  instances.forEach((inst, i) => {
    const unit = unitOf(i);
    const instanceFold = fold.byInstance.get(inst.index);
    const outline = buildRibbonOutline(
      displacedPolylines[i], inst.closed, unit.strip.widthMm, unit.strip.miterLimit, planeNormals[i],
      instanceFold && { stateAt: (s) => foldStateAt(instanceFold, s) },
    );
    outlines.push(outline);
    meshes.push(buildRibbonMesh(outline, unit.strip.previewThicknessMm));
  });

  // ---- 诊断 ----
  for (const [i, outline] of outlines.entries()) {
    if (Math.abs(outline.closureTwistRad) > CLOSURE_TWIST_TOLERANCE_RAD) {
      diagnostics.push({
        code: 'closure/twist',
        severity: 'error',
        confidence: 'checked',
        message: `实例 ${instances[i].id} 的闭环 frame 未在容差内闭合（残余扭转 ${(outline.closureTwistRad * 180 / Math.PI).toFixed(3)}°）`,
        instanceIds: [instances[i].id],
      });
    }
  }
  for (const unit of doc.units) {
    if (unit.strip.widthMm < doc.fabrication.minStripWidthMm) {
      diagnostics.push({
        code: 'material/min-width',
        severity: 'error',
        confidence: 'checked',
        message: `单元「${unit.label}」纸带宽度 ${unit.strip.widthMm} mm 低于材料下限 ${doc.fabrication.minStripWidthMm} mm`,
        hint: '增大宽度或降低 FabricationProfile 的下限（需实物验证）',
      });
    }
    // 单元在自身平面内自交（06-form-space.md §10 第 1 条）。
    // {p/q} 星形框就是这种情况：交点处两条纸带是同一个平面上的两条线，
    // 标称分离量恰好是 0，山脊朝外时无论纸带多窄都让不开。
    // 这不是「净空不够」——它没有可调的参数，所以在这里就直接判死，
    // 而不是让它走到最后以一句 vfold/outward-infeasible 出现。
    if (unit.family === 'strip-frame') {
      const selfCrossings = framePlanarSelfIntersections(unit.path);
      if (selfCrossings > 0) {
        diagnostics.push({
          code: 'unit/self-intersecting',
          severity: 'error',
          confidence: 'checked',
          message: `单元「${unit.label}」在自身平面内自交 ${selfCrossings} 处：`
            + '交点上两条纸带的标称分离量是 0，V 折让不开（位移只作用于预览）',
          hint: '要星形外观请改用尖角多边形（顶点交替落在内外两个半径上的简单闭合多边形）；'
            + '{p/q} 里 gcd(p,q) > 1 的复合星形请拆成同一族的多层多边形，每层一个相位',
        });
      }
    }
  }
  // 轨道相容律（06-form-space.md §3）：锚点轴阶 n 不整除边数 p 时，
  // 同一个锚点上会留下 n 份互相旋转的副本，实例数从锚点数跳到群阶。
  // 这不是非法构型，但在当前尺寸域里必然自穿，所以必须显式提示而不是静默生成。
  for (const placement of doc.placements) {
    const axisOrder = ANCHOR_AXIS_ORDER[placement.anchorDomain];
    if (axisOrder === null) continue;
    const anchorCount = anchorsFor(carrier.mesh, placement.anchorDomain).length;
    for (const layer of placement.layers) {
      const unit = unitById.get(layer.unitId);
      if (!unit || isSkeletonPath(unit.path)) continue;
      // 相容律读的是**单元自身的旋转对称阶**，不是顶点数：
      // 菱形有 4 个顶点但只有 2 阶对称（06-form-space.md §3）。
      const order = frameRotationalOrder(unit.path);
      if (isOrbitFolded(placement.anchorDomain, order)) continue;
      const count = instances.filter(
        (i) => i.placementId === placement.id && i.layerId === layer.id,
      ).length;
      const shape = unit.path.kind === 'regular-polygon'
        ? `正 ${unit.path.sides} 边形`
        : `单元「${unit.label}」（${unit.path.verticesMm.length} 个顶点，${order} 阶旋转对称）`;
      diagnostics.push({
        code: 'placement/orbit-not-folded',
        severity: 'warning',
        confidence: 'checked',
        message: `${shape}放在 ${placement.anchorDomain} 锚点（${axisOrder} 次轴）上不相容：`
          + `旋转对称阶 ${order} 不是 ${axisOrder} 的倍数，`
          + `每个锚点留下 ${axisOrder} 份互相旋转的副本，共 ${count} 个实例（折叠时应为 ${anchorCount} 个）`,
        hint: unit.path.kind === 'regular-polygon'
          ? `换成该锚点域相容的边数（${compatibleSides(placement.anchorDomain, 3, 12).join(' / ')}），`
            + '或改用其他锚点域；也可以明确保留完整轨道，但必须自己通过净空检查'
          : `改用轴阶整除 ${order} 的锚点域，或换一个旋转对称阶是 ${axisOrder} 的倍数的单元；`
            + '也可以明确保留完整轨道，但必须自己通过净空检查',
      });
    }
  }
  // 跨族关系（06-form-space.md §7 第 1 条）。交叉与净空是在全体实例上跑的，
  // 「外层套在外面」与「外层穿过内层」在那些诊断里长得一样，只有 lk 能分开。
  const labelOfFamily = new Map(compound.families.map((f) => [f.placementId, f.label]));
  for (const link of compound.links) {
    const [la, lb] = [labelOfFamily.get(link.a) ?? link.a, labelOfFamily.get(link.b) ?? link.b];
    if (link.degenerate) {
      diagnostics.push({
        code: 'compound/linking-degenerate',
        severity: 'error',
        confidence: 'checked',
        message: `「${la}」与「${lb}」之间有中心线相交：lk 在相交构型上无定义，这个组合不是一个结构`,
        hint: '改变外层的相位、尺寸或轴距把两族的中心线分开',
      });
      continue;
    }
    if (link.comparedPairs === 0) continue; // 两侧都是开口纸带，lk 无从谈起
    if (link.linkedPairs === 0) {
      diagnostics.push({
        code: 'compound/families-not-linked',
        severity: 'warning',
        confidence: 'checked',
        message: `「${la}」与「${lb}」跨族 lk 全为 0`
          + `（${link.crossingCount} 处跨族交叉）：两族多半只是套在一起，不是一个复合体`,
        hint: 'lk = 0 不能反证未链接，但配合交叉数它足以说明「外层套在外面」；'
          + '减小外层轴距或增大外层尺寸，让外层真的穿过内层',
      });
      continue;
    }
    const partial = link.aLinkedInstances < link.comparedInstancesA
      || link.bLinkedInstances < link.comparedInstancesB;
    diagnostics.push({
      code: 'compound/families-linked',
      severity: partial ? 'warning' : 'info',
      confidence: 'checked',
      message: `「${la}」与「${lb}」互锁：${link.linkedPairs}/${link.comparedPairs} 对回路 lk ≠ 0`
        + `（谱 ${formatFamilyHistogram(link)}），`
        + `${la} 有 ${link.aLinkedInstances}/${link.comparedInstancesA} 个实例、`
        + `${lb} 有 ${link.bLinkedInstances}/${link.comparedInstancesB} 个实例参与`,
      hint: partial
        ? '有实例没有与另一族互锁：它们靠邻居撑着，取下来不会散但也没锁住，检查是否要调整相对相位'
        : undefined,
    });
  }
  for (const conflict of parity.conflicts) {
    diagnostics.push({
      code: 'weave/parity-conflict',
      severity: 'error',
      confidence: 'checked',
      message: conflict.message,
      crossingKeys: conflict.chain,
      hint: '手动翻转链上的一处交叉，或把交织模式改为「不交替」',
    });
  }
  // 同类问题按实例聚合：诊断面板要能读，不是把同一句话重复几十遍
  if (weave.overlaps.length > 0) {
    const worst = weave.overlaps.reduce((a, b) => (b.slope > a.slope ? b : a));
    const affected = new Set(weave.overlaps.map((o) => o.instanceIndex));
    diagnostics.push({
      code: 'weave/crossings-too-dense',
      severity: 'warning',
      confidence: 'heuristic',
      message: `${affected.size} 个实例上共有 ${weave.overlaps.length} 处交叉过密：最紧一处间距 ${worst.gapMm.toFixed(1)} mm，需要的位移斜率 ${(worst.slope * 100).toFixed(0)}%`,
      crossingKeys: [...worst.crossingKeys],
      instanceIds: [...affected].map((i) => instances[i]?.id).filter(Boolean) as string[],
      hint: '增大径向偏移、减小纸带宽度或减少交叉密度',
    });
  }
  // 段重合 = 融合（06-form-space.md §13）。这不是碰撞：两条纸带整段叠在一起，
  // 说明实物上只有一条，若干实例因此被共用的杆件绑成了一个刚体。
  // 结构是成立的（FIT 就落在这样一个点上），但**文档写法**不对——
  // 当前这份文档会为每根共用杆生成两条纸带，BOM 与模板都会翻倍。
  if (fusion.anyFusion) {
    const fused = fusion.components.filter((c) => c.fusedByCoincidence);
    const members = fused.reduce((n, c) => n + c.memberIndices.length, 0);
    diagnostics.push({
      code: 'structure/components-fused',
      severity: 'warning',
      confidence: 'checked',
      message: `${fusion.mergedSegmentCount} 处中心线整段重合：${members} 个实例被共用杆件`
        + `绑成 ${fused.length} 个刚性分量（端点最大偏差 ${fusion.maxResidualMm.toFixed(3)} mm，`
        + `容差 ${fusion.toleranceMm.toFixed(3)} mm）。这是一个成立的结构，`
        + '但当前文档会为每根共用杆各生成一条纸带，BOM 与模板因此翻倍',
      instanceIds: fused[0]?.memberIds.slice(0, 2),
      hint: '把这些实例改写成一个多回路单元（共用杆只画一次）；'
        + '净空与 lk 已经按融合后的分量判定，不必去调宽度或相位'
        // 融合出来的复合体（例如 FIT）上下关系是几何本身给定的，没有自由度。
        // 强行要求沿每根杆严格交替无解，parity 求解器会放弃并留下几十条冲突，
        // 位移再把纸带推得满是 Z 字弯、闭环扭转上百度——那一堆现象的**唯一**原因
        // 是这个模式，与融合无关。不接这一句的话，用户看到的是几十条 parity 冲突
        // 加几十条 closure/twist，没有一条指向真正该改的那个开关。
        + (doc.weave.mode === 'alternating'
          ? '。另外：交织模式是「交替上下」，而融合出来的复合体上下关系由几何本身给定、'
            + '没有自由度，强行交替无解——先把它改成「不交替」，'
            + 'parity 冲突与闭环扭转会一并消失'
          : ''),
    });
  }
  // 两条不同实例的中心线真的相交（06-form-space.md §10 第 3 条）。
  // 五个互穿立方体、五个互穿八面体就是这样：它们的棱在标称位置上两两相交，
  // 距离恰好是 0，任何纸带宽度都让不开。这是**构型本身**的性质，
  // 不是「净空差一点」，所以要单独说清楚——否则用户会一直去调宽度。
  //
  // 同一个刚性分量内部的 0 不在此列：它要么是共用杆被数了两遍（融合），
  // 要么是单元自己相邻两棱在顶点上相接。两者都由上面那条诊断负责，
  // 在这里再判一次「任何宽度都做不出来」就是把一个成立的结构判死。
  // 单元自身平面内的自交由 unit/self-intersecting 负责，这里只看跨分量的。
  const sameComponent = (a: number, b: number): boolean => {
    const ca = fusion.componentOfInstance.get(instances[a]?.index ?? -1);
    const cb = fusion.componentOfInstance.get(instances[b]?.index ?? -1);
    return ca !== undefined && ca === cb;
  };
  const intersecting = crossings.filter(
    (c) => c.a !== c.b && c.distanceMm < 1e-6 && !sameComponent(c.a, c.b),
  );
  if (intersecting.length > 0) {
    const pairs = new Set(intersecting.map((c) => `${c.a}|${c.b}`));
    diagnostics.push({
      code: 'collision/centerlines-intersect',
      severity: 'error',
      confidence: 'checked',
      message: `${pairs.size} 对实例的中心线在 ${intersecting.length} 处真正相交（距离 0）：`
        + '这个构型在任何纸带宽度下都做不出来，调宽度或 V 折都没有用',
      instanceIds: [instances[intersecting[0].a]?.id, instances[intersecting[0].b]?.id]
        .filter(Boolean) as string[],
      point: intersecting[0].pa,
      hint: '改变相位、尺寸或轴距把中心线分开；'
        + '直接由现成多面体的棱派生的骨架（立方体、八面体）在十二面体群下必然落在这里，'
        + '要避开它需要「一条一般位置的棱在群作用下的轨道」，那是另一种单元',
    });
  }
  const overlapViolations = clearance.violations.filter((v) => v.kind === 'non-design-overlap');
  if (overlapViolations.length > 0) {
    const worst = overlapViolations.reduce((a, b) => (b.clearanceMm < a.clearanceMm ? b : a));
    const pairs = new Set(overlapViolations.map((v) => `${v.a}|${v.b}`));
    diagnostics.push({
      code: 'collision/non-design',
      severity: 'error',
      confidence: 'heuristic',
      message: `${pairs.size} 对实例存在非设计性重叠，最严重处纸面互相侵入 ${Math.abs(worst.clearanceMm).toFixed(2)} mm`,
      instanceIds: [instances[worst.a]?.id, instances[worst.b]?.id].filter(Boolean) as string[],
      point: worst.point,
      hint: '增大径向偏移、缩小单元尺寸或减小纸带宽度',
    });
  }
  const tightCrossings = clearance.violations.filter((v) => v.kind === 'crossing-too-tight');
  if (tightCrossings.length > 0) {
    const worst = tightCrossings.reduce((a, b) => (b.clearanceMm < a.clearanceMm ? b : a));
    diagnostics.push({
      code: 'clearance/crossing',
      severity: 'warning',
      confidence: 'heuristic',
      message: `${tightCrossings.length} 处交叉的净空不足，最紧一处差 ${Math.abs(worst.clearanceMm).toFixed(2)} mm（需 ${worst.requiredMm.toFixed(2)} mm）`,
      instanceIds: [instances[worst.a]?.id, instances[worst.b]?.id].filter(Boolean) as string[],
      point: worst.point,
      hint: '把 V 折二面角折得更小（折槽更深、横向更窄）、减小安全间隙，或调整相位让交叉更接近正交',
    });
  }
  const parallelMisses = nearMisses.filter((m) => m.reason === 'too-parallel' && m.distanceMm < m.requiredMm);
  if (parallelMisses.length > 0) {
    diagnostics.push({
      code: 'collision/near-parallel',
      severity: 'warning',
      confidence: 'heuristic',
      message: `有 ${parallelMisses.length} 处近平行贴靠未被判定为交叉，可能是贴合或碰撞`,
      point: parallelMisses[0].point,
      hint: '降低 minCrossingAngle 让它成为交叉，或调整相位避开',
    });
  }
  if (weave.maxDisplacementMm > DISPLACEMENT_NOTICE_MM) {
    diagnostics.push({
      code: 'weave/displacement-notice',
      severity: 'info',
      confidence: 'checked',
      message: `交织位移最大 ${weave.maxDisplacementMm.toFixed(2)} mm；模板使用标称中性面，实物需按此量留余`,
    });
  }
  if (crossings.length > 0) {
    const angleDeg = metricAngleDeg(doc);
    const { lateralMm, depthMm } = foldSectionSize(angleDeg * DEG, maxHalfWidth(doc));
    const allOutward = doc.units.every((u) => u.strip.vFold.orientation === 'outward');
    diagnostics.push({
      code: 'vfold/profile',
      severity: 'info',
      confidence: 'checked',
      message: `纸带沿中心线折成 V 形（二面角 ${angleDeg.toFixed(0)}°，槽深 ${depthMm.toFixed(2)} mm、`
        + `横向半宽 ${lateralMm.toFixed(2)} mm）；`
        + (allOutward
          ? `山脊统一朝外、全长不翻转，交叉处最紧的一处还余 ${minOf(foldMargins).toFixed(2)} mm`
          : `折向沿纸带翻转 ${fold.flipCount} 次，交叉处两条纸带各自朝远离对方的一侧折开`),
      hint: allOutward
        ? '模板上的中心折线是这条 V 折：整条纸带一个折向，山脊朝球外'
        : '模板上的中心折线是这条 V 折；折向翻转位置写在对应实例的放置步骤里',
    });
  }
  // 山脊统一朝外时避让完全来自标称间距：不够就是折不出来，位移只作用于预览救不了实物。
  const outwardShortfalls = crossings
    .map((c, i) => ({ c, i, margin: foldMargins[i] }))
    .filter(({ c, margin }) => margin < 0
      && (unitOf(c.a).strip.vFold.orientation === 'outward'
        || unitOf(c.b).strip.vFold.orientation === 'outward'));
  if (outwardShortfalls.length > 0) {
    const worst = outwardShortfalls.reduce((a, b) => (b.margin < a.margin ? b : a));
    diagnostics.push({
      code: 'vfold/outward-infeasible',
      severity: 'error',
      confidence: 'checked',
      message: `${outwardShortfalls.length} 处交叉在「山脊统一朝外」下让不开：最紧一处需要 `
        + `${weave.requiredSeparationMm[worst.i].toFixed(2)} mm，标称几何只有 `
        + `${Math.abs(worst.c.signedSeparationMm).toFixed(2)} mm（差 ${Math.abs(worst.margin).toFixed(2)} mm）`,
      crossingKeys: [worst.c.key],
      instanceIds: [instances[worst.c.a]?.id, instances[worst.c.b]?.id].filter(Boolean) as string[],
      point: worst.c.pa,
      hint: '增大单元边长把交叉推开、减小纸带宽度或减小 V 折二面角；'
        + '也可以把折向策略改为「逐交叉翻转」，用 crimp 换更小的间距要求',
    });
  }
  if (fold.conflicts.length > 0) {
    const worst = fold.conflicts.reduce((a, b) => (b.roomMm < a.roomMm ? b : a));
    diagnostics.push({
      code: 'vfold/flip-too-tight',
      severity: 'warning',
      confidence: 'heuristic',
      message: `${fold.conflicts.length} 处折向翻转的可用弧长不足，最紧一处只有 ${worst.roomMm.toFixed(1)} mm`
        + `（需要 ${MIN_FLIP_ROOM_MM} mm 才能把纸摊平再折回去）`,
      crossingKeys: [...worst.crossingKeys],
      instanceIds: [instances[worst.instanceIndex]?.id].filter(Boolean) as string[],
      hint: '减少交叉密度、增大边长，或手动翻转其中一处交叉的上下关系',
    });
  }
  if (crossings.length === 0) {
    diagnostics.push({
      code: 'weave/no-crossings',
      severity: 'info',
      confidence: 'checked',
      message: '当前参数下单元互不交叉，属于「摆放」而非交织结构',
    });
  }

  const totalStripLengthMm = nominalPaths.reduce((sum, p) => sum + p.totalLengthMm, 0);
  const paperAreaMm2 = nominalPaths.reduce((sum, p) => sum + p.totalLengthMm * p.halfWidthMm * 2, 0);
  const triangleCount = meshes.reduce((sum, m) => sum + m.triangleCount, 0);
  const ended = typeof performance !== 'undefined' ? performance.now() : Date.now();

  const metrics: ModelMetrics = {
    instanceCount: instances.length,
    triangleCount,
    crossingCount: crossings.length,
    totalStripLengthMm,
    paperAreaMm2,
    minNonDesignClearanceMm: clearance.minNonDesignClearanceMm,
    minCrossingClearanceMm: clearance.minCrossingClearanceMm,
    maxDisplacementMm: weave.maxDisplacementMm,
    vFoldAngleDeg: metricAngleDeg(doc),
    vFoldDepthMm: foldSectionSize(metricAngleDeg(doc) * DEG, maxHalfWidth(doc)).depthMm,
    foldFlipCount: fold.flipCount,
    maxCrossingSeparationMm: separations.length > 0 ? Math.max(...separations) : 0,
    minCrossingFoldMarginMm: foldMargins.length > 0 ? minOf(foldMargins) : 0,
    crossFamilyLinkedPairs: compound.links.reduce((n, l) => n + l.linkedPairs, 0),
    buildMs: ended - started,
  };

  return {
    documentId: doc.id,
    carrier,
    anchors,
    instances,
    unitGeometries,
    nominalPaths,
    planeNormals,
    displacedPolylines,
    displacedPaths,
    crossings,
    nearMisses,
    parity,
    weave,
    fold,
    clearance,
    compound,
    fusion,
    outlines,
    meshes,
    diagnostics,
    metrics,
    geometryLevel: hasErrors(diagnostics) ? 'preview-only' : 'geometry-checked',
  };
}

const minOf = (xs: readonly number[]): number => xs.reduce((a, b) => Math.min(a, b), Infinity);

/**
 * 实例的「朝外」方向：中心线质心相对球心的方向。
 * 质心落在球心上（例如过原点的大回路）时退化，改用纸面法向本身，
 * 这时 outwardFoldSign 会给出确定但任意的一侧——由诊断里的净空来兜底。
 */
function outwardDirectionOf(points: readonly Vec3[], planeNormal: Vec3): Vec3 {
  let acc: Vec3 = [0, 0, 0];
  for (const p of points) acc = [acc[0] + p[0], acc[1] + p[1], acc[2] + p[2]];
  const centroid: Vec3 = [acc[0] / points.length, acc[1] / points.length, acc[2] / points.length];
  const len = Math.hypot(centroid[0], centroid[1], centroid[2]);
  return len < 1e-6 ? planeNormal : [centroid[0] / len, centroid[1] / len, centroid[2] / len];
}

/** 指标只有一个数位，多单元时取「折得最浅」的那个（最保守） */
function metricAngleDeg(doc: PaperBallDocument): number {
  return doc.units.reduce((best, u) => Math.max(best, u.strip.vFold.angleDeg), 0);
}

function maxHalfWidth(doc: PaperBallDocument): number {
  return doc.units.reduce((best, u) => Math.max(best, u.strip.widthMm / 2), 0);
}
