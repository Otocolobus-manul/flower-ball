# 相关研究与成熟实现调研 v0.2

> 状态：调研结论已用于架构决策  
> 调研日期：2026-08-02  
> 结论先行：存在成熟的折痕编辑器、浏览器折叠模拟器、多面体建模工具和几何库，但没有一个现成项目同时覆盖“用户定义模块 → 对称/嵌套/交织布置 → 自动生成 → 网页预览 → 制作方案”。已决定复用宽松许可的底层能力、自研领域模型和编译管线，并先跑通 `strip-frame` 端到端链路。

## 1. 与参考图最相关的研究

### 1.1 Polypolyhedra：图 1–4 的核心理论入口

Robert J. Lang 把一类由多个相同骨架多面体彼此链接、由单一边单元搭建并用折叠锁合固定的结构称为 **polypolyhedra**。这与参考图中大量多边形/星形框彼此穿插的视觉结构高度接近。Lang 的总结指出，枚举依赖对称群和轨道，并公开了文章、渲染及 Mathematica notebook；其页面同时说明最初的有限计数后来因遗漏的二面体族而扩展，说明我们不应把早期“54 种”硬编码为封闭全集。参见 [Lang：Polypolyhedra](https://langorigami.com/article/polypolyhedra/) 与 [Part III](https://langorigami.com/wp-content/uploads/2016/02/Polypolyhedra_part_3.pdf)。

对本项目的直接启发：

- 以有限旋转群和实例轨道生成结构，而不是在球面上随机撒单元。
- 把“骨架几何是否存在”和“是否有可行纸折单元/锁合方案”拆开。
- 把 uniform-edge 作为自动生成的一个强约束模式，而不是唯一模式。
- 将镜像手性、链接类型和组分数作为候选特征。

后续研究进一步用群论枚举一般 polypolyhedra，可作为自动生成器的理论升级方向，见 [Algebraic Enumeration of Polypolyhedra](https://arxiv.org/abs/2310.04473)。关于对称配色，现有工作把视觉色带与图上的 matching 联系起来，可直接启发“按组成多面体/视觉带/轨道”三种配色模式，见 [Symmetric Colorings of Polypolyhedra](https://arxiv.org/abs/1512.00271)。

### 1.1b Five Intersecting Tetrahedra：最基础的那颗花球，也是折向判据的外部校验

参考照片里的粉色花球是 **Five Intersecting Tetrahedra（FIT）**，Tom Hull 的经典作品：
五个正四面体的骨架互相穿插，30 根杆件都是纸带折成的 V 形棱柱，
**山脊一律朝外、整根杆没有任何翻转**——正是 §2.7 里的 `outward` 折法。
制作说明与折法见 [Tom Hull: Five Intersecting Tetrahedra](http://origametry.net/fit.html)、
[Michał Kosmulski 的图解](https://origami.kosmulski.org/instructions/fit-five-intersecting-tetrahedra-tom-hull)；
它属于 Lang 的 polypolyhedra 家族。

我们把它的几何独立算了一遍（十二面体 20 个顶点里含 5 个立方体，
每个立方体的交错顶点是一个正四面体；取其中一个手性的 5 个，就是十二面体旋转群下的一条轨道）：

| 量 | 结果 |
| --- | --- |
| 轨道大小 | **5** 个四面体（稳定子阶 12，60 / 12 = 5） |
| 四面体棱长 | `1.633 × 外接半径`（= 十二面体面对角线） |
| 不同四面体的棱之间的最小距离 | **棱长 / 13.544**，共 60 处（每根杆两处） |
| 该处交叉角 | 66.1°，发生在 `0.629 × 外接半径` 的半径上 |
| 山脊朝外时允许的最大纸带宽 | φ = 90° 时 **棱长 / 7.2**；摊平（φ = 180°）**棱长 / 9.0**；φ = 60° 时棱长 / 6.0 |

两个交叉验证：

1. `棱长 / 13.544` 与串珠版 FIT 作者独立算出的 “1 : 13.5441” 完全一致
   （[Bead Mechanics](https://beadmechanics.com/2019/06/09/five-intersecting-tetrahedra/)），
   说明这个间距就是 FIT 的可用净空来源——**杆件之间本来就是不相交的异面直线**，
   不需要靠折向去挤。
2. 经典 Ow 单元用 1:3 纸折出的杆宽约为棱长 / 12，远小于我们算出的上限（棱长 / 7.2），
   所以实物有很大余量、纸带略厚或折得不准也能装上——与「基础花球好折」的经验一致。

对本项目的直接结论：

- 我们内核里的判据（`requiredSeparationAlong` + 山脊朝外）用在 FIT 上能复现文献数值，
  说明 §2.7 的可行性判据不是自洽的自娱自乐。
- **FIT 已经实现**（`createFitDocument`，见 [ADR-006](00-decisions.md) 与
  [M1 实现记录 §2.8](05-implementation.md)）：`skeletal-module` 单元族 + `carrier` 锚点，
  5 个四面体 × 6 条棱 = 30 条直纸带，顶点用注册过的 `vertex-tab-lock` 配方互锁。
  上表的棱间距与最大宽度现在是 `src/test/fit.test.ts` 里的断言。

### 1.1c Holden 的规则多重链环：多边形框花球的枚举入口

Lang 的 polypolyhedra 覆盖的是「多面体棱骨架的复合」（FIT 那一类）。
我们默认那个花球——12 个五边形框——属于更早的另一支：Alan Holden 的
**规则多重链环（regular polylinks）/ orderly tangles**。George Hart 的
[Orderly Tangles Revisited](https://www.georgehart.com/orderly-tangles-revisited/tangles.htm)
把构造讲得很清楚：**取柏拉图多面体的面，沿各自的对称轴平移一段距离，再绕轴旋转同一个角度**。
自由参数只有两个——旋转角与平移距离。

这与本项目的数据模型是**同一组参数**：

| Holden / Hart | 本项目 |
| --- | --- |
| 面所在的对称轴 | `AnchorDomain`（面 5 次轴 / 顶点 3 次轴 / 棱 2 次轴） |
| 绕轴旋转角 | `LayerProgram.phaseDeg` |
| 沿轴平移距离 | `LayerProgram.radialOffsetMm` |
| 杆件粗细（snug fit） | `StripSpec.widthMm` + V 折截面 |

三条直接可用的结论：

1. **过球心是一个特殊档位**。平移到 `d = 0` 时对径的两个面重合，分量数减半：
   十二个五边形并成六个、二十个三角形并成十个。我们在内核上复算过，
   减半只在特定相位发生（五边形 0°/36°、三角形 30°/90°），
   实测表见 [形状空间 §4](06-form-space.md)。
2. **snug fit 没有闭式解**。Hart 明说没有已知的闭式方法算「刚好卡住」的杆件尺寸，
   他的软件靠滑块与目测，木制样件还得实物试。所以我们用数值二分
   （已有的 `vfold/outward-infeasible` 判据）求最大纸带宽是正解，不是偷懒。
3. **形状总数按母体分档**。Hart 引 Lang 的统计：四面体 2 种、立方体 2 种、
   八面体 3 种、十二面体 5 种、二十面体 23 种。这可以直接当作枚举器的验收集，
   但同样不能硬编码成封闭全集（理由见 §1.1 关于「54 → 55 → 整族二面体」的教训）。

Lang 的记号 `N×F×E`（分量数 × 每分量面数 × 每面边数）同时覆盖两支：
FIT 是 `5×4×3`，六个五边形是 `6×1×5`，十个三角形是 `10×1×3`。
我们的形状目录应该直接采用这个记号，方便与文献对照。

### 1.2 Tangled / woven polyhedra

[Symmetric tangled Platonic polyhedra](https://doi.org/10.1073/pnas.2110345118) 研究柏拉图几何与拓扑链接组合成的对称纠缠结构，说明只比较几何外观不足以区分结构，链接拓扑应进入模型和评分。

Bridges 数学艺术文献也研究闭合 weaving paths，以及在多面体边或斜向路径上的交织。它们更适合作为路径生成与交替上下关系的研究参考，而不是可直接集成的软件。参见 [Woven Polyhedra, Bridges 2011](https://archive.bridgesmathart.org/2011/bridges2011-39.html) 和 [Bridges 2024 论文](https://archive.bridgesmathart.org/2024/bridges2024-259.pdf)。

### 1.3 平折与刚性折叠研究

Kawasaki/Maekawa 类判据对单顶点的局部平折非常重要，但它们不解决一般多模块结构的全局穿透、纸厚、摩擦和装配路径。它们应该成为 `panel-fold` 的局部诊断，而不是整个产品的“可制作证明”。可参考 [Efficient Enumeration of Flat-Foldable Single Vertex Crease Patterns](https://www.jstage.jst.go.jp/article/transinf/E102.D/3/E102.D_2018FCP0004/_article)。

### 1.4 任意多面体到单张纸折痕

Tachi 与 Demaine 的 Origamizer 路线能从多面体生成单张纸折痕图；这证明“任意多面体表面折出”有严肃的算法基础，但它解决的问题与参考图的多单元骨架交织不同。Tachi 的公开页面同时提供旧版 Windows 工具和论文入口，见 [Origamizing Any Polyhedra](https://origami.c.u-tokyo.ac.jp/origamizer.html) 及 [Tachi 软件列表](https://origami.c.u-tokyo.ac.jp/~tachi/software/)。

建议：不把 Origamizer 类算法放进 MVP；当产品明确要支持“单张纸严格折纸”时，作为独立研究项目立项。

## 2. 成熟工具与库评估

### 2.1 折纸领域工具

| 项目 | 已有能力 | 浏览器/语言 | 许可证或集成风险 | 本项目决策 |
| --- | --- | --- | --- | --- |
| [FOLD 1.2](https://edemaine.github.io/fold/doc/spec.html) | 折痕图、折叠状态、多面体复形、层叠信息的 JSON 格式 | 格式规范；有 JS 工具 | 规范仍标注 rough draft，需版本化适配 | **P2 随 `panel-fold` 采用为单元级交换格式** |
| [Rabbit Ear](https://rabbitear.org/docs/) | FOLD 图操作、数学、SVG/WebGL 和折纸计算 | JavaScript | GPLv3；若主项目不采用 GPL，不宜直接打包 | 用于原型和结果对照；正式依赖需先定开源策略 |
| [Origami Simulator](https://github.com/amandaghassaei/OrigamiSimulator) | 浏览器实时折叠、FOLD/SVG、GPU 显式仿真 | 旧式 WebGL/JavaScript | MIT；代码结构和渲染栈较旧，关注点是连续折痕仿真 | **复用论文、测试模型和可能的独立算法，不 fork 为主工程** |
| [Oriedita](https://github.com/oriedita/oriedita) | 成熟的折痕绘制、平折模拟、`.cp/.fold` | Java 桌面 | 不能直接成为前端依赖；许可证在引入代码前单独复核 | 作为 FOLD 互操作和折痕正确性的外部基准 |
| [ORIPA](https://github.com/oripa/oripa) | 经典折痕编辑和折叠预览 | Java 桌面 | GPL 系；直接复用会影响许可证 | 只做格式/行为对照 |
| [Freeform Origami](https://origami.c.u-tokyo.ac.jp/~tachi/software/) | 交互修改折痕并保持可展、平折和面片平面等约束 | Windows 桌面二进制 | 非浏览器、源码复用条件不明 | 研究约束设计和 UX，不集成 |
| [Origamizer](https://origami.c.u-tokyo.ac.jp/origamizer.html) | 多面体到单张纸折痕 | 论文 + Windows 工具 | 与模块化交织问题不同 | 后续“严格单张纸”路线的参考 |

Origami Simulator 的论文明确采用 FOLD 作为内外部数据结构，并用 GPU 并行计算换取浏览器交互速度；其方法适合作为未来仿真层的起点，而非首版参数化几何内核，见 [原论文](https://amandaghassaei.com/projects/origami_simulator/files/FastInteractiveOrigamiSimGPU.pdf)。

### 2.2 多面体与对称建模工具

| 项目 | 已有能力 | 可复用性 | 本项目决策 |
| --- | --- | --- | --- |
| [Antiprism](https://www.antiprism.com/) | 多面体创建、变换、分析、Conway 操作，MIT 或相近宽松许可证 | C++ 命令行，不是浏览器库；算法、OFF 样例和结果很有价值 | 用作母体生成的金标准与数据来源；只移植所需小子集 |
| [vZome](https://www.vzome.com/home/) | 基于对称与杆件的探索、分享和交互模型 | 领域交互非常相近，但不是折纸制作编译器 | 借鉴“构件 + 对称工具”的 UX；是否复用代码需单独许可证审查 |
| Lang 的 Mathematica notebook | polypolyhedra 枚举、几何与渲染 | 直接命中图 1–4，但运行时和授权不适合作为网页依赖 | 作为论文复现和回归数据；自研 TypeScript 群轨道内核 |

### 2.3 浏览器几何基础设施

| 项目 | 已有能力 | 许可证/成熟度 | 本项目决策 |
| --- | --- | --- | --- |
| [Three.js](https://threejs.org/docs/pages/WebGLRenderer.html) | WebGL2 渲染、拾取、实例化、材质和导出生态 | 成熟、MIT | **直接采用** |
| [three-mesh-bvh](https://github.com/gkjohnson/three-mesh-bvh) | Three.js 网格 BVH、raycast、shapecast、距离查询、Worker 构建 | MIT；静态或需 refit 的层次结构 | **M2 达到性能/精度瓶颈时采用** |
| [Manifold](https://github.com/elalish/manifold) | 稳健 manifold mesh 布尔、JS/WASM 绑定、属性保留 | 活跃且有浏览器路径；WASM 当前串行为主 | 在需要实体布尔/可靠导出时按需加载，不作为简单纸带 sweep 的必选依赖 |

Three.js 只负责显示和交互，不应持有领域真相。Manifold 的输入要求是 manifold mesh，而很多零厚度纸面天然不是闭合实体，因此它只服务“预览厚度实体、切口、插槽或 3D 导出”，不能替代折纸拓扑内核。其官方说明也明确区分 manifold 输入和保证 manifold 输出，见 [Manifold Library](https://github.com/elalish/manifold/wiki/Manifold-Library)。

## 3. 能直接复用什么

### 3.1 M1 薄切片直接采用

- Three.js：渲染、实例化、相机、拾取和 GLB 输出。
- IndexedDB、SVG、JSON 和浏览器文件 API：local-first 保存与导出。
- Antiprism 的宽松许可数据/算法思想：在保留署名和许可证的前提下，用作十二面体/后续母体的测试对照。

M1 不因引入通用折痕库、WASM 或复杂几何依赖而推迟模板和制作步骤的第一次交付。

### 3.2 流程跑通后按证据采用

- three-mesh-bvh：当代理碰撞或拾取达不到性能/精度门槛时在 M2 引入。
- Web Worker：executor 接口从 M1 预留，耗时达到门槛后迁移，不阻塞第一个闭环。
- Manifold WASM：实体布尔是否值得其下载体积和数据拷贝成本。
- Origami Simulator 的局部仿真代码：能否现代化为独立 Worker，而不是带入旧全局架构。
- FOLD：在实现 `panel-fold` 前作为单元交换边界引入。

### 3.3 只借鉴、不直接集成

- Freeform Origami / Origamizer：闭源或二进制工作流、问题域不同。
- Oriedita / ORIPA：Java 桌面应用，可做 FOLD round-trip 测试。
- Rabbit Ear：GPLv3，不作为 MVP 运行时依赖；可作为开发期外部结果对照。
- Lang Mathematica notebook：用于复现和数据验证，不做运行时依赖。

## 4. 现有方案缺口

```mermaid
flowchart LR
    CP["折痕编辑/仿真工具"] -->|"擅长"| FOLDING["单片折痕与折叠状态"]
    POLY["多面体工具"] -->|"擅长"| SYM["拓扑、对称与变换"]
    RESEARCH["Polypolyhedra / weaving 研究"] -->|"擅长"| ENUM["链接结构枚举"]
    NEED["本项目缺口"]
    FOLDING --> NEED
    SYM --> NEED
    ENUM --> NEED
    NEED --> PRODUCT["可编辑单元 + 交织 + 自动生成 + 制作编译"]
```

必须自研的部分：

1. 同时连接单元配方、母体、实例轨道和制作参数的 `PaperBallDocument`。
2. 设计性交叉与错误碰撞分离的 weave kernel。
3. 层级嵌套与同心分层。
4. 带 seed 的生成语法、修复和多目标候选档案。
5. 把 3D 结构编译为模板、BOM 和装配动作的 fabrication compiler。
6. “预览/几何检查/制作候选/实物验证”的证据等级。

## 5. 开工前建议做的技术 spikes

spike 必须直接服务端到端链路；不会影响 MVP 的复杂互操作验证移到对应功能之前执行。

| Spike | 要回答的问题 | 通过标准 |
| --- | --- | --- |
| A：方框球 | 对称 anchor/orbit 能否快速还原参考图 2 的结构语言 | 一个参数化方框单元生成 20–60 个实例，拖动相位与半径实时更新 |
| B：交织 parity | 闭环交替上下关系能否稳定求解并定位冲突 | 可解例稳定复现；不可解例返回最短或足够小的冲突链 |
| C：纸带实物 | 3D 中心线能否可靠生成 1:1 纸带模板 | 导出一个小型闭环模型并实物组装，记录长度/折角修正 |
| D：FOLD round-trip（后续） | `panel-fold` 开发前验证单元折痕交换 | 导出 FOLD，可被 Oriedita 打开；重新导入后关键拓扑不丢失 |
| E：性能 | 浏览器架构是否需要更重的 WASM/空间结构 | 200 实例、20 万三角形可交互；拖动用 L0 代理低于目标延迟 |

## 6. 许可证与来源管理

在实现阶段增加 `THIRD_PARTY_NOTICES.md` 和机器可读依赖清单。任何来自论文 notebook、模型库或他人折纸配方的样例，必须区分：

- 算法思想；
- 可复制的源代码；
- 模型坐标/测试数据；
- 照片、折纸图解和作品设计版权。

参考照片只能用作需求和视觉结构分析，除非得到授权，不应默认打包进产品示例或营销素材。GPL 依赖是否与最终发布方式兼容，需要在引入前由项目许可证决策确定；本调研不是法律意见。

## 7. 调研结论对架构的影响

1. 把 `symmetry orbit` 提升为一等概念，直接承接 polypolyhedra 研究。
   进一步地，`(轴轨道, 相位, 轴距)` 与 Holden/Hart 的多重链环构造是同一组参数，
   形状枚举因此可以直接复用文献目录做验收（[形状空间](06-form-space.md)）。
2. FOLD 只做后续 `panel-fold` 的单元级互操作，不替代项目文档，也不进入 M1 依赖。
3. MVP 只实现纸带线框模块；骨架分叉模块和面片模块按 roadmap 分期。
4. 不 fork 某个折纸模拟器作为主工程，避免其单片折痕数据模型限制产品。
5. 交织的上下关系先用 parity 图求解；拓扑链接和装配路径分别作为更高层算法。
6. 制作可靠性必须通过实体样件回归逐步积累，不能仅凭视觉网格或局部平折定理宣称。
7. Three.js 和浏览器原生存储/导出是 M1 的主要外部能力；BVH、WASM、FOLD 和仿真均按实际瓶颈延后引入。
