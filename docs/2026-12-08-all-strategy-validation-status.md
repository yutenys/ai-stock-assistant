# 全策略验证状态

状态：未完成。测试通过不代表收益通过；未修改正式策略权限。

## 本轮执行

- npm test：整体失败；线上“低价高估值弱反弹股票不会进入大盘推荐”180秒超时。
- 该项独立复跑通过，约57秒。原因尚未证实，不能仅凭重跑判定不存在性能故障。
- 排除 smoke.test.js 后所有 *.test.js / *.test.cjs：342/342通过，包括新增主升龙测试。
- 2026-06-01 至 2026-12-07 冻结审计：Node约4GB堆内存耗尽，无最终 evidence.json。
- 2026-12-01 至 2026-12-07 审计：长时间无最终输出，主动终止该审计进程。未计为通过。
- 部分冻结文件位于 cache/full-strategy-validation；不是完成的审计产物。

## 按周期盘点

| 周期 | 注册路径 | 收益验收状态 |
|---|---|---|
| 短线 | trend-breakout / rebound / sector-rotation | 半年发布账本审计未完成 |
| 波段 | consolidation-breakout / first-pullback | 需按原始持有周期与冻结计划单列回放，未完成 |
| 中长线 | growth-quality | 需时点可知财务、长期成熟持有窗口；未完成 |
| 波段研究 | high-tight-flag-shadow | 影子证据与正式推荐隔离，未通过收益验收 |
| 龙头研究 | leader-reversal-shadow / position-guarded-shadow / first-negative-reversal-shadow / first-catchup-shadow / second-catchup-shadow / leader-catchup-combination-shadow | 需要逐路径历史事件证据；未完成 |
| 占位路径 | node-switch-shadow / ice-recovery-shadow / weak-strong-relay-shadow | 当前代码固定 unknown，未实现独立识别 |
| 其他独立模块 | 短线修复、60分钟结构、题材首板、题材状态、R1影子规则、C2/C+/C-lite | 有模块测试，不能据此声称历史收益已验证 |

## 必须补齐

1. 审计分段并控制内存；跨段保持信号去重与持仓连续，不能直接相加分段收益。
2. 依策略ID、版本、周期统计发布数、触发数、可成交数、未知数、成熟收益及延迟退出。
3. 波段与长期不能沿用次日卖出规则；财报须使用当时已公布值，不能把最新质量分倒灌。
4. 将当前收藏、原始发布账本、研究策略分开统计，保留幸存者偏差说明。
5. 全测试复跑与UI测试完成后再发布“全量通过”结论。
