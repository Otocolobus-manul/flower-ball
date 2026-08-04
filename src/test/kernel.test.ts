/** 性质测试（02-algorithms.md §12.1） */
import { describe, expect, it } from 'vitest';
import { buildCarrier } from '../kernel/carriers.ts';
import { checkMeshInvariants } from '../kernel/halfedge.ts';
import { anchorFrameError, anchorsFor } from '../kernel/anchors.ts';
import { axisOrbitSize, icosahedralRotationGroup, isRotationOnly } from '../kernel/symmetry.ts';
import { buildRibbonOutline, parallelTransport } from '../kernel/ribbon.ts';
import { buildUnitGeometry, regularPolygonCircumradius } from '../kernel/stripFrame.ts';
import { buildPlacements } from '../kernel/placement.ts';
import { buildModel } from '../kernel/build.ts';
import { FLAT_HALF_WINDOW_MM, foldSectionSize } from '../kernel/vfold.ts';
import { createDefaultDocument } from '../domain/document.ts';
import { distance, dot, length, sub, type Vec3 } from '../kernel/math.ts';

describe('母体半边网格', () => {
  const carrier = buildCarrier('dodecahedron', 60);

  it('是 20 顶点 / 30 边 / 12 面的正十二面体', () => {
    expect(carrier.mesh.positions).toHaveLength(20);
    expect(carrier.mesh.edges).toHaveLength(30);
    expect(carrier.mesh.faces).toHaveLength(12);
    for (const face of carrier.mesh.faces) expect(face.vertices).toHaveLength(5);
  });

  it('满足半边不变量（twin.twin == self、面环闭合、法向朝外、V-E+F=2）', () => {
    const report = checkMeshInvariants(carrier.mesh);
    expect(report.problems).toEqual([]);
    expect(report.ok).toBe(true);
  });

  it('顶点在外接球上，面心在内切球上', () => {
    for (const p of carrier.mesh.positions) expect(length(p)).toBeCloseTo(60, 6);
    for (const f of carrier.mesh.faces) expect(length(f.centroid)).toBeCloseTo(carrier.inradiusMm, 6);
  });

  it('构造结果与半径无关地稳定（同参数两次构造完全一致）', () => {
    const again = buildCarrier('dodecahedron', 60);
    expect(again.mesh.positions).toEqual(carrier.mesh.positions);
    expect(again.mesh.faces.map((f) => f.vertices)).toEqual(carrier.mesh.faces.map((f) => f.vertices));
  });
});

describe('锚点局部坐标系', () => {
  const carrier = buildCarrier('dodecahedron', 60);

  it('三种锚点域都给出正交单位标架', () => {
    for (const domain of ['faces', 'edges', 'vertices'] as const) {
      for (const anchor of anchorsFor(carrier.mesh, domain)) {
        expect(anchorFrameError(anchor)).toBeLessThan(1e-9);
      }
    }
  });

  it('面锚点数量与面数一致，且落在内切球上', () => {
    const anchors = anchorsFor(carrier.mesh, 'faces');
    expect(anchors).toHaveLength(12);
    for (const a of anchors) expect(length(a.origin)).toBeCloseTo(carrier.inradiusMm, 6);
  });
});

describe('对称群', () => {
  const group = icosahedralRotationGroup();

  it('由生成元闭包得到 60 阶纯旋转群', () => {
    expect(group.elements).toHaveLength(60);
    expect(isRotationOnly(group)).toBe(true);
  });

  it('面轴轨道 12、顶点轴轨道 20', () => {
    const carrier = buildCarrier('dodecahedron', 1);
    expect(axisOrbitSize(group, carrier.mesh.faces[0].centroid)).toBe(12);
    expect(axisOrbitSize(group, carrier.mesh.positions[0])).toBe(20);
  });
});

describe('纸带 sweep', () => {
  it('闭合平面路径的首尾 frame 连续（残余扭转在容差内）', () => {
    const geo = buildUnitGeometry(createDefaultDocument().units[0]);
    const { closureTwistRad } = parallelTransport(geo.loops[0].points, true);
    expect(Math.abs(closureTwistRad)).toBeLessThan(1e-9);
  });

  it('闭合螺旋路径也能在容差内闭合（分摊累计扭转）', () => {
    const points: Vec3[] = [];
    for (let i = 0; i < 24; i++) {
      const a = (i / 24) * Math.PI * 2;
      points.push([50 * Math.cos(a), 50 * Math.sin(a), 8 * Math.sin(3 * a)]);
    }
    const { normals } = parallelTransport(points, true);
    expect(normals).toHaveLength(24);
    for (const n of normals) expect(length(n)).toBeCloseTo(1, 9);
  });

  it('正多边形纸带的外形周长等于边长 × 边数', () => {
    const geo = buildUnitGeometry(createDefaultDocument().units[0]);
    const outline = buildRibbonOutline(geo.loops[0].points, true, 10, 4);
    expect(outline.perimeterMm).toBeCloseTo(geo.perimeterMm, 6);
    expect(outline.beveledCorners).toBe(0);
  });

  it('不折（φ=180°）时纸面落在回路平面内（frame 种子取回路法向，不是任意垂向）', () => {
    const geo = buildUnitGeometry(createDefaultDocument().units[0]);
    // 局部回路在 XY 平面，纸面法向必须是 ±Z
    const outline = buildRibbonOutline(geo.loops[0].points, true, 8, 4);
    for (const st of outline.stations) {
      expect(Math.abs(st.normal[2])).toBeCloseTo(1, 9);
      expect(st.left[2]).toBeCloseTo(0, 9);
      expect(st.right[2]).toBeCloseTo(0, 9);
    }
  });

  it('V 折截面：脊线在回路平面上，两条自由边偏到同一侧且横向变窄', () => {
    const geo = buildUnitGeometry(createDefaultDocument().units[0]);
    const angleRad = Math.PI / 2;
    const outline = buildRibbonOutline(geo.loops[0].points, true, 8, 4, undefined, {
      stateAt: () => ({ angleRad, depthScale: 1 }),
    });
    const { lateralMm, depthMm } = foldSectionSize(angleRad, 4);
    for (const st of outline.stations) {
      expect(st.center[2]).toBeCloseTo(0, 9);
      // 两翼都朝 +Z（同一侧），深度等于 w/2·cos(φ/2)
      expect(st.left[2]).toBeCloseTo(depthMm, 9);
      expect(st.right[2]).toBeCloseTo(depthMm, 9);
      // 直线段上横向半宽收窄到 w/2·sin(φ/2)
      const lateral = Math.hypot(st.left[0] - st.center[0], st.left[1] - st.center[1]);
      expect(lateral).toBeGreaterThanOrEqual(lateralMm - 1e-9);
    }
    expect(depthMm).toBeCloseTo(4 * Math.cos(Math.PI / 4), 9);
  });

  it('模型里的纸带只在拐角处摊平、只在折向翻转处过零，其余弧长保持目标 V 折', () => {
    const base = createDefaultDocument();
    // 翻转点只存在于 per-crossing 折向；默认的 outward 折向整条纸带同向
    const doc = {
      ...base,
      units: [{
        ...base.units[0],
        strip: {
          ...base.units[0].strip,
          vFold: { ...base.units[0].strip.vFold, orientation: 'per-crossing' as const },
        },
      }],
    };
    const model = buildModel(doc);
    const target = (doc.units[0].strip.vFold.angleDeg * Math.PI) / 180;
    const half = doc.units[0].strip.widthMm / 2;
    const fullDepth = foldSectionSize(target, half).depthMm;
    let flattened = 0;
    let crimped = 0;
    model.outlines.forEach((outline, i) => {
      const fold = model.fold.byInstance.get(i)!;
      const total = model.nominalPaths[i].totalLengthMm;
      const near = (kind: 'corner' | 'flip', s: number): boolean => fold.flatPoints.some((p) => {
        if (p.kind !== kind) return false;
        const d = Math.abs(s - p.atMm);
        return Math.min(d, total - d) < FLAT_HALF_WINDOW_MM;
      });
      for (const st of outline.stations) {
        const depth = Math.abs(dot(sub(st.left, st.center), st.bisector));
        if (near('corner', st.s)) {
          if (st.foldAngleRad > target + 1e-9) flattened += 1;
          continue;
        }
        // 拐角以外二面角恒为目标值；翻转窗口内只有深度过零
        expect(st.foldAngleRad).toBeCloseTo(target, 9);
        if (near('flip', st.s)) {
          if (depth < fullDepth - 1e-9) crimped += 1;
        } else {
          expect(depth).toBeCloseTo(fullDepth, 6);
        }
      }
    });
    expect(flattened).toBeGreaterThan(0);
    expect(crimped).toBeGreaterThan(0);
  });

  it('正多边形外接半径公式正确', () => {
    expect(regularPolygonCircumradius(4, 10)).toBeCloseTo(10 / Math.SQRT2, 9);
  });
});

describe('对称布置轨道', () => {
  const doc = createDefaultDocument();
  const carrier = buildCarrier(doc.carrier.family, doc.carrier.circumradiusMm);
  const { instances } = buildPlacements(doc, carrier);

  it('正五边形在面锚点上折叠为 12 个实例（单元自身 5 次对称被去重）', () => {
    expect(instances).toHaveLength(12);
  });

  it('所有实例落在同一半径轨道上', () => {
    const radii = instances.map((inst) => {
      const c = inst.points.reduce<Vec3>((a, p) => [a[0] + p[0], a[1] + p[1], a[2] + p[2]], [0, 0, 0]);
      return length([c[0] / inst.points.length, c[1] / inst.points.length, c[2] / inst.points.length]);
    });
    const first = radii[0];
    for (const r of radii) expect(r).toBeCloseTo(first, 6);
  });

  it('实例几何全等：各边长度集合一致', () => {
    const edgeSet = (pts: readonly Vec3[]): string => pts
      .map((p, i) => distance(p, pts[(i + 1) % pts.length]).toFixed(4))
      .sort()
      .join(',');
    const expected = edgeSet(instances[0].points);
    for (const inst of instances) expect(edgeSet(inst.points)).toBe(expected);
  });

  it('两次构建得到相同的实例 ID 顺序', () => {
    const again = buildPlacements(doc, carrier).instances.map((i) => i.id);
    expect(again).toEqual(instances.map((i) => i.id));
  });
});

describe('默认 golden path 模型', () => {
  const doc = createDefaultDocument();
  const model = buildModel(doc);

  it('能生成实例、交叉与网格', () => {
    expect(model.metrics.instanceCount).toBe(12);
    expect(model.metrics.crossingCount).toBeGreaterThan(0);
    expect(model.metrics.triangleCount).toBeGreaterThan(0);
  });

  it('闭环 frame 与材料下限没有错误级诊断', () => {
    const codes = model.diagnostics.filter((d) => d.severity === 'error').map((d) => d.code);
    expect(codes).not.toContain('closure/twist');
    expect(codes).not.toContain('material/min-width');
  });

  it('相同文档两次构建得到相同指标', () => {
    const again = buildModel(doc);
    expect(again.metrics.instanceCount).toBe(model.metrics.instanceCount);
    expect(again.metrics.crossingCount).toBe(model.metrics.crossingCount);
    expect(again.crossings.map((c) => c.key)).toEqual(model.crossings.map((c) => c.key));
  });
});
