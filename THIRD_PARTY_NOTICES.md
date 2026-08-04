# 第三方依赖与来源清单

按 [调研文档 §6](docs/03-research-and-implementations.md) 的要求维护。
本文件区分「运行时依赖」「开发期依赖」与「只借鉴的算法思想」，不是法律意见。

## 1. 运行时依赖

| 依赖 | 版本范围 | 许可证 | 用途 |
| --- | --- | --- | --- |
| [three](https://github.com/mrdoob/three.js) | ^0.169.0 | MIT | WebGL2 渲染、相机、拾取、OrbitControls |
| [react](https://github.com/facebook/react) | ^18.3.1 | MIT | 编辑器 UI |
| [react-dom](https://github.com/facebook/react) | ^18.3.1 | MIT | DOM 渲染 |

没有其他运行时依赖。以下能力全部自研，未引入第三方库：

- 半边网格、多面体构造与有限旋转群闭包；
- 纸带 sweep（parallel transport、miter/bevel、闭环扭转校正）；
- 交叉检测、奇偶并查集与交织位移；
- 纸带展开、分页排版；
- SVG 生成（字符串输出）与 **PDF 生成**（`src/fabrication/pdf.ts` 为自写的最小 PDF 1.4 writer，
  只用 Helvetica/WinAnsi 标准字体，不嵌入字体文件）。

## 2. 开发期依赖

| 依赖 | 许可证 | 用途 |
| --- | --- | --- |
| vite / @vitejs/plugin-react | MIT | 开发服务器与打包 |
| typescript | Apache-2.0 | 类型检查 |
| vitest | MIT | 性质测试与金标准快照 |
| @types/react、@types/react-dom、@types/three | MIT | 类型定义 |

开发期依赖不进入产物。

## 3. 只借鉴、未集成的来源

以下项目**没有**任何代码被复制或链接进本仓库，只作为算法思想、结果对照或研究入口：

| 来源 | 关系 | 备注 |
| --- | --- | --- |
| [Lang: Polypolyhedra](https://langorigami.com/article/polypolyhedra/) | 结构分类与对称轨道的理论入口 | 未使用其 Mathematica notebook 或数据 |
| [Antiprism](https://www.antiprism.com/) | 多面体构造与 Conway 操作的算法参考 | 十二面体坐标由本仓库自行推导（φ 解析式 + 对偶法向求面环），未复制其数据文件 |
| [Rabbit Ear](https://rabbitear.org/) | GPLv3 | **不作为依赖**；仅可在开发期做外部结果对照 |
| [ORIPA](https://github.com/oripa/oripa) / [Oriedita](https://github.com/oriedita/oriedita) | GPL 系 / Java 桌面 | 仅作格式与行为对照，未来 FOLD round-trip 的外部基准 |
| [Origami Simulator](https://github.com/amandaghassaei/OrigamiSimulator) | MIT | 论文与测试模型参考，未 fork |
| [three-mesh-bvh](https://github.com/gkjohnson/three-mesh-bvh) | MIT | 尚未引入；达到性能门槛时再评估 |
| [Manifold](https://github.com/elalish/manifold) | Apache-2.0 | 尚未引入；需要实体布尔时再评估 |
| [FOLD 1.2 规范](https://edemaine.github.io/fold/doc/spec.html) | 规范文档 | `panel-fold` 阶段才引入 |

参考照片只用于需求与视觉结构分析，未打包进产品示例或营销素材。

## 4. 待决：本项目自身的许可证

[Roadmap M0](docs/04-roadmap.md) 要求「明确项目许可证」。这是项目所有者的决定，
本实现没有替其做出选择，仓库中暂未放置 `LICENSE` 文件。

当前的依赖结构对这个决定没有约束：所有运行时依赖都是 MIT，
自研部分不含任何 GPL 代码，因此闭源发布、宽松许可开源、Copyleft 三条路都还开着。
一旦要引入 Rabbit Ear 等 GPL 依赖，这个决定必须先做出。
