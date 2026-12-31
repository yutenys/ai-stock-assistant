# T+1 追加挂单与资金占用复核

未晋级。2015 至 2026-12-25；三个基准 stats 与上一轮完全一致。滚动两年已反复观察，不是盲测。日线触价模拟不等于实盘成交，未以事后分钟数据选股。

scripts/short_frontier.py --queue-entry 输出 cache/dip-studies/short-20261228T071743.388041Z，见 lock.json、queue.json 及各窗口 fills。分别运行 scripts/audit_resting_fills.py <输出目录> washHold 和 washFixed。hold 对 washHold，fixed 对 washFixed。每窗收益不低于对照且至少 50%，胜率不降且至少 70%，成交数与买入日不减，回撤不扩大，新增成交至少两个正收益入场年、剔除最大盈利仍为正。

昨日 edge 的行业或洗盘信号按流动性取前三，开盘只试首个不重复标的，跳空绝对值小于 2%。保留原单、资金预留、四只上限和回撤限制，不使用卖出回款。当原单为仅开盘有效时不改其类型，不追加。Queue 沿用 3% / 2% 折价，Firm 要求平高开且昨日个股净流入，Test 在昨日净流入时抬价 0.5 个百分点。未触及来自事后模拟，不反向决定下单。

## 主要结论

- 近两年 holdQueue 41 个有备选的交易日，29 日原始主信号非空，但实际新增成交均不是这 29 日。11 日持仓或回撤限制、16 日已有订单限制、4 日重复；10 日提交，7 日未穿价，3 日成交。未解决主路径占用。固定版同样三笔买入日收盘全弱，深挂版本无一收盘低于成本。
- holdQueue 新增 3 笔、移除 1 笔。去最大盈利后新增净利 212.77 / 169.56 元；计入移除与原交易规模变化后差额 56.65 / 41.91 元。仅为归因，不是移除后重跑。全历史双倍滑点仅新增 1 笔。单笔均值也未提升。
- 下一步需要独立区分开盘单与盘中单的资金预留，而非统一抬价。仅在开盘成交已确认后再挂单需有开盘后逐分钟数据，不能直接使用含竞价的全天低价。

## 账户

all 全历史；test 从 2025 起；trailing 滚动两年；stress 双倍滑点。旧 failed 为 shallow 对照。

策略|窗口|累计净收益%|胜率%|买入日/笔|回撤%|均值%|末年前收益%|旧 failed
---|---|---|---|---|---|---|---|---
shallow|all|51.329|71.515|198/330|-15.324|0.7349|34.27|-
washHold|all|76.987|73.684|226/361|-15.088|0.8935|40.269|-
washFixed|all|76.382|73.481|227/362|-15.089|0.8846|39.982|-
holdQueue|all|77.233|73.829|228/363|-15.088|0.8913|40.388|-
fixedQueue|all|75.972|73.224|230/366|-15.086|0.8706|39.717|-
holdFirm|all|77.114|73.757|227/362|-15.088|0.8925|40.269|-
fixedFirm|all|76.24|73.278|228/363|-15.089|0.8805|39.982|-
holdTest|all|77.126|73.829|228/363|-15.088|0.8901|40.307|-
fixedTest|all|76.2|73.297|231/367|-15.058|0.8694|40.061|-
shallow|stress|41.438|71.141|186/298|-16.512|0.6856|24.494|-
washHold|stress|57.754|73.668|204/319|-14.51|0.8069|29.332|-
washFixed|stress|59.183|73.832|206/321|-14.518|0.8161|29.256|-
holdQueue|stress|57.858|73.75|205/320|-14.51|0.8058|29.332|-
fixedQueue|stress|58.964|73.457|208/324|-14.524|0.8059|29.207|-
holdFirm|stress|57.858|73.75|205/320|-14.51|0.8058|29.332|-
fixedFirm|stress|59.017|73.602|207/322|-14.518|0.8113|29.256|-
holdTest|stress|57.831|73.75|205/320|-14.51|0.8054|29.332|-
fixedTest|stress|59.078|73.457|208/324|-14.235|0.8028|29.435|-
shallow|test|22.792|79.688|34/64|-4.198|1.7708|6.719|-
washHold|test|39.953|82.558|54/86|-2.157|2.0159|8.52|netPct
washFixed|test|39.6|81.609|55/87|-2.163|1.9737|8.395|netPct
holdQueue|test|40.248|82.955|56/88|-2.152|1.9814|8.6|netPct
fixedQueue|test|39.292|80.899|57/89|-2.168|1.9103|8.185|netPct
holdFirm|test|40.12|82.759|55/87|-2.154|1.9991|8.52|netPct
fixedFirm|test|39.503|80.682|56/88|-2.164|1.9442|8.395|netPct
holdTest|test|40.112|82.955|56/88|-2.154|1.9767|8.54|netPct
fixedTest|test|39.524|81.111|57/90|-2.164|1.9001|8.494|netPct
shallow|teststress|22.909|77.966|32/59|-4.059|1.9045|6.595|-
washHold|teststress|39.187|82.278|50/79|-2.346|2.1179|8.223|netPct
washFixed|teststress|40.114|81.481|52/81|-2.329|2.1173|8.085|netPct
holdQueue|teststress|39.359|82.716|52/81|-2.343|2.0753|8.29|netPct
fixedQueue|teststress|39.792|80.723|54/83|-2.335|2.0434|7.855|netPct
holdFirm|teststress|39.292|82.5|51/80|-2.344|2.0971|8.223|netPct
fixedFirm|teststress|40.001|80.488|53/82|-2.331|2.0826|8.085|netPct
holdTest|teststress|39.244|82.716|52/81|-2.345|2.07|8.23|netPct
fixedTest|teststress|39.981|80.952|54/84|-2.331|2.0297|8.143|netPct
shallow|trailing|23.485|80.0|35/65|-4.184|1.7719|7.11|-
washHold|trailing|40.432|82.759|55/87|-2.149|2.0139|8.911|netPct
washFixed|trailing|40.034|81.818|56/88|-2.155|1.9722|8.786|netPct
holdQueue|trailing|40.639|83.146|57/89|-2.146|1.9798|8.991|netPct
fixedQueue|trailing|39.683|81.111|58/90|-2.161|1.9095|8.576|netPct
holdFirm|trailing|40.559|82.955|56/88|-2.147|1.9973|8.911|netPct
fixedFirm|trailing|39.898|80.899|57/89|-2.158|1.943|8.786|netPct
holdTest|trailing|40.552|83.146|57/89|-2.147|1.9751|8.931|netPct
fixedTest|trailing|39.948|81.319|58/91|-2.157|1.8994|8.914|netPct
shallow|trailingstress|23.177|78.333|33/60|-4.05|1.8999|6.896|-
washHold|trailingstress|39.449|82.5|51/80|-2.341|2.1118|8.524|netPct
washFixed|trailingstress|40.505|81.707|53/82|-2.343|2.1114|8.387|netPct
holdQueue|trailingstress|39.621|82.927|53/82|-2.338|2.0699|8.592|netPct
fixedQueue|trailingstress|40.073|80.952|55/84|-2.33|2.0385|8.157|netPct
holdFirm|trailingstress|39.553|82.716|52/81|-2.339|2.0913|8.524|netPct
fixedFirm|trailingstress|40.374|80.723|54/83|-2.325|2.0772|8.387|netPct
holdTest|trailingstress|39.505|82.927|53/82|-2.34|2.0647|8.532|netPct
fixedTest|trailingstress|40.354|81.176|55/85|-2.326|2.025|8.445|netPct

## 已结算新增归因（元）

窗口|策略|新增|净利|去最佳|按入场年|通过
---|---|---|---|---|---|---
all|holdQueue|3|441.76|241.26|2025:314.44,2026:127.32|True
all|holdFirm|1|127.32|NA|2026:127.32|False
all|holdTest|3|334.42|214.07|2025:234.29,2026:100.13|True
stress|holdQueue|1|104.19|NA|2026:104.19|False
stress|holdFirm|1|104.19|NA|2026:104.19|False
stress|holdTest|1|76.91|NA|2026:76.91|False
test|holdQueue|3|363.14|212.77|2025:235.82,2026:127.32|False
test|holdFirm|1|127.32|NA|2026:127.32|False
test|holdTest|3|275.84|175.71|2025:175.71,2026:100.13|False
teststress|holdQueue|3|299.31|169.56|2025:195.12,2026:104.19|False
teststress|holdFirm|1|104.19|NA|2026:104.19|False
teststress|holdTest|3|183.95|114.36|2025:134.96,2026:48.99|False
trailing|holdQueue|3|363.14|212.77|2025:235.82,2026:127.32|False
trailing|holdFirm|1|127.32|NA|2026:127.32|False
trailing|holdTest|3|275.84|175.71|2025:175.71,2026:100.13|False
trailingstress|holdQueue|3|299.31|169.56|2025:195.12,2026:104.19|False
trailingstress|holdFirm|1|104.19|NA|2026:104.19|False
trailingstress|holdTest|3|183.95|114.36|2025:134.96,2026:48.99|False
all|fixedQueue|5|-471.16|-1113.21|2020:642.06,2021:-609.06,2025:-361.47,2026:-142.69|False
all|fixedFirm|1|-142.69|NA|2026:-142.69|False
all|fixedTest|6|-350.69|-992.74|2020:642.06,2021:-371.27,2025:-361.76,2026:-259.72|False
stress|fixedQueue|3|-218.16|-784.27|2020:566.11,2021:-618.5,2026:-165.78|False
stress|fixedFirm|1|-165.78|NA|2026:-165.78|False
stress|fixedTest|3|-475.23|-1041.34|2020:566.11,2021:-758.53,2026:-282.81|False
test|fixedQueue|3|-368.57|-542.49|2025:-271.16,2026:-97.41|False
test|fixedFirm|1|-97.41|NA|2026:-97.41|False
test|fixedTest|4|-137.22|-446.79|2025:38.19,2026:-175.41|False
teststress|fixedQueue|3|-424.58|-577.65|2025:-311.77,2026:-112.81|False
teststress|fixedFirm|1|-112.81|NA|2026:-112.81|False
teststress|fixedTest|4|-214.37|-502.91|2025:-23.57,2026:-190.81|False
trailing|fixedQueue|3|-368.57|-542.49|2025:-271.16,2026:-97.41|False
trailing|fixedFirm|1|-97.41|NA|2026:-97.41|False
trailing|fixedTest|4|-137.22|-446.79|2025:38.19,2026:-175.41|False
trailingstress|fixedQueue|3|-424.58|-577.65|2025:-311.77,2026:-112.81|False
trailingstress|fixedFirm|1|-112.81|NA|2026:-112.81|False
trailingstress|fixedTest|4|-214.37|-502.91|2025:-23.57,2026:-190.81|False

## 挂单分解

主信号列与后面各列重叠；风险包括持仓未清和回撤限制。未穿价按含滑点价格核对，不表示真实排队结果。

窗口|策略|有备选|主信号|风险|占用|现金|重复|跳空|弱|未穿价|其他|缺行情|成交|主信号日成交|当日收弱
---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---
all|holdQueue|110|68|65|22|0|7|0|0|12|1|0|3|0|0
all|fixedQueue|110|68|65|22|0|7|0|0|10|1|0|5|1|4
all|holdFirm|110|68|64|22|0|7|0|13|3|0|0|1|0|0
all|fixedFirm|110|68|64|22|0|7|0|13|3|0|0|1|0|1
all|holdTest|110|68|65|22|0|7|0|0|12|1|0|3|0|0
all|fixedTest|110|68|65|22|0|7|0|0|9|1|0|6|1|4
stress|holdQueue|110|68|72|18|0|7|0|0|11|1|0|1|0|0
stress|fixedQueue|110|68|72|18|0|7|0|0|9|1|0|3|1|2
stress|holdFirm|110|68|72|18|0|7|0|9|3|0|0|1|0|0
stress|fixedFirm|110|68|72|18|0|7|0|9|3|0|0|1|0|1
stress|holdTest|110|68|72|18|0|7|0|0|11|1|0|1|0|0
stress|fixedTest|110|68|72|18|0|7|0|0|9|1|0|3|1|2
test|holdQueue|40|29|11|16|0|4|0|0|6|0|0|3|0|0
test|fixedQueue|40|29|11|16|0|4|0|0|6|0|0|3|0|3
test|holdFirm|40|29|10|16|0|4|0|7|2|0|0|1|0|0
test|fixedFirm|40|29|10|16|0|4|0|7|2|0|0|1|0|1
test|holdTest|40|29|11|16|0|4|0|0|6|0|0|3|0|0
test|fixedTest|40|29|11|16|0|4|0|0|5|0|0|4|0|3
teststress|holdQueue|40|29|11|16|0|4|0|0|6|0|0|3|0|0
teststress|fixedQueue|40|29|11|16|0|4|0|0|6|0|0|3|0|3
teststress|holdFirm|40|29|10|16|0|4|0|7|2|0|0|1|0|0
teststress|fixedFirm|40|29|10|16|0|4|0|7|2|0|0|1|0|1
teststress|holdTest|40|29|11|16|0|4|0|0|6|0|0|3|0|0
teststress|fixedTest|40|29|11|16|0|4|0|0|5|0|0|4|0|3
trailing|holdQueue|41|29|11|16|0|4|0|0|7|0|0|3|0|0
trailing|fixedQueue|41|29|11|16|0|4|0|0|7|0|0|3|0|3
trailing|holdFirm|41|29|10|16|0|4|0|8|2|0|0|1|0|0
trailing|fixedFirm|41|29|10|16|0|4|0|8|2|0|0|1|0|1
trailing|holdTest|41|29|11|16|0|4|0|0|7|0|0|3|0|0
trailing|fixedTest|41|29|11|16|0|4|0|0|6|0|0|4|0|3
trailingstress|holdQueue|41|29|11|16|0|4|0|0|7|0|0|3|0|0
trailingstress|fixedQueue|41|29|11|16|0|4|0|0|7|0|0|3|0|3
trailingstress|holdFirm|41|29|10|16|0|4|0|8|2|0|0|1|0|0
trailingstress|fixedFirm|41|29|10|16|0|4|0|8|2|0|0|1|0|1
trailingstress|holdTest|41|29|11|16|0|4|0|0|7|0|0|3|0|0
trailingstress|fixedTest|41|29|11|16|0|4|0|0|6|0|0|4|0|3

## 公开源历史补录

backfill-overnight.js 和 audit-event-history.js 日期 2026-11-06、2026-11-09，verify-minute-parquet.py 复用 11-05 目录。49 个股票日 48 个 OHLC 与股数一致，603993 多 4 股拒收，60 个分钟成交额留缺。49 次资金请求均错返 12-28。verify-notice-times.js 2026-11-07 2026-11-10 增加 35 条，累计 234 条中 57 条非零点；两日 7 个股票日匹配公告时间，不能证明全网首次发布时间。
