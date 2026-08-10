# 算法方案 v0.2

> 状态：评审结论已合入；MVP 采用端到端薄切片  
> 日期：2026-08-02  
> 目标：把“单元样式、嵌套方式、自动生成、预览、制作方案”拆成可实现和可测试的算法管线。

## 1. 总管线

```text
PaperBallDocument
  → 构建母体半边网格
  → 生成锚点局部坐标系
  → 生成单元的中心线/面片和 ports
  → 应用锚点、对称轨道、分层与层级嵌套
  → 检测并求解交织上下关系
  → 生成纸张表面/预览厚度网格
  → 碰撞、净空、连通和复杂度诊断
  → 3D 预览
  → 2D 模板、BOM 和装配步骤
```

算法分三种精度，避免每次编辑都运行最昂贵步骤：

- L0 拓扑/骨架：图、折线、锚点、粗包围体。
- L1 视觉网格：纸带和面片网格、材质、设计性交叉。
- L2 制作分析：厚度、最小净空、模板、装配依赖和分页。

### 1.1 MVP 算法切片

MVP 不同时实现下文所有通用算法。第一条链路固定使用最窄、可替换的实现：

| 环节 | M1 薄切片 | 后续替换/扩展 |
| --- | --- | --- |
| 母体 | 内置十二面体坐标和半边拓扑 | 柏拉图全集、棱柱、Conway、导入网格 |
| 单元 | 正 `p` 边形 `strip-frame`，统一宽度 | `{p/q}` 星形、自由路径、骨架/面片单元 |
| 布置 | 面锚点 + 十二面体旋转群 + 单层 | 边/顶点锚点、子群、多层和 port 嵌套 |
| 交织 | 交叉候选 + parity 交替 + 手动翻转 | 软约束、链接分类和复杂局部位移场 |
| 自动生成 | 安全范围内枚举/采样少量参数 | grammar、修复、Pareto 和新颖性档案 |
| 碰撞 | 线段/纸带代理和最小距离 | 网格 BVH、实体布尔和装配可达性 |
| 制作 | 纸带展开、胶粘搭接片、BOM、线性步骤 | SCC/threading、无胶锁合、面片展开 |
| 保存 | JSON 文件 + 浏览器本地项目 | schema 迁移、版本分支和云同步 |

约束是：后续实现可以替换表中算法，但不能引入另一份绕过 `PaperBallDocument` 的数据模型。

## 2. 母体多面体

### 2.1 表示

使用定向半边网格：

```text
Vertex { position, outgoingHalfEdge }
HalfEdge { origin, twin, next, face, edge }
Face { halfEdge, normal, centroid, faceType }
Edge { halfEdgeA, halfEdgeB }
```

构建后必须满足：

- 每条闭合流形边恰有两个方向相反的 half-edge；
- 每个面循环闭合且无重复边；
- 面法向一致朝外；
- 顶点、边、面有稳定 ID；
- 质心平移到原点，再按外接半径或中边半径归一化。

### 2.2 生成来源

M1 只内置十二面体解析坐标和面索引，避免母体库阻塞端到端链路。M2 在同一半边接口上加入：

- 五种柏拉图多面体；
- `n` 棱柱、`n` 反棱柱；
  （注意这一行说的是**母体**。作为**单元**的 n 棱柱棱骨架已经交付，
  见[形状空间 §14](06-form-space.md)——它不需要棱柱母体，仍然挂在十二面体的对称轴上。）
- 可选的简单截角。

后续再加入 Conway 操作。Antiprism 已证明 Conway 操作可以由少量 seed 派生大量多面体，但它也明确提示规范化/平面化迭代不总是收敛，因此不能把任意操作串默认视为有效成品，见 [Antiprism conway 文档](https://www.antiprism.com/programs/conway.html)。

## 3. 锚点与局部坐标系

布置算法只依赖统一的 `AnchorFrame = (origin, tangent, bitangent, normal)`。

### 3.1 面锚点

- `origin`：面顶点的面积加权质心。
- `normal`：面法向；非严格平面输入使用 Newell 法估计。
- `tangent`：面的一条规范边投影到面平面并归一化。
- `bitangent = normal × tangent`。

规范边按稳定顶点 ID 选择，保证保存重载后相位不跳变。

### 3.2 边锚点

- `origin = (v0 + v1) / 2`。
- `tangent = normalize(v1 - v0)`，方向由稳定 ID 决定。
- `normal = normalize(nFaceA + nFaceB)`；凹边或开放边使用显式后备规则。
- `bitangent = normal × tangent`。

### 3.3 顶点锚点

- `origin = vertex.position`。
- `normal`：相邻面的角度/面积加权法向和。
- `tangent`：最小 ID 相邻边在法平面内的投影。
- `bitangent = normal × tangent`。

### 3.4 相位与手性

用户相位 `φ` 是绕 `normal` 的旋转。镜像不是负缩放，而是显式 `handedness = left | right`，避免法向和山谷折语义被悄悄翻转。

## 4. 单元几何

### 4.1 `strip-frame`

源表示是有序折线或闭合路径：

```text
PathVertex { positionLocal, cornerStyle, foldAngle?, port? }
PathSegment { start, end, widthProfile, materialRegion }
```

长期内置路径生成器：

- 正 `p` 边形（M1）；
- 星形多边形 `{p/q}`（M2）；
- 由母体的面环、顶点环或 Petrie 风格路径派生的闭环；
- 用户绘制的对称折线。

星形多边形中 `gcd(p, q)` 决定会产生几个独立回路。算法必须把多个回路显式返回，不能把它误当成一条闭环。

参考照片里「角上伸出长尖」的三角形框**不是**星形多边形，而是拐角造型：
纸带在拐角处先走出去再折回来形成一个尖，两条边在尖根部**贴合**而不是交叉。
它属于 `PathVertex.cornerStyle`，并且要求净空检查能把尖根的接触当成设计性接触
（见 [形状空间 §10](06-form-space.md)）。

### 4.2 `skeletal-module`

表示为带 port 的图，而不是单一折线。每个分叉处必须指定：

- 连续纸带、多个纸片锁合，或胶接节点；
- 允许的角度和厚度堆叠；
- 2D 模板如何拆分。

只有注册了 `FabricationRecipe` 的节点类型才能生成制作方案；不允许出现“能预览却被误标为可制作”的隐式降级。

**已实现的第一个形态：多面体棱骨架**（`polyhedral-skeleton`，当前只有正四面体，见
[ADR-006](00-decisions.md)）。它取图的最简形式：每条棱一条**开口**直纸带，
顶点是度数为 3 的节点。关键几何事实是顶点处**不能用镜面平折拐弯**——
平折只能让纸带在自身平面内转向，而汇聚的三条棱不共面。因此：

- 单元几何返回多条开口回路，每条自带纸面法向（棱中点的径向）；
- 落位用 `carrier` 锚点（单元已按母体坐标系画好，只由对称群复制），
  轨道去重在**单元拷贝**层面完成，同一份拷贝的所有纸带共享 `groupIndex`；
- 节点配方 `vertex-tab-lock` 注册在 `src/fabrication/joints.ts`：
  端头沿 γ = (π − 棱夹角)/2 折出折片，塞进相邻纸带的 V 形槽（槽即口袋）。
  正四面体 γ = 60°，与经典 Ow 单元一致。

### 4.3 `panel-fold`

表示为顶点、边、面和山/谷/边界标记的折痕图，尽量与 [FOLD 规范](https://edemaine.github.io/fold/doc/spec.html) 对齐。它还需要：

- 平面初态与目标折角；
- 面的层叠顺序；
- 与其他模块连接的 port；
- 局部可平折、面重叠和自穿透诊断。

`panel-fold` 与 FOLD 互操作均在 MVP 之后实现；当前 schema 只保留可演进的 unit discriminated union。

### 4.4 从中心线生成纸带网格

1. 对折线段计算切向量。
2. 以 parallel transport 更新局部横向，避免 Frenet frame 在直线和拐点处翻转。
3. 中心线是纸带的**脊线**：纸带沿中心线折成 V 形截面（二面角 `φ`），
   两条自由边落在 `±(w/2)·sin(φ/2)` 横向、`(w/2)·cos(φ/2)` 深处。`φ = 180°` 退化成平纸带。
4. 预览厚度沿各翼法向偏移 `±thickness/2`，折脊处按斜接抬高并封边。
5. 拐角按 `miter → bevel` 处理；当斜接长度超过 `miterLimit × width` 时自动倒角。
   斜接放大只作用于横向分量，折槽深度不随拐角变化。
   **二面角在拐角处也不变**：拐角是折好的 V 槽上的一次反折，折痕落在角平分面里，
   出去那一段是进来那一段的镜像，V 槽完整穿过拐角（见 §10.2 与
   [M1 实现记录 §2.2](05-implementation.md)）。因此拐角是一个干净的斜接，
   不是「摊平再折回」——后者会让纸带在拐角前后几毫米内张成平带。
6. 闭环末端校正累计扭转，使首尾 frame 连续；若无法在容差内闭合则报错。

制作模板保留零厚度中性面；3D 预览厚度只用于视觉和净空估计。
V 折本身不是预览特效：中心折线会画进模板，折向（以及 `per-crossing` 折向下的翻转位置）
写进装配步骤（见 §6.3 与 [M1 实现记录 §2.6–2.7](05-implementation.md)）。

## 5. 对称布置与实例轨道

### 5.1 群作用

每个母体附带有限旋转群 `G = {g0 ... gn}`。M1 只提供十二面体旋转群，接口不限定具体群。给定种子变换 `T0`，实例轨道为：

```text
Orbit(T0, G) = unique({ g · T0 | g ∈ G })
```

`unique` 比较变换后的规范锚点 ID、位置和旋转，使用尺度相关容差去重。这样位于高对称轴上的种子不会错误地产生重复实例。

支持完整旋转群和用户选定的子群；反射只在单元允许镜像时启用。

### 5.1b 轨道折叠的相容律

锚点域在几何上就是「群的一类对称轴」，每类轴带一个稳定子阶 `n`：
面 C5、顶点 C3、棱 C2（十二面体）。种子单元被放在这样一根轴上时，
**轨道折叠成「每个锚点一份」当且仅当单元自身在绕轴转 `360°/n` 后与自己重合**——
对正 `p` 边形就是 `n | p`。不满足时同一个锚点上留下 `n` 份互相旋转的副本，
实例数变成 `n × 锚点数`（面锚点上的三角形/方形/六边形因此是 60 个，必然自穿）。

这条规律必须在 UI 与生成器里成为一等概念：先选轴轨道，再在相容的 `p` 里选；
选择不相容组合时明确进入「完整轨道模式」并给出 `placement/orbit-not-folded` 诊断，
而不是让用户滑动边数时默默掉进乱麻。实测表与推论见
[形状空间 §3–§4](06-form-space.md)。

### 5.2 锚点布置

对每个选中 anchor：

```text
Tinstance = Tanchor · Rnormal(phase) · Translate(0, 0, radialOffset) · Tlocal
```

相同 placement 中的实例共享单元几何，只保存变换、颜色和交织覆盖信息。

### 5.3 同心层

第 `l` 层参数：

```text
Layer(l) = { scale_l, radialOffset_l, phase_l, handedness_l, unitId_l }
```

系统不默认层层缩小。每一层都通过最小间隙和中心空腔约束；层数设置硬上限以防递归爆炸。

M1 固定为一个同心层，但仍序列化为单元素 `layers[]`，避免后续多层功能迁移数据。

### 5.4 层级嵌套

父实例的 port 提供子坐标系：

```text
Tchild = Tparent · Tport · TchildLocal
```

数据结构必须是有向无环图。添加嵌套边时用 DFS/拓扑序检测循环，并限制最大深度、最大总实例数和最小实际纸带宽度。

## 6. 交叉与上下关系

这是参考图 1–4 的核心，不应被当成普通 mesh collision 的副作用。

### 6.1 交叉候选

先在 L0 中对非相邻中心线段做空间哈希/AABB broad phase，再计算最近点：

- 最近距离小于 `crossingTolerance`；
- 两段夹角大于 `minCrossingAngle`，排除几乎平行的贴靠；
- 最近点离端点超过 `endpointGuard`，端部连接单独处理；
- 交叉没有被 port 声明为 join/lock。

每个候选形成 `Crossing {a, b, sa, sb, normal, order}`，其中 `sa/sb` 是沿各自路径的弧长参数。

### 6.2 交织约束

每个 crossing 先按稳定路径 ID 规定 A/B，再设二值变量 `x_c`，表示 A 是否在 B 上方。对任一路径 `p`，先把 crossing 变量换算成“`p` 是否在对方上方”的 incidence 变量 `y_(p,c)`；当 `p` 是 B 时它是 `NOT x_c`。需要交替穿插的闭环在相邻交叉处满足：

```text
y_(p,ci) XOR y_(p,c(i+1)) = 1
```

固定用户覆盖则是 `x_c = 0/1`。这一组 parity 约束可以用带奇偶信息的并查集在线求解；若检测到矛盾环，返回最短冲突链给 UI，而不是悄悄改变用户设置。

若未来允许“尽量交替”“某些颜色优先在上”等软约束，再升级为加权 MaxSAT 或局部搜索。MVP 不需要通用 SAT 求解器。

### 6.3 把拓扑顺序变成几何间隙

在交叉局部取 `nCross = normalize(tA × tB)`，并选择与整体外向方向一致的符号。
`nCross` 始终由下方指向上方，`aOverB` 决定的是哪一条在上。

**避让主要来自 V 折而不是位移。** 两条纸带在交叉处局部都是直棱柱，
所需分离量等于两个横截面在 `nCross` 上支撑函数之和：

```text
requiredSeparation = max_i ⟨上方截面_i, -nCross⟩ + max_j ⟨下方截面_j, +nCross⟩
                     + (thicknessA + thicknessB) / 2 + safetyGap
```

折向有两种策略，代价完全不同（`VFoldOrientation`，见
[M1 实现记录 §2.7](05-implementation.md)）：

- **`outward`（默认，基础花球）**：所有纸带山脊统一朝球外、全长不翻转。
  上方那条的折槽开口罩住下方那条的山脊，`requiredSeparation` 里留下的是
  上方槽深在 `nCross` 上的投影——**正比于纸带宽度**。
  也就是说避让责任完全回到标称几何：间距不够就是这套参数折不出来，
  必须放大单元、收窄纸带或加深折槽，报 `vfold/outward-infeasible`（error）。
- **`per-crossing`**：两侧**朝相反方向折开**（上方朝 `+nCross`、下方朝 `-nCross`），
  前两项归零，只剩纸厚与安全间隙；代价是折向沿纸带分段常量、
  相邻两处交叉的中点要做一次 crimp 翻转。

平纸带（`φ = 180°`）的退化情形是 `半宽 × sin(纸面二面角)`。

剩余的不足才由位移补：上层路径沿 `+nCross`、下层沿 `-nCross` 分配偏移，保证两者偏移峰值之和不小于 `requiredSeparation`。偏移窗口使用三次 smoothstep，避免局部折线出现尖锐折角。若同一路径上的两个偏移窗口重叠，则合并求位移场或直接报“交叉过密”，不能简单叠加。偏移后重新运行窄相碰撞检查；“逻辑上有上下关系”不等于厚纸几何一定有净空。

### 6.4 拓扑链接

对闭环之间的“是否真正套住”不能只看投影视图。可计算离散 Gauss linking number 作为筛选特征：对两条互不相交的定向闭曲线，非零值可证明它们不能在不相交的连续变形下分离；零值仍可能是更复杂的链接，不能反向证明“未链接”。它只用于高级自动生成评分和回归测试，不作为纸带可装配性的充分证明。

折线上不需要数值积分：取一般位置的投影方向，把跨分量的交叉按上下关系记 ±1 求和再除以 2 即为精确值。用**多个投影方向**算同一对回路，结果不一致就说明两条中心线真的相交（lk 在相交构型上无定义）——这是一个不建网格的退化检测器。链接判据是形状枚举的核心过滤器之一，见 [形状空间 §5.1](06-form-space.md)。

## 7. 碰撞、净空与有效性

### 7.1 分层检测

1. 中心线代理：胶囊体/有向包围盒快速排除。
2. 实例 broad phase：动态 AABB tree 或 BVH。
3. 网格 narrow phase：三角形相交和最小距离。
4. 排除规则：相邻段、声明的 join、声明的 crossing、同一折痕两侧的合法接触。

浏览器中可用 [three-mesh-bvh](https://github.com/gkjohnson/three-mesh-bvh) 加速射线和空间查询；但领域层仍应返回与 Three.js 无关的碰撞对和距离。

### 7.2 硬约束

- 所有要求闭合的路径在容差内闭合。
- 端口连接数量和类型匹配。
- 非设计性交叉为零，或被明确标记为待解决。
- 实际宽度、折边和粘接片不低于材料配置下限。
- 模板不超出允许纸张或能被合法分页。
- 递归深度、实例数和三角形数不超过预算。

### 7.3 软指标

- 最小非接触净空。
- 中心空腔半径和视觉开放度。
- 局部厚度堆叠层数。
- 单元类型数、唯一模板数和总折线数。
- 装配依赖环、需要 threading/closure 的强连通分量数。

## 8. 自动生成

### 8.1 MVP 有界生成器

M1 不运行完整 grammar search，只在经过实物/几何验证的参数域中生成少量候选：

```text
p ∈ allowedPolygonSides
phase ∈ testedPhases
radialOffset ∈ testedOffsetRange
stripWidth ∈ testedWidthRange
palette ∈ builtInPalettes
```

候选由 `hash(rootSeed, candidateIndex)` 决定，运行闭合、纸带下限和代理净空检查，失败即淘汰。首屏返回少量可解释变体；每个候选必须能无损载入手动编辑器并进入模板/BOM/步骤链路。

### 8.2 为什么不用纯生成式模型

首版输出必须可复现、能通过几何约束并能回溯到参数。生成式模型可以以后提供“偏好建议”，但不应直接输出不可验证的网格或制作步骤。

### 8.3 完整设计语法

```text
Design
  := Carrier UnitSet PlacementSet LayerSet Weave Palette Fabrication
Unit
  := RegularFrame | StarFrame | SkeletonRecipe | PanelRecipe
Placement
  := AnchorOrbit | SymmetryOrbit | PathOrbit
Layer
  := Concentric | PortNested
Weave
  := None | Alternating | UserPattern
```

每个产生式都带类型和先验范围。例如 `{p/q}` 必须满足 `p ≥ 3`、`1 ≤ q < p/2`，材料宽度决定允许的最小边长。

### 8.4 完整候选流程

```text
for i in 1..candidateBudget:
    params = grammar.sample(seed, constraints)
    topology = buildL0(params)
    if !hardTopologyChecks(topology): continue
    params = repairClearanceAndClosure(params)
    geometry = buildL1(params)
    if !hardGeometryChecks(geometry): continue
    score = evaluate(params, topology, geometry)
    paretoArchive.insert(params, score)
return diverseSubset(paretoArchive)
```

所有随机分支从稳定 PRNG 派生子 seed，例如 `hash(rootSeed, candidateIndex, stageName)`；并行执行也不会改变结果。

### 8.5 修复算子

修复只调整文档中可见参数，并记录原因：

- 增大径向偏移或层间距；
- 减小纸带宽度，但不低于材料下限；
- 微调相位以避开非设计性交叉；
- 降低层数或替换冲突轨道；
- 翻转允许自动决定的 crossing；
- 若闭环模板不可行，切换为允许 closure tab 的配方。

超出用户锁定参数时直接淘汰，不能偷偷解除锁定。

### 8.6 多目标评分

建议分别保存指标而不是压成一个神秘分数：

```text
fabricability ↑  minClearance ↑  symmetry ↑  openness ↑
novelty ↑        materialWaste ↓ complexity ↓ assemblyRisk ↓
```

候选库先保留非支配解，再按特征向量距离选出多样子集。用户选择“更通透/更密集/更易做”时只是改变候选排序，不重新定义几何真伪。

新颖性特征可包含：实例数、环长度直方图、轨道类型、交叉图谱、半径分布、颜色轨道和开孔率；它衡量参数结构差异，不用渲染图像的感知距离作为唯一依据。

### 8.7 形状枚举：结构坐标与连续坐标分开

§8.1 的有界生成器只在**一个已知结构**（面锚点 + 正五边形）内采样，
因此它只能给出同一个花球的变体，不能发现新形状。形状枚举是它的上一层：

```text
L1 枚举结构坐标（离散、可穷举）：(群 G, 轴轨道, 单元路径, 手性)，按 §5.1b 相容律过滤
L2 在每个结构里搜索连续坐标 (相位, 尺寸, 轴距)：
     过滤 = 多投影 lk 一致（中心线不相交）+ 最近点在段内部 + 每个分量都被链接
     目标 = 最大化「不同分量中心线最小间距 / 边长」
L3 用现有内核标定：二分「山脊朝外可行的最大纸带宽」，倒推材料下限对应的最小球半径
```

L2 只需要中心线，不建网格，一次粗扫是秒级；只有 L3 需要跑完整 `buildModel`。
去重用结构签名（实例数、每分量交叉数直方图、lk 谱、轨道类型、手性），不用参数值。
算法细节、实测形状目录与与现有代码的差距见 [形状空间](06-form-space.md)。

一个必须写进默认值的结论：**除了 12 个五边形框，枚举出来的形状大多在
`weave.mode = 'alternating'` 下无解**（与 FIT 相同，见 §6.2）。
形状枚举的默认交织模式是 `none`（几何给定），
「是否存在一致的交替解」作为形状的一个特征记录，而不是合格线。

## 9. 用户自定义单元

M1 先做“受约束参数模板”，而不是任意 CAD：

- 选择正多边形；M2 再加入 `{p/q}` 星形；
- 编辑边长、宽度、角点、局部折角、开口/闭口；
- 添加有限种 port；
- 预览 2D 模板和单元 3D 形态。

其中 M1 只开放正多边形的边数、边长、宽度、相位和颜色；`{p/q}`、角点类型和 port 在 M2 开放。

第二阶段加入节点式路径编辑：吸附、等长、平行、角度、镜像和旋转对称约束。连续约束可用阻尼 Gauss–Newton/Levenberg–Marquardt；求解失败时保留最后有效状态并显示残差最高的约束。

任意面片折痕编辑器不与 MVP 同时开发；进入 P2 `panel-fold` 阶段时，可优先通过 FOLD 导入外部工具制作的单元。

## 10. 制作方案生成

### 10.1 单元归并与 BOM

在考虑允许的旋转、镜像、颜色和材料后，对实例的参数化配方做规范化哈希：

```text
recipeKey = hash(unitGeometryParams, fabricationRecipe, material, color, handedness)
```

相同 `recipeKey` 合并为一项 BOM，列出数量、备用比例、纸张面积、总折线和预计步骤数。几何近似相同但公差不同的单元不能只靠浮点哈希合并，必须量化到明确制造公差。

### 10.2 纸带模板

对闭合/开放纸带：

1. 按中心线弧长累积每段长度。
2. 在段连接处生成折线、折角和方向标记。
   拐角折线与纸带轴的夹角是 `γ = atan(tan(θ/2) / sin(φ/2))`（外角 `θ`、V 折二面角 `φ`），
   不是 `θ/2`：纸带先折成 V 槽再反折，折痕是角平分面与两翼的交线，展平后仍是一条直线。
   `φ = 180°`（摊平的平纸带）退回经典的 `γ = θ/2`。推导见
   [M1 实现记录 §2.2](05-implementation.md)。
3. 根据 closure 配方添加搭接或插锁区。
4. 标记正反面、纸纹方向、单元 ID、颜色和首尾方向。
   镜像是反向的，每个拐角仍然把纸带翻面，所以折线倾向与山/谷标记逐个拐角交替。
5. 输出 1:1 SVG；PDF 分页时附 100 mm 校准线。

厚纸折弯的中性层偏移不能只靠通用公式准确预测。首版提供经验 `foldAllowance` 和打印测试条，并在文档中记录实物校正值。

### 10.3 面片展开

对于可视为刚性面片组合的单元：

1. 在面邻接对偶图中选择生成树，未选边成为切口。
2. 从根面开始，沿共享边把相邻面旋转到平面。
3. 检测展开面重叠和过窄连接。
4. 用不同生成树做 beam search，目标是少切口、少重叠、紧凑和适合纸张。
5. 添加粘接片、编号和方向标记。

这生成的是 papercraft net，不等价于单张纸严格折纸设计。若用户要求严格折纸，需要单独的 Origamizer 类算法路线。

### 10.4 装配依赖

建立装配图：

- 节点：实例或必须同时处理的实例组；
- 边：join、lock、crossing、contains；
- 动作：`place`、`thread`、`close`、`lock`、`glue`。

M1 golden path 使用经过验证的胶粘闭环配方和显式线性实例顺序，只输出 `place → close → glue`。它仍生成同一 `assemblySteps[]` 中间表示，M4 再加入下面的通用依赖分析：

简单放置依赖可拓扑排序。交替闭环常产生强连通分量，这不代表设计错误，而是意味着需要穿入、保持柔性或最后闭合：

1. 对依赖图求 SCC。
2. 单节点无自环 SCC 按拓扑序输出。
3. 多节点 SCC 尝试预定义 threading/closure 配方和有限 beam search。
4. 无可验证配方时把该组标为“需要人工装配判断”，不能伪造线性步骤。

每一步生成参与实例、高亮颜色、前后状态、爆炸变换、相机和警告。用户可以手动调整步骤并把成功结果保存为配方。

## 11. 折叠有效性边界

Kawasaki 与 Maekawa 判据适合检查单顶点局部平折条件，但不能证明一个一般折痕图全局可平折，也不能证明含厚度、锁合和多模块的花球可装配。相关枚举研究也明确把它们用于局部 flat-foldability，见 [Ouchi 与 Uehara 2019](https://www.jstage.jst.go.jp/article/transinf/E102.D/3/E102.D_2018FCP0004/_article)。

因此：

- `panel-fold` 可运行局部角度和山谷数量检查；
- 全局层叠、自穿透、刚性折叠路径是更高等级检查；
- `strip-frame` 的关键往往是条带闭环、交织和装配，而非单顶点平折；
- UI 必须显示“必要条件通过”而不是“已证明可折”。

后续若做交互物理仿真，可参考 Ghassaei、Demaine、Gershenfeld 的 GPU 显式模型。其目标同样强调浏览器交互速度而非最高物理精度，见 [Fast, Interactive Origami Simulation using GPU Computation](https://erikdemaine.org/papers/OrigamiSimulator_Origami7/)。

## 12. 测试策略

### 12.1 性质测试

- 群作用后实例仍落在同一半径/锚点轨道。
- 任意 half-edge 的 `twin.twin == self`。
- 闭合 sweep 首尾位置、横向和法向在容差内一致。
- parity solver 对任意树必可解，对矛盾环必报告冲突。
- 同一 seed 在并行与串行执行下结果一致。
- 模板弧长加 allowance 后与 3D 配方长度一致。

### 12.2 金标准模型

- 简单四面体纸带骨架：验证锚点和 BOM。
- Five Intersecting Tetrahedra 类模型：验证对称轨道、链接和交织。
- 参考图 2 的方框球近似：验证大量同型实例与配色。
- 参考图 3 的多层框架近似：验证层、相位和净空。
- 人工构造的不可解奇偶环：验证错误定位。
- 有意模板重叠和无装配序的样例：验证失败不被掩盖。
