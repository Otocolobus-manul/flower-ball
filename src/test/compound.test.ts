/**
 * 组合（多族 placement）的固化测试（06-form-space.md §7）。
 *
 * 这里钉死的是三条结论，每一条都不是「多加一个 placement」能自动得到的：
 * 1. 跨族 lk 把「外层穿过内层」与「外层只是套在外面」分开——两者的交叉数与净空长得一样；
 * 2. 族级调色板偏移让「内层一色、外层一色」是一个控制项；
 * 3. 装配顺序按族从内到外，互锁的后一族必须以展开状态穿进去。
 */
import { describe, expect, it } from 'vitest';
import { createCompoundDocument, createDefaultDocument, migrateDocument } from '../domain/document.ts';
import { buildModel } from '../kernel/build.ts';
import { buildFabricationPlan } from '../fabrication/plan.ts';
import { analyzeCompound, familyAssemblyOrder } from '../kernel/compound.ts';
import { buildCarrier } from '../kernel/carriers.ts';
import { buildPlacements } from '../kernel/placement.ts';
import { nominalEdgeLengthMm, scaleFrameToEdgeLength } from '../kernel/stripFrame.ts';
import type { PaperBallDocument, StripFrameUnit } from '../domain/types.ts';

const doc = createCompoundDocument('compound-test');
const model = buildModel(doc);
const plan = buildFabricationPlan(doc, model, { now: '2026-01-01T00:00:00.000Z' });

/**
 * 「外层只是套在外面」的对照组：φ = 40°、s = 0.9、d = 0.85。
 * 它跨族有 240 处交叉候选、非设计净空还是**正的**，光看这两个量会以为是复合体，
 * 但跨族 lk 全为 0——两族在拓扑上分得开。这正是 §7 第 1 条要区分的那种情况。
 */
function nestedOnly(): PaperBallDocument {
  const [inner, outer] = doc.placements;
  return {
    ...doc,
    units: [doc.units[0], {
      ...(doc.units[1] as StripFrameUnit),
      path: { kind: 'regular-polygon', sides: 3, edgeLengthMm: 124.7 },
    }],
    placements: [inner, {
      ...outer,
      layers: [{ ...outer.layers[0], phaseDeg: 40, radialOffsetMm: -12 }],
    }],
  };
}

describe('§7 第 1 条 跨族 linking number', () => {
  it('预设是两族 32 个实例：12 个五边形 + 20 个三角形', () => {
    const families = model.compound.families;
    expect(families).toHaveLength(2);
    expect(families.map((f) => f.instanceCount)).toEqual([12, 20]);
    expect(model.metrics.instanceCount).toBe(32);
  });

  it('跨族确有互锁：每个五边形锁 5 个三角形、每个三角形锁 3 个五边形', () => {
    const link = model.compound.links[0];
    expect(link.degenerate).toBe(false);
    // 60 = 12 × 5 = 20 × 3，正是十二面体的面-顶点关联数
    expect(link.linkedPairs).toBe(60);
    expect(link.comparedPairs).toBe(12 * 20);
    // 每个实例都参与：没有哪一片只是靠邻居撑着
    expect(link.aLinkedInstances).toBe(link.comparedInstancesA);
    expect(link.bLinkedInstances).toBe(link.comparedInstancesB);
    expect(model.metrics.crossFamilyLinkedPairs).toBe(60);
  });

  it('「套在外面」与「穿过去」的交叉数和净空长得一样，只有 lk 能分开', () => {
    const nested = buildModel(nestedOnly());
    const link = nested.compound.links[0];
    // 跨族一堆交叉候选，净空还是正的——光看这两个量得出的结论会是
    // 「这是一个复合体」，而 lk 说它不是
    expect(link.crossingCount).toBe(240);
    expect(nested.metrics.minNonDesignClearanceMm).toBeGreaterThan(0);
    expect(link.linkedPairs).toBe(0);
    expect(nested.diagnostics.map((d) => d.code)).toContain('compound/families-not-linked');
    // 而真正互锁的那份不报这条，报的是互锁的信息
    expect(model.diagnostics.map((d) => d.code)).toContain('compound/families-linked');
    expect(model.diagnostics.map((d) => d.code)).not.toContain('compound/families-not-linked');
  });

  it('单族文档不付跨族计算的钱，也不产生跨族诊断', () => {
    const single = buildModel(createDefaultDocument());
    expect(single.compound.families).toHaveLength(1);
    expect(single.compound.links).toHaveLength(0);
    expect(single.metrics.crossFamilyLinkedPairs).toBe(0);
    expect(single.diagnostics.every((d) => !d.code.startsWith('compound/'))).toBe(true);
  });

  it('开口纸带（骨架棱）上 lk 无定义，只统计不判定', () => {
    // 用 FIT 的实例冒充一族：它们都是开口纸带
    const fitLike = buildPlacements(doc, buildCarrier(doc.carrier.family, doc.carrier.circumradiusMm));
    const opened = fitLike.instances.map((i) => (i.placementId === 'placement_triangles'
      ? { ...i, closed: false }
      : i));
    const report = analyzeCompound(doc.placements, opened, []);
    const link = report.links[0];
    expect(link.comparedPairs).toBe(0);
    expect(link.undefinedPairs).toBe(12 * 20);
    expect(link.linkedPairs).toBe(0);
  });
});

describe('§7 第 2 条 跨族配色', () => {
  it('族级偏移让内层一色、外层一色，两族的色位不重叠', () => {
    const colorsOf = (placementId: string): Set<number> => new Set(
      model.instances.filter((i) => i.placementId === placementId).map((i) => i.colorIndex),
    );
    expect([...colorsOf('placement_pentagons')]).toEqual([0]);
    expect([...colorsOf('placement_triangles')]).toEqual([2]);
    // BOM 因此也是分开的两行，各自一种颜色
    const codes = plan.billOfMaterials.map((b) => `${b.quantity}×${b.colorHex}`);
    expect(new Set(codes).size).toBe(2);
    expect(plan.billOfMaterials.reduce((n, b) => n + b.quantity, 0)).toBe(32);
  });

  it('0.4.0 文档迁入 0.5.0 后配色逐字不变', () => {
    const legacy = JSON.parse(JSON.stringify(createDefaultDocument())) as Record<string, unknown>;
    legacy.schemaVersion = '0.4.0';
    for (const p of legacy.placements as Record<string, unknown>[]) {
      delete p.label;
      delete p.colorOffset;
    }
    const migrated = migrateDocument(legacy);
    expect(migrated.placements[0].colorOffset).toBe(0);
    expect(migrated.placements[0].label).toBe('族 1');
    expect(buildModel(migrated).instances.map((i) => i.colorIndex))
      .toEqual(buildModel(createDefaultDocument()).instances.map((i) => i.colorIndex));
  });
});

describe('§7 第 3 条 装配顺序', () => {
  it('族的顺序按中心线平均半径从内到外', () => {
    const order = familyAssemblyOrder(model.compound);
    expect(order.map((f) => f.placementId)).toEqual(['placement_pentagons', 'placement_triangles']);
    expect(order[0].meanRadiusMm).toBeLessThan(order[1].meanRadiusMm);
  });

  it('装配步骤先做完整个内层再开始外层，不按 z 高度交替', () => {
    const familyOf = new Map(model.instances.map((i) => [i.id, i.placementId]));
    const sequence = plan.assemblySteps
      .flatMap((s) => s.involvedInstanceIds)
      .map((id) => familyOf.get(id))
      .filter(Boolean);
    const firstOuter = sequence.indexOf('placement_triangles');
    const lastInner = sequence.lastIndexOf('placement_pentagons');
    expect(firstOuter).toBeGreaterThan(lastInner);
  });

  it('互锁的后一族被标成 thread，并说明必须展开着穿进去', () => {
    const header = plan.assemblySteps.find((s) => s.title.includes('开始「外层三角形」'));
    expect(header?.action).toBe('thread');
    expect(header?.detail).toContain('互锁');
    expect(header?.detail).toContain('展开');
    // 外层的每条纸带也是 thread 而不是 place
    const outerPlace = plan.assemblySteps.filter(
      (s) => s.title.startsWith('放置') && s.title.includes('外层三角形'),
    );
    expect(outerPlace).toHaveLength(20);
    expect(outerPlace.every((s) => s.action === 'thread')).toBe(true);
  });

  it('顺序理由写进警告，且明确它是启发式而不是可达性证明', () => {
    const note = plan.diagnostics.find((d) => d.message.includes('多族装配顺序'));
    expect(note?.severity).toBe('warning');
    expect(note?.message).toContain('内层五边形');
    expect(note?.message).toContain('启发式');
  });
});

describe('§5.2 的尺寸后果：组合逼出了更大的球', () => {
  it('预设在 R = 80 mm 上可制作，缩回 R = 48 mm 就折不出来', () => {
    expect(doc.carrier.circumradiusMm).toBe(80);
    expect(plan.validationSummary.level).toBe('fabrication-candidate');
    expect(model.metrics.minCrossingFoldMarginMm).toBeGreaterThan(0);

    // 同一个形状线性缩回默认半径：纸带宽不变，折向余量就变负
    const k = 48 / 80;
    const shrunk: PaperBallDocument = {
      ...doc,
      carrier: { ...doc.carrier, circumradiusMm: 48 },
      units: doc.units.map((u) => ({
        ...(u as StripFrameUnit),
        path: scaleFrameToEdgeLength(
          (u as StripFrameUnit).path,
          Math.round(nominalEdgeLengthMm(u.path) * k * 10) / 10,
        ),
      })),
      placements: doc.placements.map((p) => ({
        ...p,
        layers: p.layers.map((l) => ({ ...l, radialOffsetMm: l.radialOffsetMm * k })),
      })),
    };
    const small = buildModel(shrunk);
    // 结构没变（还是同一组互锁关系），变的只是能不能用 5.5 mm 的纸带折出来
    expect(small.metrics.crossFamilyLinkedPairs).toBe(60);
    expect(small.metrics.minCrossingFoldMarginMm).toBeLessThan(0);
    expect(small.diagnostics.map((d) => d.code)).toContain('vfold/outward-infeasible');
  });
});
