# V5 推文研究启发、量化回测与推送界面/定时同步报告（2026-12-31）

> 回测时序修复后，本文旧数值不再作为发布验收依据。详见 [修复与重跑记录](2026-12-31-timing-and-favorites-audit.md)。

## 1. 参考推文核心启发（《盘中补发｜A股每日三只 2026-12-31》）
提取并拆解其研究范式中的 4 个可检验维度：
1. **定价充分度**（相对同行超额涨幅，区分未充分反映/部分反映/涨幅偏高）
2. **抛压判定**（“无明显抛压”——近 5 日上影线及放量冲高回落）
3. **市场分歧感知**（指数回升但多数个股承压的分歧日降档）
4. **结构化表达与风控透明**（今日速览、催化分类标签、失效底线、实际推送时间）

---

## 2. 全市场零未来函数 WFO 回测（5,079 股，Stop-First `Amb=0`，脚本 [backtest-v5-refinement-wfo.cjs](file:///e:/aicodes/ai-stock-assistant/scripts/backtest-v5-refinement-wfo.cjs)）

### 2.1 Stage 1 截面 Rank IC / ICIR
| 因子 | 5d IC (IR) | 15d IC (IR) | 60d IC (IR) |
| :--- | :---: | :---: | :---: |
| `peerExcess5`（相对同行 5 日超额） | -3.13% (-0.31) | -3.76% (-0.44) | -3.34% (-0.47) |
| `peerExcess20`（相对同行 20 日超额） | -4.53% (-0.41) | -5.23% (-0.52) | **-6.01% (-0.76)** |
| `upperShadow5`（近 5 日上影抛压） | -5.16% (-0.28) | -7.03% (-0.39) | **-9.06% (-0.60)** |
| `sellPressure5`（量加权上影抛压） | -1.29% (-0.13) | -1.41% (-0.16) | -0.68% (-0.10) |

### 2.2 Stage 3 统一三周期组合（`30% 短 / 35% 中 / 35% 长`）全历史与滚动样本外突破

| 组合 | FULL10 (540d) | 2Y10 (486d) | **2Y20 (双倍滑点)** | **WFO10 (滚动OOS)** | **WFO20 (滚动OOS 2x滑点)** |
| :--- | :--- | :--- | :--- | :--- | :--- |
| 旧实盘 `LiveCur` | +66.8% / DD18.5% / Sh1.51 | +44.6% / DD17.9% / Sh1.24 | +33.6% / DD21.1% / Sh0.98 | +31.6% / DD19.3% / Sh1.14 | +22.2% / DD20.7% / Sh0.86 |
| `NewAlpha_RAW + DDOnly`（单股） | +89.5% / DD12.9% / Sh1.82 | **+77.0%** / DD13.7% / Sh1.77 | +58.9% / DD15.2% / Sh1.50 | +47.8% / DD12.8% / Sh1.59 | +44.5% / DD12.4% / Sh1.51 |
| `NewAlpha_RAW + DD + Div` | +87.9% / DD12.3% / Sh1.81 | +76.6% / DD13.2% / Sh1.79 | +57.1% / DD14.3% / Sh1.49 | +46.6% / DD13.5% / Sh1.63 | +44.9% / DD12.8% / Sh1.54 |
| `NewAlpha_ZvolCV`（无降档） | **+109.1%** / DD18.5% / Sh1.75 | +78.9% / DD18.9% / Sh1.55 | +64.5% / DD20.5% / Sh1.33 | **+61.3%** / DD18.4% / Sh1.54 | +50.4% / DD18.6% / Sh1.32 |
| **`NewAlpha_ZvolCV + DDOnly`** | **+94.9%** / **DD13.1%** / **Sh1.86** | +74.3% / **DD13.7%** / **Sh1.70** | **+65.7%** / **DD15.8%** / **Sh1.58** | **+56.9%** / **DD13.2%** / **Sh1.78** | **+50.3%** / **DD14.4%** / **Sh1.61** |

> **里程碑**：**`NewAlpha_ZvolCV + DDOnly` 在全部 5 个口径下全面突破（`2Y10 +74.3%`、`2Y20 +65.7%`、`WFO10 +56.9%`、`WFO20 +50.3%`）**，最大回撤仅 **`13.1% ~ 15.8%`**，夏普达 **`1.58 ~ 1.86`**，剔除最好 2 个交易日后 `2Y20` 仍有 **`+54.8%`**、`WFO20` **`+42.1%`**，剔除最大盈利 1 笔后全部大幅盈利（`¥150,105 ~ ¥302,665`）。

---

## 3. 采纳与淘汰清单
- **已采纳（生产量化 + V5 诊断）**：
  1. [daily-morning-push.cjs](file:///e:/aicodes/ai-stock-assistant/scripts/daily-morning-push.cjs)：全市场日批中线排名启用 **`Z_volCV20` 横截面标准化**（单股模式保留无截面 `RAW_volCV20`）；推送正文动态读取 `config.scheduleTime`。
  2. [multi-horizon-alpha.js](file:///e:/aicodes/ai-stock-assistant/lib/multi-horizon-alpha.js)：新增零未来函数 `computeUpperShadowInfo`（`无明显抛压` / `温和换手` / `上影抛压偏重`），仅作事实诊断标签，不扭曲打分。
  3. [morning-context.js](file:///e:/aicodes/ai-stock-assistant/lib/morning-context.js)：新增 **定价充分度**（`相对同行 ±X.XX% · 涨幅偏高/部分反映/未充分反映`）与 **催化分类标签**（`订单/中标`、`研发获批`、`授权许可`、`增持/回购`、`业绩预增`、`负面风险`）。
  4. [serverchan-max.js](file:///e:/aicodes/ai-stock-assistant/lib/serverchan-max.js)：推送排版升级 V5 结构（顶部 **今日速览**、实际推送时间 `scheduleTime`、每只标的附带抛压标签）。
- **明确未采纳（打分层面证伪）**：`peerExcess5` 惩罚、`peerExcess20` 15% 硬上限、`upperShadow5` 惩罚（短线 `WFO20` 由 `24.9% → 4.2%`）、`sellPressure5` 惩罚、`divThrottle(0.6x)`。

---

## 4. 推送时间 `09:12` 不同步根因与界面美化修复
- **根因**：Windows 系统定时任务 `\StockAssistant-DailyMorningPush` 已改为 `09:12`，但 `data/push-config.json` 仍保存 `09:00`，且 `get-push-config` 未反向读取系统定时任务状态。
- **修复**：
  - [main.js](file:///e:/aicodes/ai-stock-assistant/main.js)：新增 `readWindowsPushTaskState()` 实现 **双向同步**（打开弹窗自动校验并同步系统任务时间；保存配置同步更新触发器与启停状态）。
  - [index.html](file:///e:/aicodes/ai-stock-assistant/index.html) / [renderer.js](file:///e:/aicodes/ai-stock-assistant/renderer.js) / [styles.css](file:///e:/aicodes/ai-stock-assistant/styles.css)：推送配置弹窗扩宽至 `740px`，顶栏改为宽敞 **2×2 网格**（彻底消除右侧截断），顶部新增实时 **定时任务同步状态条**，并美化 SendKey 卡片与推送正文阅读器排版。
  - 已将本地 `data/push-config.json` 同步为 **`09:12`**。
