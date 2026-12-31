# holdQueue 延迟承接实验

截止 2026-12-28，历史开发对照，非盲测。未晋级。按相同交易日、账户费用、普通与双倍滑点回放。以下每日触价仅是模拟，不能替代真实分钟成交。

## 复现与结论

1. scripts/short_frontier.py --delayed → cache/dip-studies/short-20261229T020939.753825Z。收盘冻结资金同向、行业扩散及缩量候选，下一交易日复权低点回踩至少 3%，收盘高于当日均价、收盘位置至少 60%、缩量且再次要求滞后一期资金同向。再下一日折价挂单。四组变化（事件、等待、等待调价、等待结合事件）与 holdQueue 六窗账户统计完全相同，无新增成交。
2. scripts/short_frontier.py --reclaimed → cache/dip-studies/short-20261229T021348.392218Z。保留初次资金共振，不重复要求第二天资金仍同向；回踩至少 1%，保留缩量、收盘位置及均价确认。再下一日开盘高于挂价才参与，holdRest 折价 1%，holdRestDeep 折价 1.5%。本轮同时调整回踩和资金条件，不能将变化归因于单一因素。原队列不变。holdRestBoth 叠加事件，与 holdRest 一致。
3. 各目录用 scripts/audit_resting_fills.py <目录> holdQueue 和 washHold 复核。每窗净收益至少 50% 且不低于对照、胜率至少 70% 且不降、买入日及笔数不降、回撤不扩大、去最佳新增后仍为正且新增至少两个入场年盈利。去最佳为归因，不是账户重新分配。
4. 滚动两年 holdRest 相对 holdQueue 仅增加 002270（2026-04-20，+1.589%）、000155（2026-09-11，-0.538%）。后者买入日 -1.038、隔夜 -0.759、次日剩余 +1.258 个百分点。两笔均无当时的分钟资金文件。相对 washHold 去最佳为正不能代替相对 holdQueue 验收。不得因代码或日期删除亏损。

## 日线账户

all 2015 起；test 2025 起；trailing 滚动两年；stress 双倍滑点。

窗口|策略|累计净收益%|胜率%|买入日|成交|最大回撤%
---|---|---|---|---|---|---
all|washHold|76.936|73.481|227|362|-15.088
all|holdQueue|77.183|73.626|229|364|-15.088
all|holdRest|78.407|73.514|235|370|-14.277
all|holdRestDeep|76.882|73.297|232|367|-15.046
stress|washHold|57.672|73.438|205|320|-14.51
stress|holdQueue|57.777|73.52|206|321|-14.51
stress|holdRest|58.506|73.231|210|325|-13.862
stress|holdRestDeep|57.602|73.148|209|324|-14.228
test|washHold|39.953|82.558|54|86|-2.157
test|holdQueue|40.248|82.955|56|88|-2.152
test|holdRest|40.468|82.222|58|90|-2.148
test|holdRestDeep|40.24|82.022|57|89|-2.152
teststress|washHold|39.187|82.278|50|79|-2.346
teststress|holdQueue|39.359|82.716|52|81|-2.343
teststress|holdRest|39.5|81.928|54|83|-2.34
teststress|holdRestDeep|39.329|81.707|53|82|-2.344
trailing|washHold|40.432|82.759|55|87|-2.149
trailing|holdQueue|40.639|83.146|57|89|-2.146
trailing|holdRest|40.894|82.418|59|91|-2.141
trailing|holdRestDeep|40.631|82.222|58|90|-2.146
trailingstress|washHold|39.449|82.5|51|80|-2.341
trailingstress|holdQueue|39.621|82.927|53|82|-2.338
trailingstress|holdRest|39.822|82.143|55|84|-2.334
trailingstress|holdRestDeep|39.591|81.928|54|83|-2.339

## 增量归因（元）

基准|窗口|策略|新增|移除|新增净利|去最佳|账户差额去最佳|正年数|通过
---|---|---|---|---|---|---|---|---|---
holdQueue|all|holdRest|6|0|970.51|-256.19|-2.13|3|False
holdQueue|all|holdRestDeep|3|0|-560.67|-764.44|-504.92|0|False
holdQueue|stress|holdRest|4|0|492.71|-705.79|-469.44|2|False
holdQueue|stress|holdRestDeep|3|0|-635.66|-813.34|-352.23|0|False
holdQueue|test|holdRest|2|0|219.45|-127.76|-127.76|1|False
holdQueue|test|holdRestDeep|1|0|-7.73|NA|NA|0|False
holdQueue|teststress|holdRest|2|0|181.19|-143.81|-183.75|1|False
holdQueue|teststress|holdRestDeep|1|0|-29.78|NA|NA|0|False
holdQueue|trailing|holdRest|2|0|219.45|-127.76|-92.77|1|False
holdQueue|trailing|holdRestDeep|1|0|-7.73|NA|NA|0|False
holdQueue|trailingstress|holdRest|2|0|181.19|-143.81|-123.42|1|False
holdQueue|trailingstress|holdRestDeep|1|0|-29.78|NA|NA|0|False
washHold|all|holdRest|9|1|1412.26|185.57|244.49|3|True
washHold|all|holdRestDeep|6|1|-118.91|-322.68|-258.3|2|False
washHold|stress|holdRest|5|0|596.9|-601.6|-365.25|2|False
washHold|stress|holdRestDeep|4|0|-531.47|-709.15|-248.04|1|False
washHold|test|holdRest|5|1|582.59|235.38|167.15|2|False
washHold|test|holdRestDeep|4|1|355.41|205.04|136.81|2|False
washHold|teststress|holdRest|5|1|480.5|155.5|-12.09|2|False
washHold|teststress|holdRestDeep|4|1|269.53|139.78|12.13|2|False
washHold|trailing|holdRest|5|1|582.59|235.38|114.25|2|False
washHold|trailing|holdRestDeep|4|1|355.41|205.04|48.93|2|False
washHold|trailingstress|holdRest|5|1|480.5|155.5|48.24|2|False
washHold|trailingstress|holdRestDeep|4|1|269.53|139.78|12.13|2|False

## 事件与分钟

研究路径确认需要隔夜公告或有来源的政策线索、行业个股资金共振、完整终版、缩量回踩及 1.5 至 4 倍放量。新增两根已结束分钟均有成交、价格位于各自累计均价至其上 5% 内且末分钟净流入进一步增加。命中后仍需后续独立成交证据。2910 个交易日内合格盘前终版为零，事件独立收益未知。历史形态不能补写成实时订单。

11 月 21 个交易日 632 个候选，614 个通过分钟价格及股数核对，15 个股数或标记异常，3 个序列异常。29 个有资金，仅 6 个既有 240 点匹配又有公告时间匹配。累计 668 条巨潮记录有 144 条具体非零点时间，不等同全网首发。11-05、12-28、12-29 分别有 6720、7680、1360 个配对点；12-28 的 600022 于 14:41 符合旧形态，未通过持续承接。12-29 为盘中快照，未纳入历史收益。后续先补交叉证据，避免按两个新增样本优化参数。
