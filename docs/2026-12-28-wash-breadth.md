# T+1 新增交易独立性复核

6 组 × 6 窗口均不晋级。shallow、washHold、washFixed 的 stats 与上轮完全一致。滚动两年是历史对照，不是盲测。未改正式推荐。

运行 scripts/short_frontier.py --breadth-entry，输出 cache/dip-studies/short-20261228T071249.943114Z，含 lock.json。用 scripts/audit_resting_fills.py <输出目录> washHold 和 washFixed 分别对账。hold 对 washHold，fixed 对 washFixed。每窗要求净收益至少 50% 且不低于对照，胜率至少 70% 且不降，买入日与笔数不减，回撤不增，至少两个入场年份新增净利为正，去最大盈利后新增净利为正。锁定时点在回测前。旧 failed 列为 shallow 对照，不是新门槛。

只在原信号与补选都空时新增，保持原挂单及退出。共同要求缩量、日内走强、正残差。Reset 普跌后回暖无滚动新增；Shelter 弱市逆势行业在 2024、2025 年新增均亏；Shelf 缩量抬低点，hold 仅新增一笔，固定版两笔均亏。下一轮应先统计每日被主路径占用、通过信号未成交、成交后走弱三个环节，不应按唯一盈利样本调参。

## 账户结果

all 2015 至 2026-12-25；test 2025 起；trailing 滚动两年；stress 双倍滑点。

策略|窗口|累计净收益%|胜率%|买入日/笔|回撤%|平均每笔%|末年前收益%|旧 failed
---|---|---|---|---|---|---|---|---
shallow|all|51.329|71.515|198/330|-15.324|0.7349|34.27|-
washHold|all|76.987|73.684|226/361|-15.088|0.8935|40.269|-
washFixed|all|76.382|73.481|227/362|-15.089|0.8846|39.982|-
holdReset|all|76.65|73.481|227/362|-15.369|0.8868|39.948|drawdownPct
fixedReset|all|75.839|73.278|228/363|-15.554|0.875|39.272|drawdownPct
holdShelter|all|76.236|73.554|228/363|-15.063|0.8808|39.562|-
fixedShelter|all|75.913|73.098|233/368|-15.039|0.8648|38.731|-
holdShelf|all|77.113|73.757|227/362|-15.088|0.8923|40.394|-
fixedShelf|all|75.027|73.278|228/363|-15.089|0.8677|38.538|-
shallow|stress|41.438|71.141|186/298|-16.512|0.6856|24.494|-
washHold|stress|57.754|73.668|204/319|-14.51|0.8069|29.332|-
washFixed|stress|59.183|73.832|206/321|-14.518|0.8161|29.256|-
holdReset|stress|57.749|73.438|205/320|-14.478|0.7993|29.327|-
fixedReset|stress|58.946|73.602|207/322|-14.686|0.8053|29.02|-
holdShelter|stress|57.962|73.75|205/320|-14.453|0.8068|29.539|-
fixedShelter|stress|59.83|73.62|211/326|-14.53|0.8103|29.143|-
holdShelf|stress|57.754|73.668|204/319|-14.51|0.8069|29.332|-
fixedShelf|stress|59.183|73.832|206/321|-14.518|0.8161|29.256|-
shallow|test|22.792|79.688|34/64|-4.198|1.7708|6.719|-
washHold|test|39.953|82.558|54/86|-2.157|2.0159|8.52|netPct
washFixed|test|39.6|81.609|55/87|-2.163|1.9737|8.395|netPct
holdReset|test|39.953|82.558|54/86|-2.157|2.0159|8.52|netPct
fixedReset|test|39.6|81.609|55/87|-2.163|1.9737|8.395|netPct
holdShelter|test|37.633|80.682|56/88|-2.197|1.839|6.176|netPct
fixedShelter|test|37.713|80.0|58/90|-2.188|1.8009|5.839|netPct
holdShelf|test|40.089|82.759|55/87|-2.155|1.998|8.617|netPct
fixedShelf|test|37.898|79.775|57/89|-2.836|1.836|6.669|netPct
shallow|teststress|22.909|77.966|32/59|-4.059|1.9045|6.595|-
washHold|teststress|39.187|82.278|50/79|-2.346|2.1179|8.223|netPct
washFixed|teststress|40.114|81.481|52/81|-2.329|2.1173|8.085|netPct
holdReset|teststress|39.187|82.278|50/79|-2.346|2.1179|8.223|netPct
fixedReset|teststress|40.114|81.481|52/81|-2.329|2.1173|8.085|netPct
holdShelter|teststress|36.503|80.247|52/81|-2.414|1.9196|5.829|netPct
fixedShelter|teststress|38.157|79.762|55/84|-2.398|1.9224|5.564|netPct
holdShelf|teststress|39.263|82.5|51/80|-2.345|2.0958|8.298|netPct
fixedShelf|teststress|38.279|79.518|54/83|-2.383|1.9639|6.301|netPct
shallow|trailing|23.485|80.0|35/65|-4.184|1.7719|7.11|-
washHold|trailing|40.432|82.759|55/87|-2.149|2.0139|8.911|netPct
washFixed|trailing|40.034|81.818|56/88|-2.155|1.9722|8.786|netPct
holdReset|trailing|40.432|82.759|55/87|-2.149|2.0139|8.911|netPct
fixedReset|trailing|40.034|81.818|56/88|-2.155|1.9722|8.786|netPct
holdShelter|trailing|36.222|80.0|58/90|-2.563|1.7275|4.912|netPct
fixedShelter|trailing|36.117|79.348|60/92|-2.77|1.6822|4.387|winPct,netPct
holdShelf|trailing|40.529|82.955|56/88|-2.147|1.9962|9.008|netPct
fixedShelf|trailing|38.229|80.0|58/90|-2.827|1.836|7.008|netPct
shallow|trailingstress|23.177|78.333|33/60|-4.05|1.8999|6.896|-
washHold|trailingstress|39.449|82.5|51/80|-2.341|2.1118|8.524|netPct
washFixed|trailingstress|40.505|81.707|53/82|-2.343|2.1114|8.387|netPct
holdReset|trailingstress|39.449|82.5|51/80|-2.341|2.1118|8.524|netPct
fixedReset|trailingstress|40.505|81.707|53/82|-2.343|2.1114|8.387|netPct
holdShelter|trailingstress|34.34|79.518|54/83|-2.413|1.7931|4.445|netPct
fixedShelter|trailingstress|36.162|79.07|57/86|-2.523|1.7891|3.905|netPct
holdShelf|trailingstress|39.525|82.716|52/81|-2.34|2.0901|8.6|netPct
fixedShelf|trailingstress|38.633|79.762|55/84|-2.357|1.9599|6.621|netPct

## 新增已平仓交易，元

同代码、信号日和入场日匹配。去最佳只删正盈利，单笔或无交易不通过。剔除是利润归因，不重算账户路径。窗口有重叠，不合计样本。

窗口|策略|新增|净利|去最佳|按入场年|通过
---|---|---|---|---|---|---
all|holdReset|1|-421.31|NA|2022:-421.31|False
all|holdShelter|2|-747.57|-990.6|2020:243.02,2025:-990.6|False
all|holdShelf|1|126.06|NA|2025:126.06|False
stress|holdReset|1|-434.52|NA|2022:-434.52|False
stress|holdShelter|1|208.54|NA|2020:208.54|False
stress|holdShelf|0|0.0|NA|-|False
test|holdReset|0|0.0|NA|-|False
test|holdShelter|2|-2317.4|-2317.4|2025:-2317.4|False
test|holdShelf|1|96.97|NA|2025:96.97|False
teststress|holdReset|0|0.0|NA|-|False
teststress|holdShelter|2|-2375.4|-2375.4|2025:-2375.4|False
teststress|holdShelf|1|75.65|NA|2025:75.65|False
trailing|holdReset|0|0.0|NA|-|False
trailing|holdShelter|3|-3848.6|-3848.6|2024:-1601.38,2025:-2247.22|False
trailing|holdShelf|1|96.97|NA|2025:96.97|False
trailingstress|holdReset|0|0.0|NA|-|False
trailingstress|holdShelter|3|-3922.76|-3922.76|2024:-1619.38,2025:-2303.38|False
trailingstress|holdShelf|1|75.65|NA|2025:75.65|False
all|fixedReset|1|-687.22|NA|2022:-687.22|False
all|fixedShelter|6|-453.93|-1570.58|2020:-1215.69,2021:1116.65,2022:53.42,2025:-1270.67,2026:862.35|False
all|fixedShelf|1|-1444.75|NA|2025:-1444.75|False
stress|fixedReset|1|-713.6|NA|2022:-713.6|False
stress|fixedShelter|5|588.5|-462.05|2020:-1248.14,2021:1050.55,2022:23.67,2026:762.42|False
stress|fixedShelf|0|0.0|NA|-|False
test|fixedReset|0|0.0|NA|-|False
test|fixedShelter|3|-1890.69|-2537.45|2025:-2537.45,2026:646.77|False
test|fixedShelf|2|-1726.4|-1726.4|2025:-1726.4|False
teststress|fixedReset|0|0.0|NA|-|False
teststress|fixedShelter|3|-1879.58|-2503.38|2025:-2503.38,2026:623.8|False
teststress|fixedShelf|2|-1765.83|-1765.83|2025:-1765.83|False
trailing|fixedReset|0|0.0|NA|-|False
trailing|fixedShelter|4|-3608.83|-4255.6|2024:-1808.38,2025:-2447.22,2026:646.77|False
trailing|fixedShelf|2|-1726.4|-1726.4|2025:-1726.4|False
trailingstress|fixedReset|0|0.0|NA|-|False
trailingstress|fixedShelter|4|-3705.96|-4329.76|2024:-1826.38,2025:-2503.38,2026:623.8|False
trailingstress|fixedShelf|2|-1765.83|-1765.83|2025:-1765.83|False

## 数据补录

node scripts/backfill-overnight.js 2026-11-03 2026-11-04；node scripts/verify-notice-times.js 2026-11-04 2026-11-06。分别执行 scripts/verify-minute-parquet.py <日期> cache/overnight-history/2026-11-05，再用 node scripts/audit-event-history.js 2026-11-03 2026-11-04 复核。

两日分别 23、24 个股票日量价通过 OHLC 与股数对账，成交额缺 17、19 分钟，精确公告时间交叉匹配 5、4 个股票日。累计核验 199 条公告，49 条非零点，不保证全网首发。资金 47 次均错返 12 月 28 日，全部拒收。以上不参与日线回测。
