# T+1 新增选股信号复核

结论：不晋级。holdSpring 滚动两年多 9 笔，净增成交利润 670.63 元，去掉最好一笔后 -1174.87 元，双倍滑点为 -1338.62 元。滚动窗口收益最好的一组仍低于 50%。三条基准 stats 与 short-20261228T065616.903810Z 完全一致。近两年反复用于研发，不是盲测。

## 复现

- scripts/short_frontier.py --signal-entry；结果 cache/dip-studies/short-20261228T070247.220420Z。对该目录分别运行 scripts/audit_resting_fills.py <目录> washHold 和 washFixed。
- 只在原候选空缺时补选，不改原退出。Stage 测阶段资金与回落，Spring 测下破三日低点后回收，Leader 测强行业相对强势回调。均为日线策略；分钟核验单独统计。
- hold 对 washHold，fixed 对 washFixed。每窗口 passesWindow 要求胜率≥70%、累计净收益≥50%、胜率/买入日/成交数不降、回撤不扩大、新增已结算交易剔除最大一笔仍盈利。按报告精度筛查。少于两笔不可通过。删除利润是归因压力测试，不是重新分配仓位重跑。
- all 全历史至 2026-12-25，test 从 2025 年初，trailing 滚动两年，stress 双倍滑点。原 failed 字段针对 shallow，与上述新门槛分开。

策略|窗口|净收益%|胜率%|买入日/笔|回撤%|单笔均值%|较早段收益%|原 failed
---|---|---|---|---|---|---|---|---
shallow|all|51.329|71.515|198/330|-15.324|0.7349|34.27|-
washHold|all|76.987|73.684|226/361|-15.088|0.8935|40.269|-
washFixed|all|76.382|73.481|227/362|-15.089|0.8846|39.982|-
holdStage|all|74.851|73.425|230/365|-15.077|0.8661|40.436|-
fixedStage|all|73.59|73.046|236/371|-15.101|0.8415|39.281|-
holdSpring|all|77.301|72.995|239/374|-15.102|0.8667|39.099|-
fixedSpring|all|74.831|71.688|250/385|-15.106|0.8175|37.938|-
holdLeader|all|75.796|73.352|229/364|-15.072|0.8697|39.951|-
fixedLeader|all|76.474|73.656|237/372|-14.451|0.8628|41.211|-
shallow|stress|41.438|71.141|186/298|-16.512|0.6856|24.494|-
washHold|stress|57.754|73.668|204/319|-14.51|0.8069|29.332|-
washFixed|stress|59.183|73.832|206/321|-14.518|0.8161|29.256|-
holdStage|stress|55.809|73.375|208/323|-14.479|0.7758|29.395|-
fixedStage|stress|57.091|73.333|215/330|-14.443|0.7668|28.878|-
holdSpring|stress|56.263|73.171|213/328|-14.174|0.7591|28.745|-
fixedSpring|stress|55.722|71.848|226/341|-14.99|0.729|27.976|-
holdLeader|stress|56.918|73.52|206/321|-14.454|0.7922|29.527|-
fixedLeader|stress|57.98|73.62|211/326|-13.926|0.7924|29.521|-
shallow|test|22.792|79.688|34/64|-4.198|1.7708|6.719|-
washHold|test|39.953|82.558|54/86|-2.157|2.0159|8.52|netPct
washFixed|test|39.6|81.609|55/87|-2.163|1.9737|8.395|netPct
holdStage|test|38.302|80.899|57/89|-2.253|1.8713|8.52|netPct
fixedStage|test|38.227|80.435|60/92|-2.429|1.8088|8.395|netPct
holdSpring|test|40.806|80.0|63/95|-2.143|1.8663|8.172|netPct
fixedSpring|test|38.527|77.0|68/100|-2.744|1.6868|7.36|winPct,netPct
holdLeader|test|39.13|81.609|55/87|-2.171|1.9495|8.52|netPct
fixedLeader|test|38.717|80.899|57/89|-2.178|1.8857|8.395|netPct
shallow|teststress|22.909|77.966|32/59|-4.059|1.9045|6.595|-
washHold|teststress|39.187|82.278|50/79|-2.346|2.1179|8.223|netPct
washFixed|teststress|40.114|81.481|52/81|-2.329|2.1173|8.085|netPct
holdStage|teststress|37.468|80.488|53/82|-2.352|1.9535|8.223|netPct
fixedStage|teststress|38.712|80.233|57/86|-2.5|1.9267|8.085|netPct
holdSpring|teststress|39.575|79.545|59/88|-2.339|1.9354|7.743|netPct
fixedSpring|teststress|38.768|75.789|66/95|-2.353|1.75|6.918|winPct,netPct
holdLeader|teststress|38.277|81.25|51/80|-2.383|2.0431|8.223|netPct
fixedLeader|teststress|39.245|80.723|54/83|-2.345|2.0171|8.085|netPct
shallow|trailing|23.485|80.0|35/65|-4.184|1.7719|7.11|-
washHold|trailing|40.432|82.759|55/87|-2.149|2.0139|8.911|netPct
washFixed|trailing|40.034|81.818|56/88|-2.155|1.9722|8.786|netPct
holdStage|trailing|38.752|81.111|58/90|-2.246|1.8709|8.911|netPct
fixedStage|trailing|38.508|80.645|61/93|-2.424|1.8091|8.786|netPct
holdSpring|trailing|41.701|80.208|64/96|-2.263|1.8659|8.542|netPct
fixedSpring|trailing|39.125|77.228|69/101|-2.735|1.6883|7.73|winPct,netPct
holdLeader|trailing|39.484|81.818|56/88|-2.165|1.9482|8.911|netPct
fixedLeader|trailing|39.083|81.111|58/90|-2.172|1.8852|8.786|netPct
shallow|trailingstress|23.177|78.333|33/60|-4.05|1.8999|6.896|-
washHold|trailingstress|39.449|82.5|51/80|-2.341|2.1118|8.524|netPct
washFixed|trailingstress|40.505|81.707|53/82|-2.343|2.1114|8.387|netPct
holdStage|trailingstress|37.769|80.723|54/83|-2.346|1.9497|8.524|netPct
fixedStage|trailingstress|39.032|80.46|58/87|-2.494|1.9233|8.387|netPct
holdSpring|trailingstress|39.912|79.775|60/89|-2.333|1.932|8.045|netPct
fixedSpring|trailingstress|39.078|76.042|67/96|-2.347|1.7488|7.267|winPct,netPct
holdLeader|trailingstress|38.588|81.481|52/81|-2.357|2.038|8.524|netPct
fixedLeader|trailingstress|39.546|80.952|55/84|-2.34|2.0125|8.387|netPct

## 新增交易与账户变化（元）

窗口|策略|新增笔数|新增净利|去最佳新增净利|去最佳账户差额|账户差额正年|负年|末年前差额
---|---|---|---|---|---|---|---|---
all|holdStage|4|-2191.19|-2377.15|-2321.76|3|1|166.43
all|holdSpring|13|177.13|-2195.66|-2058.29|3|4|-1170.1
all|holdLeader|3|-1645|-1873.13|-1418.75|3|3|-320.15
stress|holdStage|4|-1926.55|-2089.69|-2108.23|2|2|62.57
stress|holdSpring|9|-2143.36|-2348.14|-1695.74|3|4|-586.67
stress|holdLeader|2|-834.96|-1029.88|-1030.57|3|2|194.22
test|holdStage|3|-1651.4|-1837.36|-1837.36|0|1|0
test|holdSpring|9|670.63|-1174.87|-992.63|1|1|-348.12
test|holdLeader|1|-860.72|NA|NA|0|1|0
teststress|holdStage|3|-1719.7|-1882.84|-1882.84|0|1|0
teststress|holdSpring|9|484.62|-1338.62|-1435.43|1|1|-479.25
teststress|holdLeader|1|-882.75|NA|NA|0|1|0
trailing|holdStage|3|-1651.4|-1837.36|-1865.94|0|1|0
trailing|holdSpring|9|670.63|-1174.87|-576.3|1|1|-369.41
trailing|holdLeader|1|-860.72|NA|NA|0|1|0
trailingstress|holdStage|3|-1719.7|-1882.84|-1842.9|0|1|0
trailingstress|holdSpring|9|484.62|-1338.62|-1360.01|1|1|-479.25
trailingstress|holdLeader|1|-882.75|NA|NA|0|1|0
all|fixedStage|9|-2781.27|-3195.71|-3207.06|2|4|-702.54
all|fixedSpring|23|-1815.53|-4012.18|-3747.84|4|4|-2045.75
all|fixedLeader|10|127.37|-926.95|-962.72|4|3|1227.83
stress|fixedStage|9|-2544.44|-2933.31|-2481|3|3|-380.42
stress|fixedSpring|20|-3389.23|-5530.42|-5601.45|2|6|-1281.36
stress|fixedLeader|5|-912.16|-1893.17|-2183.41|3|3|262.05
test|fixedStage|5|-1372.8|-1685.4|-1685.4|0|1|0
test|fixedSpring|13|-897.71|-2533.15|-2708.77|0|2|-1035.28
test|fixedLeader|2|-920.22|-1088.78|-1051.56|0|1|0
teststress|fixedStage|5|-1473.24|-1762.34|-1691.06|0|1|0
teststress|fixedSpring|14|-1346.49|-2959.67|-2959.17|0|2|-1167.85
teststress|fixedLeader|2|-870.22|-1018.24|-1017.74|0|1|0
trailing|fixedStage|5|-1503.05|-1815.65|-1838.55|0|1|0
trailing|fixedSpring|13|-897.71|-2533.15|-2544.3|1|1|-1056.57
trailing|fixedLeader|2|-908.99|-1088.78|-1130.99|0|1|0
trailingstress|fixedStage|5|-1473.24|-1762.34|-1762.34|0|1|0
trailingstress|fixedSpring|14|-1346.49|-2959.67|-3040.5|0|2|-1120.24
trailingstress|fixedLeader|2|-870.22|-1018.24|-1106.74|0|1|0

## 公开数据核验

[分钟数据](https://huggingface.co/datasets/dwjoeikr/cn-ashare-1min/tree/872912736ee7ff2925d3cb4dc382838877505d9f/data/1m/recent) 下 SH、SZ 的 202611.parquet 分别保存到 cache/overnight-history/2026-11-05/{SH,SZ}-202611.parquet。运行 scripts/verify-minute-parquet.py 2026-11-05，再运行 node scripts/audit-event-history.js 2026-11-05。只做事后诊断。

29 个标的中 600487 差 4 股排除，28 个与日线 OHLC 和股数一致，41 个分钟成交额缺失，缺额后累计额留空。与本地真实分钟资金匹配 6720 点。5684 个重叠窗口依次筛为上涨 2534、资金 414、回踩 34、缩量 25、收复 3、二次量比达标 0。公告交叉匹配 6 只。无可验证成交，不用日线估算分钟资金。

node scripts/verify-notice-times.js 2026-11-02 2026-11-03 新增 28 条巨潮记录，10 条非零点；累计 175 条中 45 条有具体公告时间。存储时间不代替首次发布；仍不能证明跨平台最早可见时间。

下一轮先补独立日期，比较收复后量比不足与过热样本的次日缺口，保留所有失败日；本轮不按单日结果放松量比。
