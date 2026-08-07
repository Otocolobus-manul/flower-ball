/**
 * 节点制作配方注册表（02-algorithms.md §4.2）。
 *
 * 规则来自文档：**只有注册了配方的节点类型才能生成制作方案**，
 * 不允许出现「能预览却被误标为可制作」的隐式降级。
 * 没登记的 joint.kind 会让制作编译器报错，而不是默默画一条直纸带。
 */
import type { JointSpec, UnitProgram } from '../domain/types.ts';

export interface JointRecipe {
  readonly kind: JointSpec['kind'];
  readonly label: string;
  /**
   * 端头折片与纸带轴的夹角。纸带端头做一次 180° 镜面平折，
   * 方向转过 2γ；要让折片贴到夹角为 `vertexAngle` 的相邻棱上，
   * 需要转过外角 `π − vertexAngle`，因此 γ = (π − vertexAngle) / 2。
   *
   * 注意这里**不**套用拐角反折那条 `γ = atan(tan(θ/2)/sin(φ/2))`
   * （见 `stripTemplate.ts` 的 `creaseAngleRad`）：那条式子是「纸带在自身平面内转向」
   * 推出来的，而折片是折向 V 口一侧塞进相邻纸带的槽里，转向不在纸带平面内。
   * 折片的正确折线角要另做推导，属于 `caveats` 里那条「需要实物验证」。
   */
  tabCreaseAngleRad(vertexEdgeAngleRad: number): number;
  /** 折片长度下限：太短抓不住相邻纸带的 V 形槽 */
  minTabLengthMm(widthMm: number): number;
  describe(spec: JointSpec, vertexEdgeAngleRad: number): string;
  /** 这个配方还没有实物验证过的部分，必须显式说出来 */
  readonly caveats: readonly string[];
}

const VERTEX_TAB_LOCK: JointRecipe = {
  kind: 'vertex-tab-lock',
  label: '顶点折片互锁',
  tabCreaseAngleRad: (vertexEdgeAngleRad) => (Math.PI - vertexEdgeAngleRad) / 2,
  minTabLengthMm: (widthMm) => widthMm * 1.2,
  describe: (spec, vertexEdgeAngleRad) => {
    const gammaDeg = ((Math.PI - vertexEdgeAngleRad) / 2) * (180 / Math.PI);
    return `两端沿与纸带轴成 ${gammaDeg.toFixed(0)}° 的折线折出 ${spec.tabLengthMm} mm 折片，`
      + '折片塞进相邻纸带的 V 形槽里（槽就是口袋），三条棱在顶点处互相压住成闭合的三角扣。';
  },
  caveats: [
    '折片与 V 形槽的摩擦锁合没有做力学模型：折片长度、纸张挺度与槽深的匹配需要实物验证。',
    '模板按零厚度中性面展开，三张纸在顶点处叠合的厚度没有补偿。',
  ],
};

const RECIPES: readonly JointRecipe[] = [VERTEX_TAB_LOCK];

export function jointRecipeFor(kind: string): JointRecipe | undefined {
  return RECIPES.find((r) => r.kind === kind);
}

/** 单元是否需要节点配方（骨架单元需要，平面闭合框靠胶粘搭接） */
export function jointOf(unit: UnitProgram): JointSpec | undefined {
  return unit.family === 'skeletal-module' ? unit.joint : undefined;
}
