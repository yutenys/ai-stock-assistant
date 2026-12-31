# 全策略统一整合与零未来函数 WFO 优化报告（2026-12-30）

## 一、统一架构（`unified-strategy-v1`）

将原有 6 套彼此独立的策略/风控模块收敛为单一来源真理 [lib/unified-strategy-engine.js](file:///e:/aicodes/ai-stock-assistant/lib/unified-strategy-engine.js)，统一贯穿 **回测验证 → 桌面端荐股与个股详情 → 09:00 微信推送 → 按日期自动收藏**：

1. **12Y三周期融合模型 (`cycle12y`)**：读取 `cache/cycle-signals.json`（`1-shallow` / `20-lotReserve` / `60-reserve`），提供低吸限价 `bid`、权重与资金同向投票 `flowVote`。
2. **全市场 WFO 三周期 (`wfoHorizon`)**：复用 [lib/multi-horizon-alpha.js](file:///e:/aicodes/ai-stock-assistant/lib/multi-horizon-alpha.js)，并融入本次 WFO 样本外验证通过的 **12Y-R19 `openReach20 >= 4`（+0.10）排序加成**。
3. **短线修复影子 R1/R2/R3 (`shortRebound`)**：复用 [lib/short-rebound.js](file:///e:/aicodes/ai-stock-assistant/lib/short-rebound.js)，识别修复结构与 `invalid/overheated` 警示。
4. **经典策略平台 7 套策略 (`strategyRegistry`)**：复用 [lib/strategy-platform.js](file:///e:/aicodes/ai-stock-assistant/lib/strategy-platform.js)（剔除影子策略后计入共识）。
5. **10 维综合研究分 + 模块龙头定位 (`composite10d`)**：复用 [lib/composite-analysis.js](file:///e:/aicodes/ai-stock-assistant/lib/composite-analysis.js) 与 `moduleLeaderProfile`。
6. **ICT/PA 因果结构与组合风控 (`ictPaRisk`)**：复用 [lib/ict-pa-structure.js](file:///e:/aicodes/ai-stock-assistant/lib/ict-pa-structure.js)（成本校正空间 R、双上限整手定仓、20 日滚动回撤降档、2 次连亏 5 日冷静期、S14 九行复盘模板）。

### 统一硬/软风控闸门
- **硬拦截（`exposureMultiplier = 0`、`风控回避`）**：红紫政策监控异动已触发、谨慎风险舆情、公司高风险拦截、连续 2 次止损处于冷静期。
- **软降权（仓位缩放 + 提示）**：琥珀临近政策异动（`0.6x`）、ICT/PA 结构警示 ≥2 项（`0.8x`）、组合近 20 日滚动回撤降档（`0.5x`）。

## 二、全市场 5,079 股零未来函数 WFO 消融结果

运行脚本：[scripts/backtest-unified-strategy-wfo.cjs](file:///e:/aicodes/ai-stock-assistant/scripts/backtest-unified-strategy-wfo.cjs)（盲测 `t+1` 开盘买入、T+1 锁仓、一字涨跌停拦截、保守同日先止损、完整 A 股手续费与 10bp / 20bp 双倍/四倍滑点；区间 FULL=`2024-10-15..2026-12-29` 539日，2Y=`2024-12-30..2026-12-29` 485日）。

### 1. 短线（`T+5`）消融
| 变体 | FULL 10bp | 2Y 10bp | WFO-OOS 10bp | WFO-OOS 20bp | Amb | 结论 |
|---|---:|---:|---:|---:|---:|---|
| `S0_base_T5_TP5`（基线） | +91.6% / 59.4% / DD 24.1% | +70.3% / 58.8% | +29.2% / 54.3% / Sh 0.86 | +7.3% / 53.1% / DD 29.2% | 0 | 基线 |
| **`S3b_openReach_bonus`** | **+96.1% / 60.6% / DD 24.1%** | **+70.3% / 60.0%** | **+39.1% / 57.2% / Sh 0.99** | **+25.8% / 56.6% / DD 23.3%** | **0** | **采纳（全样本外全面提升）** |
| `S3_shallow_exit_1.5%` | +86.5% / 62.1% / DD 22.3% | +62.5% / 61.7% | +43.4% / 59.9% / DD 20.0% | +11.2% / 57.3% / DD 28.3% | 0 | 写入弱势退出纪律参考 |
| `S4_DDthrottle_cooldown` | +68.9% / 59.4% / DD 18.8% | +60.0% / 58.8% | +32.3% / 55.6% / DD 16.9% | +5.9% / 53.4% / DD 20.1% | 0 | 组合级可选风控开关 |
| `S2_reboundR1R2_bonus` | +70.7% / 58.1% | +39.7% / 56.6% | +22.7% / 54.9% | +8.1% / 53.4% | 0 | 剔除（伤害收益） |
| `S1_partial3_BE_TP8` | +73.9% / 64.1% | +45.9% / 62.7% | +33.5% / 62.5% | +14.8% / 59.4% | 5–6 | 剔除（引入歧义且降收益） |

### 2. 中线（`T+15`）消融
| 变体 | FULL 10bp | 2Y 10bp | WFO-OOS 10bp | WFO-OOS 20bp | Amb | 结论 |
|---|---:|---:|---:|---:|---:|---|
| **`M0_base_T15_TP8`（基线）** | **+129.3% / 65.2% / DD 19.0%** | **+90.3% / 63.1%** | **+61.7% / 61.2% / Sh 1.53** | **+56.4% / 58.5% / Sh 1.45** | **0** | **保持核心** |
| `M2_R24_cool_R2_bonus` | +141.7% / 65.1% / DD 16.7% | +102.7% / 64.1% | +59.3% / 61.6% | +52.7% / 61.7% | 0 | 剔除（WFO 略降防过拟合） |
| `M1_partial5_BE_TP12` | +115.2% / **73.4%** | +71.5% / **70.7%** | +55.4% / **69.8%** | +40.5% / 67.1% | 0–1 | 高胜率备选参考 |
| `M3_DDthrottle_cooldown` | +125.3% / 65.2% / Sh **2.01** | +81.8% / 63.1% / Sh 1.70 | +59.4% / 60.9% / DD **17.8%** | +40.4% / 58.4% | 0 | 显著降回撤提夏普 |

### 3. 长线（`T+60`）消融
| 变体 | FULL 10bp | 2Y 10bp | WFO-OOS 10bp | WFO-OOS 20bp | Amb | 结论 |
|---|---:|---:|---:|---:|---:|---|
| **`L0_base_T60_P10_TP30`（基线）** | **+71.1% / 73.9% / DD 16.2%** | **+47.5% / 69.0%** | **+33.2% / 71.0% / Sh 1.21** | **+20.7% / 65.2% / DD 23.4%** | **0** | **保持核心** |
| `L3_DDthrottle_only` | +62.8% / 73.9% / DD **13.9%** / Sh **1.70** | +46.0% / 67.3% / DD **17.8%** / Sh **1.33** | +29.2% / 71.0% / DD **15.6%** / Sh **1.28** | **+22.0% / 67.0% / DD 20.1% / Sh 1.07** | 0 | 显著降回撤提夏普 |
| `L1_R24_downRatio_bonus` | +43.8% / 66.7% | +19.2% / 61.1% | +10.9% / 58.6% | +2.3% / 54.1% | 0 | 剔除（WFO 大幅退化） |
| `L2_partial8_BE_TP25` | +45.0% / 71.5% | +15.8% / 64.5% | +22.4% / 68.4% | +20.4% / 68.0% | 0 | 剔除 |

### 4. 三周期统一组合配比对比（10bp 双倍滑点）
| 组合 | FULL 539d | 2Y 485d | 正收益月 |
|---|---|---|---|
| Base 40/30/30 | +95.8% · DD 18.3% · Sh 1.67 | +69.8% · DD 18.6% · Sh 1.48 | 21/27 (2Y 20/25) |
| **Base 30/35/35** | **+96.5% · DD 17.7% · Sh 1.71** | +69.4% · DD 18.1% · Sh 1.51 | 21/27 (2Y 20/25) |
| **DDThrottle 30/35/35** | +84.6% · **DD 14.7% · Sh 1.83** | +63.0% · **DD 13.3% · Sh 1.61** | 20/27 (2Y 18/25) |

## 三、全链路落地清单
- 核心引擎：[lib/unified-strategy-engine.js](file:///e:/aicodes/ai-stock-assistant/lib/unified-strategy-engine.js)
- 按日期自动收藏：[lib/daily-push-favorites.js](file:///e:/aicodes/ai-stock-assistant/lib/daily-push-favorites.js)（命名规范 `MMDD-短线` / `MMDD-中线` / `MMDD-长线`，严格幂等、不修改历史收藏）
- 09:00 微信推送：[lib/serverchan-max.js](file:///e:/aicodes/ai-stock-assistant/lib/serverchan-max.js) + [scripts/daily-morning-push.cjs](file:///e:/aicodes/ai-stock-assistant/scripts/daily-morning-push.cjs)（支持 `--skip-favorites`、`--no-push`、`--dry-run`）
- 桌面端集成：[main.js](file:///e:/aicodes/ai-stock-assistant/main.js)、[renderer.js](file:///e:/aicodes/ai-stock-assistant/renderer.js)、[styles.css](file:///e:/aicodes/ai-stock-assistant/styles.css)（推荐卡片统一共振徽章 + 个股详情六引擎投票矩阵与统一交易计划条）
