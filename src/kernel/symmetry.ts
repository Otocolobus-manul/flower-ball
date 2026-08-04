/**
 * 有限旋转群与实例轨道（02-algorithms.md §5.1）。
 * 群由生成元闭包求出，不硬编码 60 个矩阵，M2 换其他母体时同一段代码可复用。
 */
import { buildCarrier, type Carrier } from './carriers.ts';
import {
  mat3Det, mat3FromAxisAngle, mat3MaxDiff, mat3Mul, normalize, type Mat3, type Vec3,
} from './math.ts';

export type SymmetryGroupId = 'icosahedral-rotation' | 'identity';

export interface SymmetryGroup {
  readonly id: SymmetryGroupId;
  readonly elements: readonly Mat3[];
}

const matKey = (m: Mat3): string => m.map((x) => (Math.abs(x) < 1e-7 ? 0 : x).toFixed(5)).join('|');

/** 由生成元求有限群闭包；超过 maxOrder 视为输入不是有限群。 */
export function generateGroup(generators: readonly Mat3[], maxOrder = 240): Mat3[] {
  const identity: Mat3 = [1, 0, 0, 0, 1, 0, 0, 0, 1];
  const seen = new Map<string, Mat3>([[matKey(identity), identity]]);
  const queue: Mat3[] = [identity];
  while (queue.length > 0) {
    const cur = queue.shift()!;
    for (const g of generators) {
      const next = mat3Mul(g, cur);
      const key = matKey(next);
      if (!seen.has(key)) {
        if (seen.size >= maxOrder) throw new Error('生成元未构成有限群或超过阶数上限');
        seen.set(key, next);
        queue.push(next);
      }
    }
  }
  return [...seen.values()];
}

let cachedIcosahedral: SymmetryGroup | null = null;

/** 十二面体/二十面体旋转群，阶 60。 */
export function icosahedralRotationGroup(): SymmetryGroup {
  if (cachedIcosahedral) return cachedIcosahedral;
  const carrier = buildCarrier('dodecahedron', 1);
  const faceAxis = normalize(carrier.mesh.faces[0].centroid);
  const vertexAxis = normalize(carrier.mesh.positions[0]);
  const elements = generateGroup([
    mat3FromAxisAngle(faceAxis, (2 * Math.PI) / 5),
    mat3FromAxisAngle(vertexAxis, (2 * Math.PI) / 3),
  ]);
  if (elements.length !== 60) throw new Error(`旋转群阶数异常: ${elements.length}`);
  cachedIcosahedral = { id: 'icosahedral-rotation', elements };
  return cachedIcosahedral;
}

export function symmetryGroupFor(carrier: Carrier, id: SymmetryGroupId): SymmetryGroup {
  if (id === 'identity') return { id, elements: [[1, 0, 0, 0, 1, 0, 0, 0, 1]] };
  if (carrier.family !== 'dodecahedron') {
    throw new Error(`母体 ${carrier.family} 尚未注册 ${id} 群`);
  }
  return icosahedralRotationGroup();
}

/** 群元素是否都是纯旋转（det = +1），反射需由 handedness 显式开启。 */
export function isRotationOnly(group: SymmetryGroup): boolean {
  return group.elements.every((m) => Math.abs(mat3Det(m) - 1) < 1e-6);
}

/** 群作用后某个方向的轨道大小，用于诊断与测试。 */
export function axisOrbitSize(group: SymmetryGroup, axis: Vec3): number {
  const seen = new Set<string>();
  for (const m of group.elements) {
    const v: Vec3 = [
      m[0] * axis[0] + m[1] * axis[1] + m[2] * axis[2],
      m[3] * axis[0] + m[4] * axis[1] + m[5] * axis[2],
      m[6] * axis[0] + m[7] * axis[1] + m[8] * axis[2],
    ];
    seen.add(v.map((x) => (Math.abs(x) < 1e-7 ? 0 : x).toFixed(5)).join('|'));
  }
  return seen.size;
}

export function groupContains(group: SymmetryGroup, m: Mat3): boolean {
  return group.elements.some((g) => mat3MaxDiff(g, m) < 1e-6);
}
