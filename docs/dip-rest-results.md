# 第 3 轮：支撑位日内挂单

成本支撑单独保留委托时滚动双倍 71 日、105 笔，胜率 62.857%，新增交易平均 −0.65815%。叠加前日资金确认及动态止盈后 31 日、51 笔，胜率 76.471%，单笔均值 1.41894%，盈亏比 0.84651，均不够。不能从新增交易平均为正推出账户收益改善。

[本轮预锁](dip-rest-lock.md) · [统一验收及费用](dip-bridge-lock.md)

已核对 66 个独立账户。实际成交笔数 / 不同买入日 / 准时净胜率% / 累计净收益% / 最大回撤%。双倍为每边 20bp，普通 10bp，另扣模型费用。近两段重叠、非盲测。

策略|全期|全期双倍|2025起|2025起双倍|滚动两年|滚动双倍
---|---|---|---|---|---|---
1-dipControlWide|283/167/71.378/53.725/-14.423|254/155/70.472/40.179/-16.877|55/31/78.182/18.515/-2.445|50/29/78/16.359/-2.608|55/31/78.182/18.515/-2.445|50/29/78/16.359/-2.608
1-costRest|566/384/61.661/26.5/-17.276|527/365/60.531/5.396/-21.198|109/73/64.22/12.745/-4.611|103/69/63.107/7.248/-6.411|111/75/63.964/12.103/-4.665|105/71/62.857/6.392/-6.456
1-flowRest|289/173/70.934/51.47/-16.114|260/161/70/34.181/-18.917|55/32/76.364/15.973/-2.712|51/31/76.471/14.155/-3.021|55/32/76.364/15.973/-2.712|51/31/76.471/14.155/-3.021
1-costRestLift|565/384/61.593/26.78/-17.276|527/365/60.342/4.168/-21.965|109/73/64.22/12.745/-4.611|103/69/63.107/7.248/-6.411|111/75/63.964/12.103/-4.665|105/71/62.857/6.392/-6.456
1-flowRestLift|289/173/70.934/51.58/-16.114|260/161/70/34.295/-18.917|55/32/76.364/15.973/-2.712|51/31/76.471/14.155/-3.021|55/32/76.364/15.973/-2.712|51/31/76.471/14.155/-3.021
20-supportBrake|260/260/43.846/73.71/-20.453|260/260/42.692/63.44/-23.781|75/75/49.333/68.254/-15.676|75/75/46.667/64.839/-15.706|77/77/48.052/65.132/-15.657|77/77/45.455/63.562/-14.955
20-jointCut|260/260/43.462/79.288/-20.085|260/260/42.692/65.853/-22.193|75/75/48/69.483/-15.284|75/75/46.667/65.972/-15.317|77/77/46.753/66.15/-15.271|77/77/45.455/64.465/-14.563
20-conditionalCut|260/260/43.077/76.497/-21.92|260/260/42.308/64.59/-22.912|75/75/48/65.536/-15.245|75/75/46.667/64.393/-14.503|77/77/46.753/64.181/-14.492|77/77/45.455/61.952/-14.366
60-supportBrake|102/102/49.02/100.18/-26.921|102/102/49.02/97.504/-27.393|28/28/57.143/66.295/-8.944|28/28/57.143/65.19/-9.043|29/29/55.172/65.224/-9.002|29/29/55.172/64.118/-9.103
60-jointCut|102/102/49.02/102.178/-25.841|102/102/49.02/99.193/-25.983|28/28/57.143/66.68/-8.94|28/28/57.143/65.515/-9.038|29/29/55.172/65.521/-8.997|29/29/55.172/64.442/-9.098
60-conditionalCut|102/102/49.02/94.943/-25.25|102/102/49.02/89.422/-25|28/28/57.143/67.781/-8.94|28/28/57.143/66.719/-9.038|29/29/55.172/66.703/-8.997|29/29/55.172/65.53/-9.098

## 短线全部六窗归因

均值按已平仓交易等权（%）。盈亏比为平均盈利/平均亏损绝对值，不存在某侧时缺失。新增交易按代码与买入日相对 dipControlWide 对账，新增日按日期差集；未平仓及延期不计准时胜。

账户|已平|均值|盈亏比|新增笔|移除笔|新增均值|新增日|失去日|新增日均值|未过项
---|---|---|---|---|---|---|---|---|---|---
all-1-dipControlWide|283|0.91511|0.66631|0|0|缺|0|0|缺|无
stress-1-dipControlWide|254|0.80427|0.64129|0|0|缺|0|0|缺|net
test-1-dipControlWide|55|1.67068|0.90317|0|0|缺|0|0|缺|net
teststress-1-dipControlWide|50|1.64318|0.87243|0|0|缺|0|0|缺|net
trailing-1-dipControlWide|55|1.67068|0.90317|0|0|缺|0|0|缺|net
trailingstress-1-dipControlWide|50|1.64318|0.87243|0|0|缺|0|0|缺|net
all-1-costRest|566|0.28098|0.74731|300|17|-0.31745|221|4|-0.16045|net,closedMeanPct,winRate,addedTrades,addedDays
stress-1-costRest|527|0.10499|0.69796|289|16|-0.50086|214|4|-0.33689|net,closedMeanPct,winRate,addedTrades,addedDays
test-1-costRest|109|0.60928|0.88693|59|5|-0.32661|44|2|-0.15685|net,closedMeanPct,payoff,winRate,addedTrades,addedDays
teststress-1-costRest|103|0.406|0.79885|57|4|-0.62641|41|1|-0.3977|net,closedMeanPct,payoff,winRate,addedTrades,addedDays
trailing-1-costRest|111|0.57169|0.87018|61|5|-0.36411|46|2|-0.20376|net,closedMeanPct,payoff,winRate,addedTrades,addedDays
trailingstress-1-costRest|105|0.36836|0.78373|59|4|-0.65815|43|1|-0.44167|net,closedMeanPct,payoff,winRate,addedTrades,addedDays
all-1-flowRest|289|0.86776|0.66564|12|6|-0.23923|10|4|0.46802|closedMeanPct,payoff,addedTrades
stress-1-flowRest|260|0.70725|0.62674|11|5|-0.35075|9|3|0.4418|net,closedMeanPct,payoff,addedTrades
test-1-flowRest|55|1.47216|0.89151|3|3|0.23131|3|2|0.23131|net,closedMeanPct,payoff,entries
teststress-1-flowRest|51|1.41894|0.84651|3|2|0.13097|3|1|0.13097|net,closedMeanPct,payoff
trailing-1-flowRest|55|1.47216|0.89151|3|3|0.23131|3|2|0.23131|net,closedMeanPct,payoff,entries
trailingstress-1-flowRest|51|1.41894|0.84651|3|2|0.13097|3|1|0.13097|net,closedMeanPct,payoff
all-1-costRestLift|565|0.28609|0.75255|300|18|-0.33386|221|4|-0.17832|net,closedMeanPct,winRate,addedTrades,addedDays
stress-1-costRestLift|527|0.09642|0.69969|289|16|-0.518|214|4|-0.35553|net,closedMeanPct,winRate,addedTrades,addedDays
test-1-costRestLift|109|0.60928|0.88693|59|5|-0.32661|44|2|-0.15685|net,closedMeanPct,payoff,winRate,addedTrades,addedDays
teststress-1-costRestLift|103|0.406|0.79885|57|4|-0.62641|41|1|-0.3977|net,closedMeanPct,payoff,winRate,addedTrades,addedDays
trailing-1-costRestLift|111|0.57169|0.87018|61|5|-0.36411|46|2|-0.20376|net,closedMeanPct,payoff,winRate,addedTrades,addedDays
trailingstress-1-costRestLift|105|0.36836|0.78373|59|4|-0.65815|43|1|-0.44167|net,closedMeanPct,payoff,winRate,addedTrades,addedDays
all-1-flowRestLift|289|0.86945|0.66613|12|6|-0.23923|10|4|0.46802|closedMeanPct,payoff,addedTrades
stress-1-flowRestLift|260|0.7092|0.62729|11|5|-0.35075|9|3|0.4418|net,closedMeanPct,payoff,addedTrades
test-1-flowRestLift|55|1.47216|0.89151|3|3|0.23131|3|2|0.23131|net,closedMeanPct,payoff,entries
teststress-1-flowRestLift|51|1.41894|0.84651|3|2|0.13097|3|1|0.13097|net,closedMeanPct,payoff
trailing-1-flowRestLift|55|1.47216|0.89151|3|3|0.23131|3|2|0.23131|net,closedMeanPct,payoff,entries
trailingstress-1-flowRestLift|51|1.41894|0.84651|3|2|0.13097|3|1|0.13097|net,closedMeanPct,payoff

## 验收与后续

逐窗通过的新增规则：20-jointCut、60-jointCut、60-conditionalCut。

flowRestLift 滚动双倍相对开盘对照新增 3 笔（2025-06-23 002130 +1.25%、2026-03-25 300274 +1.22%、2026-09-01 600531 −2.07%），少了 2 笔（2026-03-23 300938 +2.28%、2026-11-23 000810 +7.90%）。同一候选池下挂单须预留仓位，旧开盘对照无此截断。差异不能全部归于选股。下一轮优先做相同预留规则的开盘对照，核算缺失成交的机会成本，禁止按事后盈亏选择保留委托。波段 conditionalCut 全期普通回撤较 supportBrake 扩大，失败；中长线相对 jointCut 只改善全期回撤，近期持平。

本地证据：`cache/dip-studies/rest-20261222T024659.564630Z/` 下 lock.json、results.json、comparison.csv、plans.csv、逐笔与逐日净值 CSV。复现：`python -B scripts/dip_study.py rest`，再用 `python -B tests/test_dip_study.py --verify 新轮目录`。未连接实盘。
