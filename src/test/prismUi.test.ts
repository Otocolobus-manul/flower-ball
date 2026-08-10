/**
 * 界面上「换形态」这一步的行为（06-form-space.md §14）。
 *
 * 它是唯一一处需要**同时**改单元与层的编辑：换到棱柱时如果只换单元、不把层摆到
 * 「中平面过球心 + 折叠相位」上，用户拿到的是一团必然互穿的东西，而原因藏在
 * 两个他还没听说过的坐标里。所以这里断言的是「换完之后立刻就是那个结构」，
 * 不是「换完之后单元的类型对了」。
 *
 * 只测纯文档变换，不渲染 React：JSX 部分是直的，风险全在这一段。
 */
import { describe, expect, it } from 'vitest';
import { convertUnitShape, unitShapeOf } from '../ui/panels/DesignPanel.tsx';
import { canSearchForms } from '../ui/store.ts';
import {
  createDefaultDocument, createFitDocument, createPrismDocument, createRhombiDocument,
  createSpikedDocument, validateDocument,
} from '../domain/document.ts';
import { buildModel } from '../kernel/build.ts';
import { buildCarrier } from '../kernel/carriers.ts';
import { anchorsFor } from '../kernel/anchors.ts';
import { length } from '../kernel/math.ts';
import { foldPhasesDeg, prismAspect, prismShapeOf } from '../kernel/prism.ts';
import { readCoords } from '../generator/legality.ts';
import type { PaperBallDocument, SkeletalModuleUnit, SkeletonGraphPath } from '../domain/types.ts';

const copyCount = (doc: PaperBallDocument): number =>
  new Set(buildModel(doc).instances.map((i) => i.groupIndex)).size;

/** 取第一个单元的骨架路径；不是骨架就让断言当场失败而不是静默 undefined */
const graphOf = (doc: PaperBallDocument): SkeletonGraphPath => {
  const unit = doc.units[0] as SkeletalModuleUnit;
  expect(unit.family).toBe('skeletal-module');
  expect(unit.path.kind).toBe('skeleton-graph');
  return unit.path as SkeletonGraphPath;
};

describe('形态是认出来的，不是文档里存的标签', () => {
  it('五种预设各自被认成对的形态', () => {
    expect(unitShapeOf(createDefaultDocument().units[0])).toBe('regular');
    expect(unitShapeOf(createRhombiDocument().units[0])).toBe('rhombus');
    expect(unitShapeOf(createSpikedDocument().units[0])).toBe('spiked');
    expect(unitShapeOf(createPrismDocument('penta6').units[0])).toBe('prism');
    // FIT 的四面体是硬编码立体，不是棱柱也不是平面框
    expect(unitShapeOf(createFitDocument().units[0])).toBe('custom');
  });
});

describe('换形态：平面框 ⇄ 棱柱', () => {
  it('换到棱柱时把层一并摆到「d = 0 + 折叠相位」，结果直接就是那个结构', () => {
    // 默认花球在面锚点上：5 次轴，相容的盖边数是 5
    const before = createDefaultDocument();
    const doc = convertUnitShape(before, 0, 0, 'prism');
    expect(() => validateDocument(JSON.parse(JSON.stringify(doc)))).not.toThrow();

    const shape = prismShapeOf(graphOf(doc))!;
    expect(shape.sides).toBe(5);
    expect(prismAspect(shape)).toBeCloseTo(1, 9);

    const carrier = buildCarrier(doc.carrier.family, doc.carrier.circumradiusMm);
    const anchorR = length(anchorsFor(carrier.mesh, 'faces')[0].origin);
    const layer = doc.placements[0].layers[0];
    expect(layer.radialOffsetMm).toBeCloseTo(-anchorR, 9);
    expect(layer.phaseDeg).toBeCloseTo(foldPhasesDeg(carrier, 'faces', 5)[0], 9);

    // 读回来的三条坐标正是钉死的那三条
    const coords = readCoords(doc, 0, 0)!;
    expect(coords.distanceFactor).toBeCloseTo(0, 9);
    expect(coords.phaseDeg).toBeCloseTo(0, 9);

    // 轨道当场就是 6 份（12 个面锚点两两重合），而不是要用户再去调两个滑块
    expect(copyCount(doc)).toBe(6);
    expect(buildModel(doc).metrics.instanceCount).toBe(90);
  });

  it('顶点锚点上换到棱柱给出 3 棱柱、10 份', () => {
    const before = createSpikedDocument(); // vertices 域
    expect(before.placements[0].anchorDomain).toBe('vertices');
    const doc = convertUnitShape(before, 0, 0, 'prism');
    expect(prismShapeOf(graphOf(doc))!.sides).toBe(3);
    expect(copyCount(doc)).toBe(10);
  });

  it('纸带规格、单元 ID 与 ports 都带过去，不是造一个新单元', () => {
    const before = createDefaultDocument();
    const doc = convertUnitShape(before, 0, 0, 'prism');
    expect(doc.units[0].id).toBe(before.units[0].id);
    expect(doc.units[0].strip).toEqual(before.units[0].strip);
    // 骨架单元必须有注册的节点配方，否则制作编译器会拒绝它
    expect((doc.units[0] as SkeletalModuleUnit).joint).toEqual({
      kind: 'vertex-tab-lock', tabLengthMm: Math.max(8, Math.round(before.units[0].strip.widthMm * 1.6)),
    });
  });

  it('棱柱 → 平面框：按同样的外接半径造一个相容的正多边形，且不动层', () => {
    const prismDoc = createPrismDocument('penta6');
    const back = convertUnitShape(prismDoc, 0, 0, 'regular');
    expect(back.units[0].family).toBe('strip-frame');
    expect(unitShapeOf(back.units[0])).toBe('regular');
    expect(() => validateDocument(JSON.parse(JSON.stringify(back)))).not.toThrow();
    // d = 0 对平面框是合法的一档（§4 的「六个五边形过心」），所以层原样保留
    expect(back.placements[0].layers[0]).toEqual(prismDoc.placements[0].layers[0]);
    // 外接半径守恒：换形态不改大小
    expect(readCoords(back, 0, 0)!.sizeFactor)
      .toBeCloseTo(readCoords(prismDoc, 0, 0)!.sizeFactor, 6);
  });

  it('往返一趟仍然是一份能跑的文档', () => {
    const doc = convertUnitShape(
      convertUnitShape(createDefaultDocument(), 0, 0, 'prism'), 0, 0, 'spiked',
    );
    expect(unitShapeOf(doc.units[0])).toBe('spiked');
    expect(() => buildModel(doc)).not.toThrow();
  });
});

describe('形状搜索的开关认得棱柱', () => {
  it('棱柱文档搜得动，一般骨架仍然搜不动', () => {
    expect(canSearchForms(createPrismDocument('penta6'))).toBe(true);
    expect(canSearchForms(createPrismDocument('tri10'))).toBe(true);
    expect(canSearchForms(createDefaultDocument())).toBe(true);
    // FIT 是 polyhedral-skeleton，结构由顶点表本身决定
    expect(canSearchForms(createFitDocument())).toBe(false);
  });
});
