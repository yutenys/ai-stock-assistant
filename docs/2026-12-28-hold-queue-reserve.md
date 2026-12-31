# holdQueue 开盘与盘中预留实验

未晋级。研究账户，非实盘。2015 至 2026-12-25；近两年已反复使用，是历史对照。三个基准 stats 与上一轮一致。每个窗口及每个对照均检查收益≥50%且不低于基准、胜率≥70%且不降低、成交笔数与买入日不减、回撤不扩大、两个入场年新增盈利且剔除最佳新增后仍盈利。

scripts/short_frontier.py --reserve-entry → cache/dip-studies/short-20261228T072238.294477Z，lock.json 记录参数及脚本摘要。scripts/audit_resting_fills.py <目录> 分别指定 holdQueue、washHold。原订单不改优先级，开盘单未成交不续挂；新单只用预留现金，不复用同日卖出款。原 holdQueue 可成交的常规队列保留 20%。仅限开盘订单并存时 Half 预留 10%，Full 20%，Spare 10% 并允许有未结持仓时用剩余现金。最多四个位置。按日线穿价模拟，不等于真实成交。

近两年 Half 相对 holdQueue 占用拦截从 16 次降至 11 次，但释放的 5 次里 4 次未触价，仅 1 次新增成交且亏损。Spare 多两笔，2025-09-23 600839 净 +0.681%，2026-05-29 300018 净 -5.553%（入场至收盘 -2.378、隔夜 -0.073、次日开盘后含成本 -3.102 个百分点）。不能依据个例排除股票或日期。下轮应验证回踩后重新站回成交均价的时间顺序，缺少盘中证据时只观察。

## 账户

all 全历史；test 2025 起；trailing 滚动两年；stress 双倍滑点。末列对照 shallow。

策略|窗口|累计净收益%|胜率%|买入日/笔|回撤%|均值%|末年前收益%|旧 failed
---|---|---|---|---|---|---|---|---
shallow|all|51.329|71.515|198/330|-15.324|0.7349|34.27|-
washHold|all|76.987|73.684|226/361|-15.088|0.8935|40.269|-
holdQueue|all|77.233|73.829|228/363|-15.088|0.8913|40.388|-
holdHalf|all|76.46|73.626|229/364|-15.088|0.8736|40.388|-
holdFull|all|75.876|73.626|229/364|-15.088|0.8735|40.388|-
holdSpare|all|76.55|73.699|230/365|-15.088|0.8731|40.478|-
shallow|stress|41.438|71.141|186/298|-16.512|0.6856|24.494|-
washHold|stress|57.754|73.668|204/319|-14.51|0.8069|29.332|-
holdQueue|stress|57.858|73.75|205/320|-14.51|0.8058|29.332|-
holdHalf|stress|57.162|73.52|206/321|-14.51|0.7857|29.332|-
holdFull|stress|56.385|73.52|206/321|-14.51|0.7858|29.332|-
holdSpare|stress|57.162|73.52|206/321|-14.51|0.7857|29.332|-
shallow|test|22.792|79.688|34/64|-4.198|1.7708|6.719|-
washHold|test|39.953|82.558|54/86|-2.157|2.0159|8.52|netPct
holdQueue|test|40.248|82.955|56/88|-2.152|1.9814|8.6|netPct
holdHalf|test|39.55|82.022|57/89|-2.164|1.8968|8.6|netPct
holdFull|test|38.912|82.022|57/89|-2.175|1.8972|8.6|netPct
holdSpare|test|39.624|82.222|58/90|-2.162|1.8832|8.673|netPct
shallow|teststress|22.909|77.966|32/59|-4.059|1.9045|6.595|-
washHold|teststress|39.187|82.278|50/79|-2.346|2.1179|8.223|netPct
holdQueue|teststress|39.359|82.716|52/81|-2.343|2.0753|8.29|netPct
holdHalf|teststress|38.739|81.707|53/82|-2.355|1.9812|8.29|netPct
holdFull|teststress|38.1|81.707|53/82|-2.387|1.9817|8.29|netPct
holdSpare|teststress|38.794|81.928|54/83|-2.354|1.9642|8.346|netPct
shallow|trailing|23.485|80.0|35/65|-4.184|1.7719|7.11|-
washHold|trailing|40.432|82.759|55/87|-2.149|2.0139|8.911|netPct
holdQueue|trailing|40.639|83.146|57/89|-2.146|1.9798|8.991|netPct
holdHalf|trailing|39.941|82.222|58/90|-2.157|1.8961|8.991|netPct
holdFull|trailing|39.266|82.222|58/90|-2.168|1.8966|8.991|netPct
holdSpare|trailing|40.054|82.418|59/91|-2.155|1.8828|9.064|netPct
shallow|trailingstress|23.177|78.333|33/60|-4.05|1.8999|6.896|-
washHold|trailingstress|39.449|82.5|51/80|-2.341|2.1118|8.524|netPct
holdQueue|trailingstress|39.621|82.927|53/82|-2.338|2.0699|8.592|netPct
holdHalf|trailingstress|39.041|81.928|54/83|-2.349|1.9769|8.592|netPct
holdFull|trailingstress|38.335|81.928|54/83|-2.362|1.9774|8.592|netPct
holdSpare|trailingstress|39.096|82.143|55/84|-2.348|1.9602|8.647|netPct

## 已平仓差异（元）

去最佳为归因，未重新计算账户路径。NA 表示样本不足。

基准|窗口|策略|新增|移除|新增净利|去最佳|账户差额去最佳|入场年净利|通过
---|---|---|---|---|---|---|---|---|---
washHold|all|holdHalf|4|1|-317.99|-518.49|-727.57|2025:314.44,2026:-632.43|False
washHold|all|holdFull|4|1|-1146.72|-1347.22|-1310.94|2025:314.44,2026:-1461.17|False
washHold|all|holdSpare|4|0|-317.99|-518.49|-637.41|2025:314.44,2026:-632.43|False
washHold|stress|holdHalf|2|0|-592.26|-696.46|-696.46|2026:-592.26|False
washHold|stress|holdFull|2|0|-1357.67|-1461.86|-1472.89|2026:-1357.67|False
washHold|stress|holdSpare|2|0|-592.26|-696.46|-696.46|2026:-592.26|False
washHold|test|holdHalf|4|1|-246.66|-397.03|-553.14|2025:235.82,2026:-482.48|False
washHold|test|holdFull|4|1|-922.77|-1073.15|-1192.04|2025:235.82,2026:-1158.6|False
washHold|test|holdSpare|4|0|-246.66|-397.03|-479.67|2025:235.82,2026:-482.48|False
washHold|teststress|holdHalf|4|1|-320.87|-450.62|-578.27|2025:195.12,2026:-515.99|False
washHold|teststress|holdFull|4|1|-931.73|-1061.48|-1216.93|2025:195.12,2026:-1126.85|False
washHold|teststress|holdSpare|4|0|-320.87|-450.62|-522.94|2025:195.12,2026:-515.99|False
washHold|trailing|holdHalf|4|1|-246.66|-397.03|-641.02|2025:235.82,2026:-482.48|False
washHold|trailing|holdFull|4|1|-922.77|-1073.15|-1316.3|2025:235.82,2026:-1158.6|False
washHold|trailing|holdSpare|4|0|-246.66|-397.03|-528.4|2025:235.82,2026:-482.48|False
washHold|trailingstress|holdHalf|4|1|-320.87|-450.62|-538.33|2025:195.12,2026:-515.99|False
washHold|trailingstress|holdFull|4|1|-1008.67|-1138.42|-1243.98|2025:195.12,2026:-1203.79|False
washHold|trailingstress|holdSpare|4|0|-320.87|-450.62|-482.99|2025:195.12,2026:-515.99|False
holdQueue|all|holdHalf|1|0|-759.75|NA|NA|2026:-759.75|False
holdQueue|all|holdFull|1|0|-1588.48|NA|NA|2026:-1588.48|False
holdQueue|all|holdSpare|2|0|-669.58|-759.75|-773.69|2025:90.16,2026:-759.75|False
holdQueue|stress|holdHalf|1|0|-696.46|NA|NA|2026:-696.46|False
holdQueue|stress|holdFull|1|0|-1461.86|NA|NA|2026:-1461.86|False
holdQueue|stress|holdSpare|1|0|-696.46|NA|NA|2026:-696.46|False
holdQueue|test|holdHalf|1|0|-609.8|NA|NA|2026:-609.8|False
holdQueue|test|holdFull|1|0|-1285.91|NA|NA|2026:-1285.91|False
holdQueue|test|holdSpare|2|0|-536.33|-609.8|-697.68|2025:73.47,2026:-609.8|False
holdQueue|teststress|holdHalf|1|0|-620.18|NA|NA|2026:-620.18|False
holdQueue|teststress|holdFull|1|0|-1231.04|NA|NA|2026:-1231.04|False
holdQueue|teststress|holdSpare|2|0|-564.85|-620.18|-620.18|2025:55.34,2026:-620.18|False
holdQueue|trailing|holdHalf|1|0|-609.8|NA|NA|2026:-609.8|False
holdQueue|trailing|holdFull|1|0|-1285.91|NA|NA|2026:-1285.91|False
holdQueue|trailing|holdSpare|2|0|-536.33|-609.8|-658.53|2025:73.47,2026:-609.8|False
holdQueue|trailingstress|holdHalf|1|0|-620.18|NA|NA|2026:-620.18|False
holdQueue|trailingstress|holdFull|1|0|-1307.98|NA|NA|2026:-1307.98|False
holdQueue|trailingstress|holdSpare|2|0|-564.85|-620.18|-580.24|2025:55.34,2026:-620.18|False

## 追加订单

窗口|策略|有备选|主信号|风险|占用|现金|重复|跳空|弱|未穿价|其他|缺行情|成交|主信号日成交|当日收弱
---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---
all|holdQueue|110|68|65|22|0|7|0|0|12|1|0|3|0|0
all|holdHalf|110|68|65|15|0|7|0|0|18|1|0|4|1|1
all|holdFull|110|68|65|15|0|7|0|0|18|1|0|4|1|1
all|holdSpare|110|68|55|23|0|7|0|0|19|1|0|5|1|2
stress|holdQueue|110|68|72|18|0|7|0|0|11|1|0|1|0|0
stress|holdHalf|110|68|72|12|0|7|0|0|16|1|0|2|1|1
stress|holdFull|110|68|72|12|0|7|0|0|16|1|0|2|1|1
stress|holdSpare|110|68|65|18|0|7|0|0|17|1|0|2|1|1
test|holdQueue|40|29|11|16|0|4|0|0|6|0|0|3|0|0
test|holdHalf|40|29|11|11|0|4|0|0|10|0|0|4|1|1
test|holdFull|40|29|11|11|0|4|0|0|10|0|0|4|1|1
test|holdSpare|40|29|0|19|0|4|0|0|12|0|0|5|1|2
teststress|holdQueue|40|29|11|16|0|4|0|0|6|0|0|3|0|0
teststress|holdHalf|40|29|11|11|0|4|0|0|10|0|0|4|1|1
teststress|holdFull|40|29|11|11|0|4|0|0|10|0|0|4|1|1
teststress|holdSpare|40|29|0|19|0|4|0|0|12|0|0|5|1|2
trailing|holdQueue|41|29|11|16|0|4|0|0|7|0|0|3|0|0
trailing|holdHalf|41|29|11|11|0|4|0|0|11|0|0|4|1|1
trailing|holdFull|41|29|11|11|0|4|0|0|11|0|0|4|1|1
trailing|holdSpare|41|29|0|19|0|4|0|0|13|0|0|5|1|2
trailingstress|holdQueue|41|29|11|16|0|4|0|0|7|0|0|3|0|0
trailingstress|holdHalf|41|29|11|11|0|4|0|0|11|0|0|4|1|1
trailingstress|holdFull|41|29|11|11|0|4|0|0|11|0|0|4|1|1
trailingstress|holdSpare|41|29|0|19|0|4|0|0|13|0|0|5|1|2

## 公开数据

11 月 10 至 12 日 55 个候选，54 个股票日分钟 OHLC、股数核对通过；600187 分钟不完整排除，54 个分钟成交额缺失。资金接口全部错返 12-28，拒收。公告核验扩至 271 条，63 条非零点，并不证明全网首次发布。三日交叉匹配 10 个股票日。

新增两笔的历史分块 SZ300003-SZ300026、SH600835-SH600861 首次返回 502，重试未下载完整，留作 .part，未纳入验证。
