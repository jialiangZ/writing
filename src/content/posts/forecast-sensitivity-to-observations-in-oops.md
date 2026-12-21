---
title: "在 OOPS 里做观测影响估计：重新精读 ECMWF TM 939"
description: "同一批观测，OOPS 算出的总影响为何只有 IFS 的 0.778？从对偶向量跨网格、VarQC 权重记账到 Langland–Baker 闭合，重新精读 ECMWF TM 939 的 FSOI 移植与诊断。"
pubDatetime: 2026-12-22
lang: zh
kind: longform
tags: ["data-assimilation", "fsoi", "adjoint", "ecmwf", "oops", "observation-impact"]
---

> [!note] 速览卡片
> **论文**：*Forecast sensitivity to observations in OOPS*
>
> **作者**：Marcin Chrust、Magnus Lindskog
>
> **出处**：ECMWF Technical Memorandum 939，2026 年 11 月，24 页
>
> **一句话结论**：ECMWF 把基于伴随的观测影响诊断 FSOI 从 IFS 移植到 OOPS。默认口径把变分质量控制权重计入影响时，34 个循环的 OOPS 总影响为 IFS 的 0.778；改用同一定义后，两循环测试为 0.97。两种定义都没有闭合实测预报误差变化，IFS 更接近 Langland–Baker 估计只是两个偏差相互抵消。
>
> **三条要点**
> 1. **方法**：`ForecastSensitivity` 计算预报误差梯度 $g_a,g_b$，平方根最小化器的 FSOI 模式解一次线性问题并写出逐观测影响。关键是把梯度当对偶向量，用伴随谱变换跨 O256/N128 网格搬运。
> 2. **关键结果**：$C\varepsilon$ 的相关和振幅比均为 1.0000；大中尺度梯度相关至少 0.95；默认 34 循环 OOPS/IFS 为 0.778，同定义两循环为 0.97；带权 OOPS 影响为所分解 Langland–Baker 估计的 0.82，未带权 IFS 为 1.06。
> 3. **边界 / 记忆点**：默认差异主要是 QC 权重的记账口径，不是移植实现失败；IFS 未带权更贴近实测变化是因为重新计入被 QC 压低的 departure。两者都不是真实非线性、带质量控制分析的敏感性。
>
> **适合谁读 · 难度**：资料同化、数值预报、伴随方法、OOPS/IFS 迁移，或关心“代码重写后指标为何变化”的读者。需要一点 4D-Var 与伴随模型基础。
>
> **代码 / 数据 / 项目页**：暂未找到官方公开代码或独立复现数据包。论文附录 A 给出 ECMWF 内部仓库分支与 JIRA 线索（IFS-4937），实验 commit 在原文表 9。

## 导语

同一批观测，换一套程序计算，总影响少了约 22%。问题通常会被立即归因到“实现 bug”，但 ECMWF TM 939 给出的解释更细：先确认范数和梯度是否一致，再确认影响定义是否一致，最后才看这些影响能否闭合实测的预报误差变化。

这篇备忘录真正值得细读的地方，不只是 OOPS 重写，而是它把一个业务诊断移植拆成了三层问题：**表示层**——敏感度梯度不是普通场，必须按对偶向量搬运；**定义层**——OOPS 默认把变分质量控制权重计入影响，IFS 没有；**近似层**——FSOI 问题本身只对应冻结权重、背景线性化、单次截断最小化的线性问题，而不是真实非线性 QC 分析的敏感性。

## 问题与背景

FSOI（forecast sensitivity to observations，观测敏感度影响）用模式与同化系统的伴随，估计每条被同化观测对短期预报误差减少的贡献。相比逐批移除观测重跑的观测系统试验（OSE, observing system experiment），FSOI 只额外做一次最小化，就能按仪器、通道、变量、层次、区域或时间拆分影响。ECMWF 已经在 IFS 的 FSOBS（forecast sensitivity to observations suite）中业务化使用它。

4D-Var 已经迁到 OOPS（Object-Oriented Prediction System），但 FSOBS 仍依赖 IFS 中只为 FSOI 保留的旧配置和线性模型。把它移到 OOPS，可以删掉这些维护负担，也让 FSOI 复用当前 4D-Var 的模型、观测算子和质量控制。唯一被明确关闭的是敏感度运行中的线性化地表方案，原因是 27 小时窗口内需要稳定性（原文 §3.2、§5）。

但移植不是把公式照抄一遍。这里至少有三类坑：

1. 敏感度梯度是线性泛函，不是普通格点场，跨网格搬运时如果像场一样插值，量纲和幅度都会出错。
2. 变分质量控制权重 $W$ 是否进入影响项，会直接改变“逐观测影响之和”的记账口径。
3. 业务 FSOBS 的误差范数与 FSOI 问题并不是同一个同化增量：影响分解 long-window 分析增量，误差范数却验证 early-delivery 预报。

## 核心想法与定位

这篇论文的核心想法可以一句话概括：**把 IFS 的 FSOBS 重建到 OOPS 中，并用“实现等价 / 定义一致 / 闭合检验”三层证据链审计它。**

它没有提出一个新的 FSOI 公式，而是把已有方法迁移到现代对象化系统后，回答三个问题：

| 检验层 | 本文怎么做 | 为什么重要 |
| --- | --- | --- |
| 实现等价 | 比较 OOPS 与 IFS 的 $C\varepsilon$、谱梯度和格点梯度 | 证明范数、伴随、谱变换没有搬错 |
| 定义一致 | OOPS 打开或关闭“W 进入影响项”的开关，与 IFS 同口径比较 | 区分“代码差异”与“影响定义差异” |
| 闭合检验 | 将逐观测影响总和与 Langland–Baker 估计、实测误差变化比较 | 判断 FSOI 是否还能解释真实预报改进 |

> [!tip] 评注｜值得注意
> 这篇文章的方法论价值在于它把系统移植后的指标差异拆开了：先别急着说“OOPS 算错”，要先把实现、定义、近似三层差异分开。若这三层没有拆开，业务诊断里任何比值变化都容易被过度解释。

## 方法拆解

### 从误差范数到两个梯度

FSOI 需要一个预报误差指标。论文用 $C$ 范数定义误差：

$$
e=\frac12\varepsilon^{\mathsf T}C\varepsilon,
\qquad
\varepsilon=x_f-x_v.
$$

这里的 $C$ 是干总能量范数：平均球面、积分模型层，湿度项不进入。原文指出 $e$ 的单位是 J kg⁻¹ Pa；除以重力加速度后相当于全球平均干能量每单位面积（原文 §2.1）。

FSOI 先沿预报路径计算误差梯度。按伴随关系（原文式 (3)）：

$$
g=\frac{\partial e}{\partial x_0}=M^{\mathsf T}C(x_f-x_v),
$$

其中 $g_a$ 和 $g_b$ 分别是分析预报和背景预报路径上的梯度。给定分析 $x_a$ 和背景 $x_b$，二者各自积分到同一验证时间，得到误差 $e_a,e_b$；分析增量 $\delta x_a=x_a-x_b$ 带来的误差变化再按 Langland–Baker 形式近似（原文式 (4)）：

$$
\delta e=e_a-e_b\approx \frac12(g_a+g_b)^{\mathsf T}\delta x_a.
$$

原文强调，若模式线性，式 (4) 对二次 $e$ 是精确的；否则若每个梯度沿自己的预报路径计算，误差为 $\delta x_a$ 的三阶项。

`ForecastSensitivity` 应用负责计算 $g$：它从初值积分非线性模式并记录线性化轨迹，读取验证时刻误差并施加 $C$，再沿轨迹积分伴随模型，写出 $t_0$ 处的梯度。它不需要观测、背景误差协方差或最小化器，因此是一个相对独立的工具。

```text
Algorithm 1  ForecastSensitivity：计算一条预报误差梯度

输入：初值 x0、验证时刻的预报误差或验证分析、线性化轨迹设置
输出：t0 处的敏感度梯度 g = M^T C epsilon

1: 从 x0 积分非线性模式，按内层分辨率记录线性化轨迹  ▷ sensitivity window 27 h
2: 读入验证时刻误差 epsilon，施加范数矩阵 C  ▷ OOPS 在格点上应用干总能量范数
3: 沿记录轨迹反向积分伴随模型，写出初始梯度 g  ▷ 可另存 C epsilon 用于 IFS/OOPS 对比
```

有一个业务细节容易被忽略：在 FSOBS 配置中，$g_a$ 和 $g_b$ 都从 long-window 分析 $x_a$ 出发计算，而不是 $g_b$ 从 $x_b$ 的预报出发。原因是 operational early-delivery 系统使得 $x_b^f$ 并不经过 $x_b$。这会让第三阶精确性的“每个梯度沿各自预报”条件打了折扣，但 OOPS 只是复现 IFS 旧配置，并在后面把它作为需要修正的近似之一（原文 §3.2、§5）。

### 梯度是“对偶向量”：O256 到 N128 的谱变换搬运

敏感度运行使用 O256 立方八面体格，最小化内层使用 N128 约化 Gaussian 格。两者表示同一个 T255 截断，但梯度不能像普通场那样直接插值。

原因很数学：我们要保护的是任意增量 $\delta x$ 上的方向导数 $g^{\mathsf T}\delta x$，而不是格点数值本身。设 $S$ 为谱到格点变换，则正变换中的格点增量会先经过 $S^{-1}$；伴随回来时，格点梯度为

$$
g=(S^{-1})^{\mathsf T}\gamma = Q S\gamma,
$$

其中 $\gamma$ 是谱梯度，$Q$ 是 Gaussian quadrature weights。也就是说，格点上的 $g$ 自带积分权重，量级约为 $1/N$。如果跨网格时把 $g$ 当普通场处理，O256 的数值会被原样搬到点数更少的 N128 上，梯度幅度会偏小。原文给出点数比 $271360/88838\approx3.05$，并提到第一版 OOPS 套件因为这样处理，总影响明显偏小。

正确做法是把梯度作为谱系数搬运：

![图 1：O256 敏感度梯度经谱系数 γ 转到 N128 最小化网格的示意（自绘）](../../assets/posts/forecast-sensitivity-to-observations-in-oops/dual-gradient.png)

原文 §3.3 的链条可以压缩成三步：

```text
Algorithm 2  敏感度梯度的跨网格搬运

输入：O256 敏感度梯度 g1
输出：N128 最小化可读的格点梯度 g2

1: gamma ← S1^T g1  ▷ 在源网格上用伴随逆变换取回谱梯度
2: g2 ← (S2^{-1})^T gamma  ▷ 在目标网格上按对偶向量写出
3: 最小化首个伴随变换施加 S2^T，重新得到 gamma  ▷ 网格权重在变换对中抵消
```

关键条件是两套网格都准确变换同一截断，即 $S^{-1}S=I$。O256 与 N128 在 T255 下满足这一点；附录 B 说明其精度取决于谱变换而非精确构造。由于保存的是谱梯度，OOPS 与 IFS 的梯度可直接比较。

### 平方根最小化器的 FSOI 模式：一次线性求解写出逐观测影响

没有变分质量控制时，增量 4D-Var 解最小化问题得到

$$
\delta x_a = A^{-1}H^{\mathsf T}R^{-1}d,
\qquad
A=B^{-1}+H^{\mathsf T}R^{-1}H.
$$

代入误差变化后，观测影响为

$$
\delta e_i=d_i[R^{-1}Hz]_i,
\qquad
Az=\frac12(g_a+g_b).
$$

这是 Langland–Baker 的经典形式之一（原文式 (6)）。

带变分质量控制时，内层问题冻结质量权重 $W$，Hessian 变成

$$
B^{-1}+H^{\mathsf T}WR^{-1}H.
$$

OOPS 默认使用带权影响：

$$
\delta e_i=d_i[WR^{-1}Hz]_i,
\qquad
\left(B^{-1}+H^{\mathsf T}WR^{-1}H\right)z
=\frac12(g_a+g_b).
$$

这是原文式 (9)。平方根最小化器用 $B=UU^{\mathsf T}$ 与控制变量 $v$ 写成（原文式 (10)）：

$$
\left(I+U^{\mathsf T}H^{\mathsf T}WR^{-1}HU\right)v
=U^{\mathsf T}\frac12(g_a+g_b),
\qquad
z=Uv.
$$

```text
Algorithm 3  OOPS FSOI 模式的最小化与逐观测记账

输入：ga, gb, d, H, W, R, 背景误差因子 U
输出：每条观测的影响 delta_e_i

1: 求解 (I + U^T H^T W R^{-1} H U) v = U^T 1/2(ga + gb)  ▷ Lanczos 固定 62 次迭代
2: z ← U v
3: 对每条观测计算 delta_e_i ← d_i [W R^{-1} H z]_i  ▷ 默认带权；关闭开关则去掉 W
4: 将 delta_e_i 写入 ODB 的 fc_sens_obs 列  ▷ MARS type=FSOIFB
```

这里有两个实现细节很重要。第一，FSOI 模式要求单个外循环：影响使用第一个外循环的背景 departure 和线性化。第二，Lanczos 在固定 62 次迭代后截断，逐观测影响之和精确等于 $b^{\mathsf T}v_k$，其中 $b=U^{\mathsf T}H^{\mathsf T}WR^{-1}d$，但只近似等于 $\frac12(g_a+g_b)^{\mathsf T}\delta\tilde x$，因为从预报梯度 $\frac12(g_a+g_b)$ 与从 $b$ 出发构建的 Krylov 空间不同。这个 $\delta\tilde x$ 也不一定是真实分析增量 $\delta x_a$（原文 §3.4、§4.5）。

### VarQC 权重进入影响项，改变的是“记账”

OOPS 和 IFS 默认差异的核心不是解出了不同的 $z$，而是 $z$ 之后如何把误差变化分摊到每条观测。

原文式 (9) 的 OOPS 默认影响为：

$$
\delta e_i^{\mathrm{OOPS}}=d_i[WR^{-1}Hz]_i.
$$

IFS 实现则把权重留在 Hessian 里，但影响项不乘 $W$：

$$
\delta e_i^{\mathrm{IFS}}=d_i[R^{-1}Hz]_i.
$$

两者之差是

$$
\sum_i d_i(1-w_i)[R^{-1}Hz]_i.
$$

这就是原文式 (11)。它的含义很直接：一条被 QC 压低的观测，$w_i$ 很小，对分析的影响被冻结权问题扣掉了；但 IFS 未带权定义仍按它的完整 departure $d_i$ 记账。OOPS 带权定义才是与它实际求解的冻结权重问题自洽的口径。

![图 2：OOPS 默认带权影响与 IFS 未带权影响的定义差异（自绘）](../../assets/posts/forecast-sensitivity-to-observations-in-oops/varqc-impact.png)

这解释了一个看似矛盾的结果：**IFS 未带权总影响更接近实测误差变化，并不意味着 IFS 的敏感性更真实。**它只是重新计入了 QC 扣掉的部分，恰好补偿了 FSOI 问题本身的系统低估。

> [!tip] 评注｜值得注意
> 这类“记账口径差异”在评估指标移植中很常见。若只看总指标，可能误以为旧定义更接近现实；但只要把定义拆开，就会发现新定义自洽、旧定义补偿。对业务诊断来说，自洽定义通常更适合长期解释，除非你明确知道补偿是目标。

### 配置中的两套同化：误差范数和 FSOI 指向不同状态

FSOBS 并不是围绕单一“分析”运行。原文表 1 和第 7 页 Figure 1 说明，12 UTC 循环里至少用到 long-window 4D-Var 与 early-delivery 4D-Var：

![图 3：FSOBS 在 12 UTC 循环中使用的状态时间线（原文第 7 页 Figure 1）](../../assets/posts/forecast-sensitivity-to-observations-in-oops/states.png)

图源：原文第 7 页，Figure 1。蓝色是 long-window 4D-Var（lwda），橙色是 early-delivery 4D-Var（oper），绿色是伴随积分。

具体关系如下：

| 计算部分 | 使用状态 |
| --- | --- |
| Hessian、departures $d$ | long-window 06 UTC 分析出发后的 3 h 预报 $x_b$ |
| $g_a$、$g_b$ 的伴随积分 | 从 long-window 09 UTC 分析 $x_a$ 出发的预报 |
| 误差范数中的 $x_a^f$ | 从 early-delivery 12 UTC 分析出发的 24 h 预报 |
| 误差范数中的 $x_b^f$ | 从 early-delivery 00 UTC 分析出发的 36 h 预报 |
| 验证分析 $x_v$ | 次日 12 UTC 的 early-delivery 分析 |

因此，误差范数和 FSOI 分解并不是同一个同化系统：影响分解 long-window 分析增量，误差范数却验证 early-delivery 预报；窗口起点的 $x_b^f$ 只是一个 9 h 状态，不是 FSOI Hessian 所用的 $x_b$。这不是 OOPS 新引入的错误，而是 IFS 旧配置原本就有、OOPS 移植时被忠实保留的特征。

> [!tip] 评注｜存疑
> 业务系统往往在历史配置中保留不一致，因为验证分析、提前发布分析和循环分析服务于不同产品目标。移植时“忠实复制旧配置”是正确起点，但如果最终指标被用于科学解释，这种状态不一致必须被单独量化。

## 证据链

比较实验覆盖 2026 年 5 月 15 日至 31 日的 34 个循环（00 和 12 UTC），IFS 参考实验 `jdbs`，OOPS FSOI 实验 `jdbt`。两者使用相同观测与 CY50R1 周期，观测数量每个循环差异在 0.3% 以内。单循环诊断使用 development experiments `jbv7`/`jbv8`，匹配定义的两循环比较使用 `jdit`；配置一致性诊断使用 `jdkc`/`jdkd`（原文表 2）。

### 实现等价：范数和梯度基本一致

| 主张 | 证据与原始数字 | 原文位置 | 支持程度 / 边界 |
| --- | --- | --- | --- |
| OOPS 与 IFS 计算出的 $C\varepsilon$ 等价 | 相关和振幅比均为 1.0000，对所有变量、层和波数带成立 | §4.2 p.10；附录 B.3 p.23 | supported |
| OOPS 梯度在大中尺度接近 IFS | 总波数 $n\le120$、模型层 1–130 内，相关至少 0.95，振幅比 0.96–1.04 | §4.2 p.10；表 3 p.11 | supported for large/medium scales |
| 近地面和小尺度梯度差异较大 | 最底层风相关 0.12–0.32；波数越高（尺度越小）和层次越低越明显 | §4.2 p.10；表 3 p.11 | partial: linear physics/dynamics settings matter |
| 梯度差异对总影响不是主因 | 用 IFS 梯度启动 OOPS 最小化，总影响变化小于 1% | §4.2 p.11 | supported in tested cycle |

这部分证据较强：范数等价说明 OOPS 的格点能量范数和 IFS 谱范数在实现上可匹配；梯度等价说明伴随谱变换和对偶向量处理没有根本错误。

近地面差异来自线性物理/动力设置。原文单循环测试显示，把 IFS 敏感度运行的表面层开关改成 4D-Var 配置后，第 137 层涡度和散度梯度相关从 0.19/0.24 提升到 0.94/0.95，振幅比在 1% 以内；温度在近地面仍相关较弱（0.51 at level 137）。这些差异没有显著改变总影响。

### 默认差异：主要是影响定义

34 个循环的总影响为：

| 类型 | IFS 总影响 | OOPS 总影响 | OOPS/IFS |
| --- | --- | --- | --- |
| Total | $-5590800$ | $-4350242$ | 0.778 |
| Aircraft | $-863563$ | $-523474$ | 0.61 |
| Surface stations | $-240499$ | $-130841$ | 0.54 |
| Radiosondes | $-186188$ | $-107747$ | 0.58 |
| All-sky radiances | $-1412816$ | $-1090113$ | 0.77 |
| Clear-sky radiances | $-1494831$ | $-1266036$ | 0.85 |

数据来自原文表 4（p.14），单位是 $e$。逐循环比值 0.72–0.82；常规观测比值 0.54–0.61，卫星类/GPS 等比值 0.77–0.94。论文把总差异来源归为常规观测 48%、all-sky radiances 26%、clear-sky radiances 18%（§4.3 p.12）。

当 OOPS 把权重从影响项去掉，改到与 IFS 同口径后，两个循环的总比值从 0.78 上升到 0.97；带 QC 权重的常规和 all-sky 类型进入 0.91–1.08。表 5（p.15）给出典型类型：

| 观测类型 | Default | Matched |
| --- | --- | --- |
| Surface stations | 0.47 | 0.91 |
| Aircraft | 0.61 | 0.99 |
| Radiosondes | 0.68 | 1.07 |
| Drifting buoys | 0.68 | 1.01 |
| PILOT | 0.51 | 0.92 |
| All-sky radiances | 0.74 | 1.08 |
| Clear-sky radiances | 0.86 | 0.86 |
| Total | 0.78 | 0.97 |

飞机风按标准化 departure 的分组最能说明机制。原文表 6（p.15）中，未匹配时：

| 标准 departure $\lvert d_i/\sigma_i\rvert$ | 观测数 | Default | Matched |
| --- | --- | --- | --- |
| 0–0.5 | 828 464 | 0.85 | 0.96 |
| 0.5–1 | 550 811 | 0.88 | 0.99 |
| 1–2 | 407 392 | 0.71 | 1.02 |
| 2–3 | 82 791 | 0.49 | 1.04 |
| $\ge3$ | 24 219 | 0.33 | 1.03 |

departure 越大，未带权/带权定义差异越明显。QC 权重本身随大 departure 减小；但 OOPS 默认影响把这些被压低的观测少记，而 IFS 口径仍按完整 departure 记账。

### 残留差异：legacy IFS 最小化配置

即使同定义，仍有两类残留差异：

1. **2 m temperature**：它没有 QC 权重，但逐观测一致性较差。原文单循环测试发现，IFS FSOI 最小化仍使用 simplified tangent-linear/adjoint physics（LSPHLC、LSLPHY），而 OOPS 使用 4D-Var 线性物理。关闭 IFS 这些简化后，2 m 相关从 0.73 升到 0.97，振幅比从 0.82 升到 1.04；总比值几乎不变。
2. **Clear-sky radiances**：也没有 QC 权重，但 OOPS/IFS 比值停在 0.86。开发实验中，把 IFS 最小化改成 4D-Var 的格点湿度和 LSPRT 后，IASI 从 0.58 升到 1.03，总比值只从 0.76 到 0.77。这说明剩余差异指向 spectral humidity 或 LSPRT，但二者无法被这个测试拆开。

All-sky radiances 则是另一类未解释问题：匹配定义下总影响比值 1.08，但逐观测相关仍低（0.68，表 7）。原文指出两套系统的线性化轨迹不同，IFS 插值高分辨率轨迹，OOPS 跑一个 forced low-resolution trajectory；这尤其可能影响云相关观测，但未测试。

### 与实测误差变化闭合：为什么 1.06 不是“更好”的证据

原文表 8（p.17）给出 34 个循环的 Langland–Baker 估计与影响总和：

| 增量 | Langland–Baker estimate | / measured change | OOPS / estimate | IFS / estimate |
| --- | --- | --- | --- | --- |
| $\delta x_a$（long window，影响所分解） | $-5.29\times10^6$ | 0.80 (0.69–0.95) | 0.82 (0.78–0.86) | 1.06 (1.00–1.13) |
| $\delta x_a^e$（early delivery） | $-2.29\times10^6$ | 0.34 (0.30–0.41) | 1.90 (1.65–2.10) | 2.44 (2.12–2.76) |
| $\delta x_a^f$（error norm 对应） | $-4.51\times10^6$ | 0.68 (0.62–0.74) | 0.96 (0.83–1.11) | 1.24 (1.07–1.42) |

34 个循环的实测误差变化为

$$
e_a-e_b=-6.65\times10^6.
$$

OOPS 带权总影响为 $-4.35\times10^6$，约为实测变化的 0.65；IFS 未带权总影响为 $-5.59\times10^6$，约为 0.84。看起来 IFS 更接近实测，但这不是支持 IFS 定义更正确的证据。论文指出，IFS 口径多出的部分正是式 (11) 补回的 QC 扣减项；它和 FSOI 近似造成的约 18% 低估相互抵消。

FSOI 近似至少包括：围绕背景线性化，而不是最后外循环的 $x_{K-1}$；QC 权重在 background departure 处评估，而不是分析残差；TL255/900 s 的单次最小化，而不是最后外循环 TL511/450 s；62 次固定迭代截断。原文强调这些近似贡献尚未被拆开。

一致性诊断也值得注意：在 15–16 五月 4 个循环的 consistent long-window norm 配置中，Langland–Baker estimate 对实测变化仍只有 0.67，OOPS/IFS 相对各自 estimate 仍分别为 0.80 和 1.06。也就是说，误差范数不一致确实存在，但它不足以解释主要缺口。

> [!tip] 评注｜延伸
> 这类闭合审计可迁移到任何“解释型指标”的移植项目：先别问总数好不好看，而要问这个总数分解的对象是否真的一致。若估计量和被分解量不是同一个系统，0.97 和 1.06 这类比值都可能被错误解释。

## 边界与开放问题

论文明确给出的主要边界如下：

- **FSOI 是冻结权重问题的敏感性**，不是完整非线性、带 QC 依赖的分析敏感性。权重与线性化都被冻结。
- **QC 权重在 background departure 上评估**，而 background departures 通常大于分析残差，因此权重通常比最后内层更小；原文据此指出，大 departure 观测的影响削减在背景权重口径下很可能被高估。原文把它列为未来实验 B。
- **FSOI 最小化是单个外循环、背景线性化、TL255/900 s 分辨率**，而实际 4D-Var 分析会经过多外循环到 TL511/450 s。
- **62 次固定 Lanczos 截断** 导致逐观测影响之和精确对应 $b^{\mathsf T}v_k$，而非完整估计量；这也是一项近似。
- **误差范数与 FSOI 问题指向不同同化**：影响分解 long-window increment，误差范数验证 early-delivery forecasts。论文在步骤 E 中提出应让二者指向同一 assimilation。
- **验证分析不是完全独立**：误差范数用的次日验证分析与被验证分析来自同一循环链，因此 measured reduction 可能受验证分析误差相关影响。

原文的未来工作 A–F 很有价值：

| 步骤 | 想验证的问题 |
| --- | --- |
| A 收敛性 | 62 次迭代改一半或加倍，看 FSOI solve 截断造成多少差异 |
| B QC 权重位置 | 权重改用 analysis residuals 评估，而不是 background departures |
| C 分辨率与时间步 | sensitivity/minimization 用最后外循环 TL511、450 s |
| D 分析点线性化 | 用 4D-Var analysis trajectory 提供线性化、残差和 effective departures（原文式 12） |
| E 一致状态配置 | 让误差范数和 FSOI 问题都指向 long-window 或 early-delivery 同一系统 |
| F 更新 IFS 配置 | 把 IFS minimization 更新到 4D-Var 配置后重新比较 |

这些步骤不是“移植收尾”，而是决定 FSOI 能否继续作为可解释业务指标的关键。

## 结语

**如果只记住三件事**

1. **梯度不是场**：敏感度梯度是对偶向量，跨网格必须经过谱系数 $\gamma$ 和伴随变换；直接插值会让影响明显偏小。
2. **0.778 主要是定义差异**：34 循环 OOPS 默认把 VarQC 权重纳入影响，IFS 不纳入；改同定义后两循环为 0.97。飞机风等大 departure 观测尤其能看出 QC 扣减。
3. **更接近实测不等于更正确**：两种定义都未闭合实测误差变化，Langland–Baker 估计也只解释约 2/3；OOPS 带权为所分解估计的 0.82，IFS 未带权为 1.06。IFS 更接近只是补回被 QC 扣掉的 departure，抵消了 FSOI 共有近似造成的低估。

**延伸方向**：按原文 A–D 分离共有近似对约 18% 缺口的贡献；按 E 统一范数与 FSOI 指向的同化系统；若要把 FSOI 用于业务判断，应与 OSE 或独立验证结合，不宜只看总影响闭合。

## 延伸阅读 / 复现资源

- **Code / data / project page**：暂未找到官方公开代码或独立复现数据包。论文附录 A 给出 ECMWF 内部实现分支（`ifs-source`、`ifs-scripts`、`ifs-suites`、`OOPS`，JIRA `IFS-4937`）与实验 commit（表 9）。
- **Reproduction notes / compute**：这是 ECMWF 业务诊断实验，需要 IFS/OOPS 套件、CY50R1 配置、ODB/MARS 的观测与影响归档、验证分析，以及 2026 年 5 月 15–31 日 00/12 UTC 的 34 个业务循环。关键配置见原文表 10：干总能量范数 $C$、`LESURF2=.false.`（灵敏度运行关闭线性化地表方案）、`write_spec_ad` / `read_spec_ad` 的谱伴随读写、`fsoi.forecast_sensitivity_an` / `fsoi.forecast_sensitivity_bg`、`fsoi.varqc_weights_in_impact`（默认 true）、`fsoi.obs_sensitivity`；62 次固定 Lanczos 迭代见 §3.4。论文也提到 `ForecastSensitivity` 有 Lorenz 95 与准地转 toy model 可执行程序，适合先验证工具链，但不足以复现业务 ODB/MARS 诊断。
- **Further reading**：
  - [Langland & Baker (2004)](https://doi.org/10.3402/tellusa.v56i3.14413) — FSOI/Langland–Baker 估计的原始框架，理解误差变化如何被逐观测分解。
  - [Errico (2007)](https://doi.org/10.1111/j.1600-0870.2006.00217.x) — 讨论伴随观测影响量的近似阶数，理解“每个梯度沿各自预报”的第三阶误差条件。
  - [Trémolet (2008)](https://doi.org/10.1111/j.1600-0870.2008.00349.x) — 增量变分同化中的观测敏感性与影响推导背景，有助于理解冻结权重与截断最小化下的近似。

---

## 论文信息

Marcin Chrust, Magnus Lindskog, *Forecast sensitivity to observations in OOPS*, ECMWF Technical Memorandum 939, November 2026, 24 pp. [ECMWF eLibrary](https://www.ecmwf.int/en/elibrary/81753-forecast-sensitivity-to-observations-oops) · [原文 PDF](https://www.ecmwf.int/sites/default/files/elibrary/112026/81753-forecast-sensitivity-to-observations-in-oops.pdf). 本文公式、图、表编号和页码均指原文 PDF；代码与数据链接见上。
