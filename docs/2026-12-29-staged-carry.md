# holdCarryFlow 分仓与承接研究

2015 年至 2026-12-28，开发样本，非盲测。正式推荐不变。两轮按同一数据重跑，holdQueue、holdRest、holdCarryFlow、washHold、shallow 与上轮统计一致。使用 scripts/short_frontier.py --staged 或 --sized-probe，目录分别为 cache/dip-studies/short-20261229T022757.919909Z 和 cache/dip-studies/short-20261229T023128.880276Z。scripts/audit_resting_fills.py 对两目录各传入 holdQueue 和 holdCarryFlow 对账。锁定准则：每窗相对两基准胜率、频率不降，回撤不增，胜率至少 70%，累计净收益至少 50%，新增交易去最佳仍盈利且两个入场年份为正。

## 分仓与证据

只改变延迟回踩路径。Probe 首仓 10%；Support 要求平高开；Scale 允许 10%+10%。第二轮按前日相对强度为正、收盘处于日内上四分之一、下行波动占比不足一半分别确定 15% 或 5% 首仓。补仓最多至 20%，独立收费。开盘及原挂单不变。日线穿价不代表分钟成交。

补仓需在真实接收时间下重建首次穿价、可参与量、缩量回踩后放量、资金回流、连续两分钟站稳各自分时均价，并在确认后的独立分钟满足限价与参与率。事件分支缺乏完整盘前时间戳，未声称独立收益。全历史普通账户 9 个延迟订单日均无真实观察带，按日期请求均错返 12 月 29 日。补仓 0；结果仅反映首仓大小和开盘过滤，不验证资金回流有效性。

相对 holdQueue，10% 试探全历史去最佳 +84.50 元、双倍 -360.51 元；相对 holdCarryFlow 滚动两年没有独立新增，不能将缩仓算作额外交易。后续需积累新增标的实时证据，不能从单笔赢家倒推规则。

12 月 7 至 21 日 275 个公告候选，265 个核验通过；12 月 21 日单独复用收盘补库校验，17/18。资金均错返 12-29，不采用。累计 962 条公告记录，198 条有具体时间，非全网首发证明。12-29 盘中 34 只匹配 1970 点，不纳入历史收益。

## 回测

all 全历史；test 2025 起；trailing 滚动两年；stress 双倍滑点。不同窗口不能累加。

### 固定试探

窗口|账户|净收益%|胜率%|买入日|成交|回撤%
---|---|---|---|---|---|---
all|holdQueue|77.183|73.626|229|364|-15.088
all|holdCarryFlow|78.475|73.387|237|372|-14.315
all|holdProbe|78.149|73.387|237|372|-14.655
all|holdSupport|76.922|73.425|230|365|-15.068
all|holdScale|78.149|73.387|237|372|-14.655
stress|holdQueue|57.777|73.52|206|321|-14.51
stress|holdCarryFlow|58.562|73.089|212|327|-13.823
stress|holdProbe|57.994|73.089|212|327|-14.103
stress|holdSupport|57.754|73.292|207|322|-14.211
stress|holdScale|57.994|73.089|212|327|-14.103
test|holdQueue|40.248|82.955|56|88|-2.152
test|holdCarryFlow|41.093|82.418|59|91|-2.139
test|holdProbe|40.628|82.418|59|91|-2.146
test|holdSupport|40.248|82.955|56|88|-2.152
test|holdScale|40.628|82.418|59|91|-2.146
teststress|holdQueue|39.359|82.716|52|81|-2.343
teststress|holdCarryFlow|39.976|82.143|55|84|-2.332
teststress|holdProbe|39.621|82.143|55|84|-2.338
teststress|holdSupport|39.359|82.716|52|81|-2.343
teststress|holdScale|39.621|82.143|55|84|-2.338
trailing|holdQueue|40.639|83.146|57|89|-2.146
trailing|holdCarryFlow|41.83|82.609|60|92|-2.317
trailing|holdProbe|40.769|82.609|60|92|-2.143
trailing|holdSupport|40.639|83.146|57|89|-2.146
trailing|holdScale|40.769|82.609|60|92|-2.143
trailingstress|holdQueue|39.621|82.927|53|82|-2.338
trailingstress|holdCarryFlow|40.366|82.353|56|85|-2.326
trailingstress|holdProbe|39.955|82.353|56|85|-2.332
trailingstress|holdSupport|39.621|82.927|53|82|-2.338
trailingstress|holdScale|39.955|82.353|56|85|-2.332

基准|窗口|策略|新增|移除|新增净利元|去最佳|账户差额去最佳|正年数|通过
---|---|---|---|---|---|---|---|---|---
holdQueue|all|holdProbe|8|0|694.74|84.5|355.99|3|False
holdQueue|all|holdSupport|1|0|-441.38|NA|NA|0|False
holdQueue|all|holdScale|8|0|694.74|84.5|355.99|3|False
holdQueue|stress|holdProbe|6|0|235.63|-360.51|-379.05|2|False
holdQueue|stress|holdSupport|1|0|-452.84|NA|NA|0|False
holdQueue|stress|holdScale|6|0|235.63|-360.51|-379.05|2|False
holdQueue|test|holdProbe|3|0|327.73|101.15|153.28|2|False
holdQueue|test|holdSupport|0|0|0.0|NA|NA|0|False
holdQueue|test|holdScale|3|0|327.73|101.15|153.28|2|False
holdQueue|teststress|holdProbe|3|0|301.64|85.2|45.26|2|False
holdQueue|teststress|holdSupport|0|0|0.0|NA|NA|0|False
holdQueue|teststress|holdScale|3|0|301.64|85.2|45.26|2|False
holdQueue|trailing|holdProbe|3|0|327.73|101.15|-96.6|2|False
holdQueue|trailing|holdSupport|0|0|0.0|NA|NA|0|False
holdQueue|trailing|holdScale|3|0|327.73|101.15|-96.6|2|False
holdQueue|trailingstress|holdProbe|3|0|301.64|85.2|118.15|2|False
holdQueue|trailingstress|holdSupport|0|0|0.0|NA|NA|0|False
holdQueue|trailingstress|holdScale|3|0|301.64|85.2|118.15|2|False
holdCarryFlow|all|holdProbe|0|0|0.0|NA|NA|0|False
holdCarryFlow|all|holdSupport|0|7|0.0|NA|NA|0|False
holdCarryFlow|all|holdScale|0|0|0.0|NA|NA|0|False
holdCarryFlow|stress|holdProbe|0|0|0.0|NA|NA|0|False
holdCarryFlow|stress|holdSupport|0|5|0.0|NA|NA|0|False
holdCarryFlow|stress|holdScale|0|0|0.0|NA|NA|0|False
holdCarryFlow|test|holdProbe|0|0|0.0|NA|NA|0|False
holdCarryFlow|test|holdSupport|0|3|0.0|NA|NA|0|False
holdCarryFlow|test|holdScale|0|0|0.0|NA|NA|0|False
holdCarryFlow|teststress|holdProbe|0|0|0.0|NA|NA|0|False
holdCarryFlow|teststress|holdSupport|0|3|0.0|NA|NA|0|False
holdCarryFlow|teststress|holdScale|0|0|0.0|NA|NA|0|False
holdCarryFlow|trailing|holdProbe|0|0|0.0|NA|NA|0|False
holdCarryFlow|trailing|holdSupport|0|3|0.0|NA|NA|0|False
holdCarryFlow|trailing|holdScale|0|0|0.0|NA|NA|0|False
holdCarryFlow|trailingstress|holdProbe|0|0|0.0|NA|NA|0|False
holdCarryFlow|trailingstress|holdSupport|0|3|0.0|NA|NA|0|False
holdCarryFlow|trailingstress|holdScale|0|0|0.0|NA|NA|0|False

### 强弱分仓

窗口|账户|净收益%|胜率%|买入日|成交|回撤%
---|---|---|---|---|---|---
all|holdQueue|77.183|73.626|229|364|-15.088
all|holdCarryFlow|78.475|73.387|237|372|-14.315
all|holdRelativeProbe|77.293|73.243|235|370|-14.891
all|holdCloseProbe|78.319|73.387|237|372|-14.488
all|holdRiskProbe|77.409|73.243|235|370|-14.887
stress|holdQueue|57.777|73.52|206|321|-14.51
stress|holdCarryFlow|58.562|73.089|212|327|-13.823
stress|holdRelativeProbe|57.975|73.089|212|327|-14.04
stress|holdCloseProbe|58.382|73.089|212|327|-13.986
stress|holdRiskProbe|58.373|73.089|212|327|-14.035
test|holdQueue|40.248|82.955|56|88|-2.152
test|holdCarryFlow|41.093|82.418|59|91|-2.139
test|holdRelativeProbe|40.807|82.418|59|91|-2.143
test|holdCloseProbe|40.865|82.418|59|91|-2.142
test|holdRiskProbe|40.865|82.418|59|91|-2.142
teststress|holdQueue|39.359|82.716|52|81|-2.343
teststress|holdCarryFlow|39.976|82.143|55|84|-2.332
teststress|holdRelativeProbe|39.804|82.143|55|84|-2.335
teststress|holdCloseProbe|39.886|82.143|55|84|-2.333
teststress|holdRiskProbe|39.886|82.143|55|84|-2.333
trailing|holdQueue|40.639|83.146|57|89|-2.146
trailing|holdCarryFlow|41.83|82.609|60|92|-2.317
trailing|holdRelativeProbe|41.584|82.609|60|92|-2.176
trailing|holdCloseProbe|41.753|82.609|60|92|-2.262
trailing|holdRiskProbe|41.753|82.609|60|92|-2.262
trailingstress|holdQueue|39.621|82.927|53|82|-2.338
trailingstress|holdCarryFlow|40.366|82.353|56|85|-2.326
trailingstress|holdRelativeProbe|40.132|82.353|56|85|-2.329
trailingstress|holdCloseProbe|40.273|82.353|56|85|-2.327
trailingstress|holdRiskProbe|40.273|82.353|56|85|-2.327

基准|窗口|策略|新增|移除|新增净利元|去最佳|账户差额去最佳|正年数|通过
---|---|---|---|---|---|---|---|---|---
holdQueue|all|holdRelativeProbe|6|0|-61.48|-408.69|-236.89|2|False
holdQueue|all|holdCloseProbe|8|0|864.63|-27.4|244.09|3|False
holdQueue|all|holdRiskProbe|6|0|54.7|-292.51|-120.71|2|False
holdQueue|stress|holdRelativeProbe|6|0|-211.89|-495.9|-85.16|2|False
holdQueue|stress|holdCloseProbe|6|0|386.88|-484.65|-266.15|2|False
holdQueue|stress|holdRiskProbe|6|0|-75.07|-359.07|312.75|2|False
holdQueue|test|holdRelativeProbe|3|0|506.6|161.73|213.85|2|False
holdQueue|test|holdCloseProbe|3|0|564.56|219.69|271.82|2|False
holdQueue|test|holdRiskProbe|3|0|564.56|219.69|271.82|2|False
holdQueue|teststress|holdRelativeProbe|3|0|463.97|134.32|114.76|2|False
holdQueue|teststress|holdCloseProbe|3|0|533.74|204.09|197.1|2|False
holdQueue|teststress|holdRiskProbe|3|0|533.74|204.09|197.1|2|False
holdQueue|trailing|holdRelativeProbe|3|0|506.6|161.73|600.15|2|False
holdQueue|trailing|holdCloseProbe|3|0|564.56|219.69|769.04|2|False
holdQueue|trailing|holdRiskProbe|3|0|564.56|219.69|769.04|2|False
holdQueue|trailingstress|holdRelativeProbe|3|0|463.97|134.32|181.43|2|False
holdQueue|trailingstress|holdCloseProbe|3|0|533.74|204.09|322.48|2|False
holdQueue|trailingstress|holdRiskProbe|3|0|533.74|204.09|322.48|2|False
holdCarryFlow|all|holdRelativeProbe|0|2|0.0|NA|NA|0|False
holdCarryFlow|all|holdCloseProbe|0|0|0.0|NA|NA|0|False
holdCarryFlow|all|holdRiskProbe|0|2|0.0|NA|NA|0|False
holdCarryFlow|stress|holdRelativeProbe|0|0|0.0|NA|NA|0|False
holdCarryFlow|stress|holdCloseProbe|0|0|0.0|NA|NA|0|False
holdCarryFlow|stress|holdRiskProbe|0|0|0.0|NA|NA|0|False
holdCarryFlow|test|holdRelativeProbe|0|0|0.0|NA|NA|0|False
holdCarryFlow|test|holdCloseProbe|0|0|0.0|NA|NA|0|False
holdCarryFlow|test|holdRiskProbe|0|0|0.0|NA|NA|0|False
holdCarryFlow|teststress|holdRelativeProbe|0|0|0.0|NA|NA|0|False
holdCarryFlow|teststress|holdCloseProbe|0|0|0.0|NA|NA|0|False
holdCarryFlow|teststress|holdRiskProbe|0|0|0.0|NA|NA|0|False
holdCarryFlow|trailing|holdRelativeProbe|0|0|0.0|NA|NA|0|False
holdCarryFlow|trailing|holdCloseProbe|0|0|0.0|NA|NA|0|False
holdCarryFlow|trailing|holdRiskProbe|0|0|0.0|NA|NA|0|False
holdCarryFlow|trailingstress|holdRelativeProbe|0|0|0.0|NA|NA|0|False
holdCarryFlow|trailingstress|holdCloseProbe|0|0|0.0|NA|NA|0|False
holdCarryFlow|trailingstress|holdRiskProbe|0|0|0.0|NA|NA|0|False

