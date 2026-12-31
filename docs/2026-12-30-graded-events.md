# 盘前证据与延迟承接：T+1 复核

未通过。仅更新研究观察和回放，正式排序不变。历史账户截至 2026-12-29，近两年为反复看过的对照，不是盲测。全期从 2015 年起，不代表公告和分钟资金从该年起齐备。

## 盘前与入场

- 政策、报价、预算只算行业线索，回购和增持计划不等于执行。以可用的前五份完整冻结档案按同股公告 ID 或行业标题去重，无法识别所有改写转载。政策标题需明确行业才映射代表股；不把截图股票硬编码进池。
- 仅新的首次回购实施、无风险冲突、前日成交额至少 3 亿、个股和行业同向流入，剔除自身后至少 5 个有效同行且过半净流入、合计正，才跟踪承接。盘前冻结缺页、缺时间不放行。
- 触及前收下方 1% 后 5 至 15 分钟缩量、资金回流、放量收复均价。此后至少两分钟净额继续上升，未跌破均价和支撑，超过五分钟、跨午休或临近收盘失效。按接收时间选当日首个确认，后续穿价和成交量另验，未成交不换股。确认记录不代表真实下单。
- 第 1/3/5 个交易日按事件前收至跟踪日收盘观察，与上证指数同区间比较。不是成交收益，不计成本、不作复权；指数或旧记录前收缺失不补零。

## 两轮实验

1. python scripts/short_frontier.py --settled，目录 cache/dip-studies/short-20261230T015102.768654Z。在 Wide 无候选时，加入前期行业资金扩散、回踩后隔日低点抬高且缩量企稳的股票；Flow 另要求前一日个股净流入为正且增强。资金最晚用信号日前一日，次日挂单。与 Carry 比全期新增 23/5 笔，去最大盈利后 -11812.44/-6834.44 元；双滑点 12/3 笔，去最佳 -8420.70/-4857.00 元。两组全期新增盈利年度都是零。
2. python scripts/short_frontier.py --graded，目录 cache/dip-studies/short-20261230T015543.833992Z。holdGraded、wideGraded 分别与 Carry、Wide 六窗口逐项相等，新增事件单为零，不能归功于事件策略。Wide 相对 Carry 全期及全期双滑点各多一单，剔除后无剩余样本。

策略|窗口|累计净收益%|胜率%|买入日|笔数|最大回撤%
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
holdSettled|all|68.34|71.501|258|393|-15.764
holdSettled|stress|51.481|71.515|215|330|-16.175
holdSettled|test|36.004|75.926|76|108|-2.205
holdSettled|teststress|33.559|74.51|73|102|-2.736
holdSettled|trailing|36.468|76.147|77|109|-2.198
holdSettled|trailingstress|33.877|74.757|74|103|-2.714
holdSettledFlow|all|65.301|72.376|228|362|-17.794
holdSettledFlow|stress|48.409|72.063|202|315|-17.931
holdSettledFlow|test|38.526|79|68|100|-2.181
holdSettledFlow|teststress|37.008|77.66|65|94|-2.404
holdSettledFlow|trailing|38.86|79.208|69|101|-2.175
holdSettledFlow|trailingstress|37.624|77.895|66|95|-2.396

## 证据与缺口

- node scripts/audit-overnight.js 2026-12-30 --graded。12 月 29 日完整冻结 25 只，首次实施 4 只；30 日盘中 31 只，首次实施 9 只。均无合格订单。30 日不进入收益。
- 12 月 30 日再次用 collect-resonance.js 2026-12-29 --sample --all 采集 348 只，累计 7894 个股票分钟量价点。09:55:15 复核 129 只有形态窗口，3 只出现形态，冻结事件交集为零。单日实采不是跨年回放。
- index-overnight-notices.js 和 verify-notice-times.js 补查 2024-11-01 至 2024-11-30，175 条匹配，21 条有非零点时间，未证实最早公开。audit_peer_minutes.py 检查 29 个交易日与代码组合，仅 1 个匹配档案且分钟不完整，均未按真实分钟成交认定。
- python scripts/audit_resting_fills.py <目录> holdCarryFlow，另以 holdResistWide 对照。原始账户和差异文件位于上述本地缓存；锁定脚本摘要见各目录 lock.json。
