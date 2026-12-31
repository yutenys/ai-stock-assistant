# 2026-12-28 回踩挂单分散与利润集中度

## 决策

不替换正式推荐。6 组新增方案均未达到 50% 目标，新增利润仍集中。原 shallow、gapRepair、washHold、washFixed 六窗口的全部 stats 与前轮一致。日线回测截至 12 月 25 日；12 月 28 日的观察独立于回测。近两年为重复研究的历史样本，不是盲测。

仅调整 edgeWash 增量路径，保持 edgeHold 退出和原有优先订单。spreadFlow 用前日个股净流入、spreadFloor 用不破前低、spreadPeers 用行业上涨比例不低于全市场，决定按前收折让 2% 还是 3%（条件不足取更深折价）。spreadTwo 在流动性前四名中最多取两个不同行业，各分一半原预算；spreadGuard 需同时守低、行业强才挂较浅限价；spreadBreadth 增测昨日偏弱、今日扩散且双流入的分支。单日新增预算合计不超过净值 20%。

- 压力下 spreadPeers 滚动 40.505%、81.707% 胜率、53 个买入日，和 washFixed 相同，胜率低于 washHold 的 82.500%。全期压力收益 59.434%，但截至 2025 年累计约 29.509%，低于 gapRepair 的 29.976%；2021 年 -1.531% 对 -1.012%，2026 年 +23.108% 对 +22.070%。
- spreadTwo 滚动压力 40.358%，胜率 80.723%，最大回撤幅度 2.326%。多一笔成交没有多一个买入日。与 gapRepair 对比，新增四笔合计约 926.19 元；最大的盈利占新增正盈利 94.1%，去掉后净亏 138.40 元。washFixed 同口径三笔新增合计 1,055.01 元，最大占比 93.7%，去掉后净亏 9.58 元。两者均未通过去最佳单验证。
- 成交按证券、信号日、入场日配对。以实际模拟成本乘净收益率算盈亏，addedExBest 仅看新增，不足两笔为空；deltaExBest 同时包含原单变更、移除和仓位差，是归因而非删除后重跑账户。不得用后一指标替代新增质量。

## 证据

输出 cache/dip-studies/short-20261228T065616.903810Z。执行 python scripts/short_frontier.py --wash-spread，再执行 python scripts/audit_resting_fills.py 后接输出目录和 gapRepair。新增 concentration-versus-gapRepair.csv。91 项 Python、17 项相关 Node 测试通过。

## 事件回看

执行 node scripts/backfill-overnight.js 2026-12-22 2026-12-23 2026-12-24，node scripts/verify-notice-times.js 2026-12-21 2026-12-23，node scripts/audit-event-history.js 后接目标日期。--collect 仅当日有效，建议收盘分钟结束后运行。原始补采与前向记录分开，迟到数据不得用于即时委托。

- 新增 22 至 24 日公告窗口 2,148、3,088、3,114 条（窗口可能重叠），23、21、26 只事件股各 240 点量价。加 25 日共 87 个股票日有完整价格，仍缺真实同日分钟资金。巨潮详单缓存累计 147 条，35 条非零点发布时间，不把入库时间当作首次发布。11 月 5 日 29 只资金样本仍缺同期量价。
- 28 日收盘后，32 只事件股每只 240 个连续交易分钟，资金与量价一一匹配 7,680 点。数据 cache/overnight-history/2026-12-28/paired-history.json。6,496 个重叠窗口中 2,347 个首段上涨，210 个通过资金条件、30 个回踩、25 个缩量、6 个收复、2 个放量、1 个通过形态。并非独立交易样本。
- 600022 山东钢铁 14:41 形态命中，观察价和收盘均 1.06；对应记录 15:01:08 才收到，前日个股和普钢资金分别约 -2,244 万元和 -2.89 亿元，且没有巨潮秒级标题匹配。排除。仍无可验证的事件成交，不估算隔夜收益。

## 六窗口

截至 2026-12-25 沪深样本，all 自 2015 年，test 自 2025 年，trailing 滚动两年，stress 双滑点。验收原基准 shallow 加收益 50%、胜率 70% 下限，另对比 gapRepair 和上轮候选。近两年是历史对照，不是真盲测。

模型|窗口|累计净%|胜率%|买入日/笔|最大回撤%|平仓均值%|截至2025累计%|未过项
---|---|---:|---:|---:|---:|---:|---:|---
shallow|all|51.329|71.515|198/330|-15.324|0.7349|34.27|-
gapRepair|all|75.375|73.743|223/358|-15.082|0.8838|40.537|-
washHold|all|76.987|73.684|226/361|-15.088|0.8935|40.269|-
washFixed|all|76.382|73.481|227/362|-15.089|0.8846|39.982|-
spreadFlow|all|76.987|73.684|226/361|-15.088|0.8935|40.269|-
spreadFloor|all|76.712|73.407|226/361|-15.088|0.8906|39.994|-
spreadPeers|all|76.654|73.481|227/362|-15.067|0.8873|40.254|-
spreadTwo|all|76.204|73.278|227/363|-15.044|0.8782|39.804|-
spreadGuard|all|76.681|73.204|226/362|-15.088|0.887|39.977|-
spreadBreadth|all|76.827|73.481|226/362|-15.088|0.8898|40.109|-
shallow|stress|41.438|71.141|186/298|-16.512|0.6856|24.494|-
gapRepair|stress|58.66|73.899|203/318|-14.495|0.8177|29.976|-
washHold|stress|57.754|73.668|204/319|-14.51|0.8069|29.332|-
washFixed|stress|59.183|73.832|206/321|-14.518|0.8161|29.256|-
spreadFlow|stress|57.754|73.668|204/319|-14.51|0.8069|29.332|-
spreadFloor|stress|57.754|73.668|204/319|-14.51|0.8069|29.332|-
spreadPeers|stress|59.434|73.832|206/321|-14.456|0.8191|29.509|-
spreadTwo|stress|59.098|73.832|206/321|-14.527|0.8162|29.172|-
spreadGuard|stress|57.754|73.668|204/319|-14.51|0.8069|29.332|-
spreadBreadth|stress|57.754|73.668|204/319|-14.51|0.8069|29.332|-
shallow|test|22.792|79.688|34/64|-4.198|1.7708|6.719|-
gapRepair|test|38.04|82.143|52/84|-2.189|1.9613|8.208|netPct
washHold|test|39.953|82.558|54/86|-2.157|2.0159|8.52|netPct
washFixed|test|39.6|81.609|55/87|-2.163|1.9737|8.395|netPct
spreadFlow|test|39.953|82.558|54/86|-2.157|2.0159|8.52|netPct
spreadFloor|test|39.736|81.395|54/86|-2.16|2.0041|8.303|netPct
spreadPeers|test|39.6|81.609|55/87|-2.163|1.9737|8.395|netPct
spreadTwo|test|39.46|80.682|55/88|-2.165|1.9385|8.255|netPct
spreadGuard|test|39.72|80.46|54/87|-2.161|1.9756|8.287|netPct
spreadBreadth|test|39.827|81.609|54/87|-2.159|1.9874|8.394|netPct
shallow|teststress|22.909|77.966|32/59|-4.059|1.9045|6.595|-
gapRepair|teststress|38.904|82.051|49/78|-2.352|2.1277|7.939|netPct
washHold|teststress|39.187|82.278|50/79|-2.346|2.1179|8.223|netPct
washFixed|teststress|40.114|81.481|52/81|-2.329|2.1173|8.085|netPct
spreadFlow|teststress|39.187|82.278|50/79|-2.346|2.1179|8.223|netPct
spreadFloor|teststress|38.978|81.013|50/79|-2.35|2.105|8.014|netPct
spreadPeers|teststress|40.114|81.481|52/81|-2.329|2.1173|8.085|netPct
spreadTwo|teststress|39.985|80.488|52/82|-2.331|2.0765|7.957|netPct
spreadGuard|teststress|38.962|80.0|50/80|-2.351|2.0715|7.998|netPct
spreadBreadth|teststress|39.061|81.25|50/80|-2.349|2.0842|8.097|netPct
shallow|trailing|23.485|80.0|35/65|-4.184|1.7719|7.11|-
gapRepair|trailing|38.466|82.353|53/85|-2.182|1.9599|8.599|netPct
washHold|trailing|40.432|82.759|55/87|-2.149|2.0139|8.911|netPct
washFixed|trailing|40.034|81.818|56/88|-2.155|1.9722|8.786|netPct
spreadFlow|trailing|40.432|82.759|55/87|-2.149|2.0139|8.911|netPct
spreadFloor|trailing|40.187|81.609|55/87|-2.153|2.0022|8.694|netPct
spreadPeers|trailing|40.034|81.818|56/88|-2.155|1.9722|8.786|netPct
spreadTwo|trailing|39.851|80.899|56/89|-2.159|1.9374|8.646|netPct
spreadGuard|trailing|40.17|80.682|55/88|-2.153|1.9741|8.678|netPct
spreadBreadth|trailing|40.306|81.818|55/88|-2.151|1.9857|8.785|netPct
shallow|trailingstress|23.177|78.333|33/60|-4.05|1.8999|6.896|-
gapRepair|trailingstress|39.206|82.278|50/79|-2.346|2.1214|8.241|netPct
washHold|trailingstress|39.449|82.5|51/80|-2.341|2.1118|8.524|netPct
washFixed|trailingstress|40.505|81.707|53/82|-2.343|2.1114|8.387|netPct
spreadFlow|trailingstress|39.449|82.5|51/80|-2.341|2.1118|8.524|netPct
spreadFloor|trailingstress|39.28|81.25|51/80|-2.345|2.0991|8.315|netPct
spreadPeers|trailingstress|40.505|81.707|53/82|-2.343|2.1114|8.387|netPct
spreadTwo|trailingstress|40.358|80.723|53/83|-2.326|2.0712|8.258|netPct
spreadGuard|trailingstress|39.264|80.247|51/81|-2.345|2.066|8.299|netPct
spreadBreadth|trailingstress|39.363|81.481|51/81|-2.343|2.0786|8.398|netPct
