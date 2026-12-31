# T+1 行业扩散与二次承接复核

结论：不晋级。固定 holdCarryFlow 原挂单、仓位及退出，空缺时再选股；Wide 为同轮独立对照。历史截至 2026-12-29，trailing 为反复开发过的近两年，非盲测。2015 起的账户不代表每年都有行业、公告与分钟数据。只用已有数据，日频结果不代表分钟策略。

## 信号

同行限定前两日行业一致且两天均有真实个股净额，剔除自身后至少五只，过半净流入且合计为正。Turn 为前日满足、大前一交易日不满足，Stay 为连续满足；Retest 要求前日回踩后收复日均价、当日低点抬高且相对量能进一步收缩。三者共同要求前日行业和个股净流入、信号日板块上涨占优、个股盘中下探前收后收阳、收于日均价之上，按收盘区间位置排序。次日挂单。Retest 为日线代理实验，不证明分钟承接。

## 新增成交归因

对照 holdCarryFlow，按代码、信号日、买入日匹配已平仓交易，剔除每组最大盈利单后看新增净额（元），不把原交易仓位变化算入。后三列为近两年普通滑点新增交易的平均净收益贡献（百分点）。

组别|全期新增笔数|全期去最佳|全期双滑点去最佳|买入日|隔夜|次日剩余
---|---:|---:|---:|---:|---:|---:
Turn|23|-9475.51|-5210.39|-0.895|-0.179|0.007
Stay|11|-7965.03|-5259.56|-0.446|-0.427|-0.195
Retest|12|-4994.00|-4070.13|-0.283|-0.236|0.151

普通滑点全期三组均只有一个新增盈利年份。压力账户独立运行，成交不同。Wide 两种全期各新增一笔，去最佳无剩余。下一步应先验证触价后价格持续站稳且净额不回落，再考虑挂单；不能靠扩大候选或改变退出填补买入日亏损。

## 前向证据

12 月 30 日冻结池 348 只全部采到，至北京时间 09:45:22 共 3685 个去重股票分钟量价点。修正批量接收后，历史分钟仅作为当前形态上下文，不补发早先信号；分批订单不能用刚随成交分钟到达的前一分钟证据。可评估由 3 增至 107 只，2 个形态均不含公告，均在触及前收下方 1% 之前，不能当成触价后承接。603011 确认时 19.64，09:43 跌至 19.26，净额仍高于确认时却已失守均价；003006 未出现双滑点穿价。无实际成交证明，不计入历史收益。

补查 2024-12-01 至 12-23 巨潮公告 83 条，11 条有非零点时间，不等于首次公开时间。未用入库时间或推算资金补历史缺口。

## 六窗口

策略|窗口|累计净收益%|胜率%|有效买入日|笔数|最大回撤%
---|---|---:|---:|---:|---:|---:
holdCarryFlow|all|78.781|73.656|237|372|-14.315
holdCarryFlow|stress|58.866|73.394|212|327|-13.823
holdCarryFlow|test|41.093|82.418|59|91|-2.139
holdCarryFlow|teststress|39.976|82.143|55|84|-2.332
holdCarryFlow|trailing|41.83|82.609|60|92|-2.317
holdCarryFlow|trailingstress|40.366|82.353|56|85|-2.326
holdResistWide|all|79.034|73.727|238|373|-14.315
holdResistWide|stress|59.057|73.476|213|328|-13.823
holdResistWide|test|41.738|82.609|60|92|-2.262
holdResistWide|teststress|40.112|82.353|56|85|-2.329
holdResistWide|trailing|42.022|82.796|61|93|-2.314
holdResistWide|trailingstress|40.553|82.558|57|86|-2.342
holdSpreadTurn|all|63.604|71.279|248|383|-16.303
holdSpreadTurn|stress|51.329|71.856|219|334|-15.999
holdSpreadTurn|test|36.308|76.364|78|110|-2.313
holdSpreadTurn|teststress|33.274|74|71|100|-2.879
holdSpreadTurn|trailing|36.646|76.577|79|111|-2.306
holdSpreadTurn|trailingstress|33.588|74.257|72|101|-2.871
holdSpreadStay|all|64.73|72.207|233|367|-17.425
holdSpreadStay|stress|47.999|71.924|204|317|-17.627
holdSpreadStay|test|37.252|76.991|81|113|-2.341
holdSpreadStay|teststress|35.384|75.472|77|106|-2.421
holdSpreadStay|trailing|35.847|76.522|83|115|-2.736
holdSpreadStay|trailingstress|32.886|75|79|108|-2.489
holdSpreadRetest|all|68.106|72.432|235|370|-16.922
holdSpreadRetest|stress|54.18|72.072|218|333|-16.066
holdSpreadRetest|test|39.353|79.439|75|107|-2.18
holdSpreadRetest|teststress|36.965|76.768|70|99|-2.418
holdSpreadRetest|trailing|39.732|79.63|76|108|-2.173
holdSpreadRetest|trailingstress|37.225|77|71|100|-2.413

## 复核

- python scripts/short_frontier.py --diffusion
- python scripts/audit_resting_fills.py cache/dip-studies/short-20261230T014042.593537Z holdCarryFlow（亦已复核 holdQueue、holdResistWide）
- node scripts/collect-resonance.js 2026-12-29 --sample --all（当日盘中，仅已冻结池）；node scripts/audit-touch.js 2026-12-30 --frozen；用 --follow 替换 --all 再采信号。原始记录在 cache/overnight-history/2026-12-30/resonance/forward。
- node scripts/index-overnight-notices.js 2024-12-01 2024-12-23；node scripts/verify-notice-times.js 2024-12-01 2024-12-23
