# T+1 持续观察与入场时序

截至 2026-12-28，研究对照，不晋级。历史开发样本已反复查看。scripts/short_frontier.py --watch-flow → cache/dip-studies/short-20261229T022228.498414Z。scripts/audit_resting_fills.py <目录> 分别用 holdQueue 和 holdRest 对账。前轮 cache/dip-studies/short-20261229T021920.719218Z 受公共候选排序器 4 只上限影响，保留为四只对照，当前仅在研究观察名单使用独立稳定排序。正式推荐未变。

- 持续记录前三（holdCarryFlow）：即使原策略已有候选，仍记录当天缩量收在均价上方、滞后个股行业净流入且行业过半上涨的观察标的；下日回踩至少 1%、缩量、收盘位于日内区间上部且高于均价才进入再下一日挂单。原交易优先。
- 前十（holdBroadFlow）只扩大观察池，不改仓位和挂价；再次资金同向（holdRenewFlow）要求回踩时再核验滞后资金。前十与前三本次账户结果相同。holdRenewBoth 再叠加隔夜事件、真实分钟资金、缩量回踩再放量、连续两分钟站稳均价及事后成交证据。2910 日内缺合格盘前终版，事件分支无可验证订单，结果与 holdRenewFlow 相同，不是事件收益。
- 每个窗口同时对两基准：收益≥50%且不降，胜率≥70%且不降，交易日和笔数不减，最大回撤不增，新增入场年中至少两年盈利且去最佳新增仍为正。无一策略全通过。

## 成交时序

相对 holdRest，滚动两年仅增加 2025-02-12 的 600577，模拟收益 +2.339%，普通滑点新增 463.09 元。历史分钟文件 cache/overnight-history/SH600551-SH600577.parquet 校验通过，241 行含竞价，成交 145771474 股，与日线一致。前收 7.15，99% 挂价向下取整 7.07。普通及双倍滑点下只有 09:31 和 09:32 穿价。09:31 收 7.05 低于均价约 7.076；09:32、09:33 才连续收 7.10 高于均价。确认后没有穿价，不能拿提前挂单的模拟收益证明真实资金回流模型；该日无真实分钟资金证据。本轮不按该股定制参数。

## 账户

all 2015 起，test 2025 起，trailing 滚动两年，stress 双倍滑点。

窗口|策略|净收益%|胜率%|买入日|笔数|最大回撤%
---|---|---|---|---|---|---
all|holdQueue|77.183|73.626|229|364|-15.088
all|holdRest|78.407|73.514|235|370|-14.277
all|holdCarryFlow|78.475|73.387|237|372|-14.315
all|holdBroadFlow|78.475|73.387|237|372|-14.315
all|holdRenewFlow|77.183|73.626|229|364|-15.088
stress|holdQueue|57.777|73.52|206|321|-14.51
stress|holdRest|58.506|73.231|210|325|-13.862
stress|holdCarryFlow|58.562|73.089|212|327|-13.823
stress|holdBroadFlow|58.562|73.089|212|327|-13.823
stress|holdRenewFlow|57.777|73.52|206|321|-14.51
test|holdQueue|40.248|82.955|56|88|-2.152
test|holdRest|40.468|82.222|58|90|-2.148
test|holdCarryFlow|41.093|82.418|59|91|-2.139
test|holdBroadFlow|41.093|82.418|59|91|-2.139
test|holdRenewFlow|40.248|82.955|56|88|-2.152
teststress|holdQueue|39.359|82.716|52|81|-2.343
teststress|holdRest|39.5|81.928|54|83|-2.34
teststress|holdCarryFlow|39.976|82.143|55|84|-2.332
teststress|holdBroadFlow|39.976|82.143|55|84|-2.332
teststress|holdRenewFlow|39.359|82.716|52|81|-2.343
trailing|holdQueue|40.639|83.146|57|89|-2.146
trailing|holdRest|40.894|82.418|59|91|-2.141
trailing|holdCarryFlow|41.83|82.609|60|92|-2.317
trailing|holdBroadFlow|41.83|82.609|60|92|-2.317
trailing|holdRenewFlow|40.639|83.146|57|89|-2.146
trailingstress|holdQueue|39.621|82.927|53|82|-2.338
trailingstress|holdRest|39.822|82.143|55|84|-2.334
trailingstress|holdCarryFlow|40.366|82.353|56|85|-2.326
trailingstress|holdBroadFlow|40.366|82.353|56|85|-2.326
trailingstress|holdRenewFlow|39.621|82.927|53|82|-2.338

## 增量归因（元）

基准|窗口|策略|新增|移除|新增净利|去最佳|账户差额去最佳|正年数|通过
---|---|---|---|---|---|---|---|---|---
holdQueue|all|holdCarryFlow|8|0|1091.52|-135.17|65.86|3|False
holdQueue|all|holdBroadFlow|8|0|1091.52|-135.17|65.86|3|False
holdQueue|all|holdRenewFlow|0|0|0.0|NA|NA|0|False
holdQueue|stress|holdCarryFlow|6|0|548.97|-649.53|-413.18|2|False
holdQueue|stress|holdBroadFlow|6|0|548.97|-649.53|-413.18|2|False
holdQueue|stress|holdRenewFlow|0|0|0.0|NA|NA|0|False
holdQueue|test|holdCarryFlow|3|0|682.54|219.45|381.33|2|False
holdQueue|test|holdBroadFlow|3|0|682.54|219.45|381.33|2|False
holdQueue|test|holdRenewFlow|0|0|0.0|NA|NA|0|False
holdQueue|teststress|holdCarryFlow|3|0|623.99|181.19|174.19|2|False
holdQueue|teststress|holdBroadFlow|3|0|623.99|181.19|174.19|2|False
holdQueue|teststress|holdRenewFlow|0|0|0.0|NA|NA|0|False
holdQueue|trailing|holdCarryFlow|3|0|682.54|219.45|727.54|2|False
holdQueue|trailing|holdBroadFlow|3|0|682.54|219.45|727.54|2|False
holdQueue|trailing|holdRenewFlow|0|0|0.0|NA|NA|0|False
holdQueue|trailingstress|holdCarryFlow|3|0|623.99|181.19|302.09|2|False
holdQueue|trailingstress|holdBroadFlow|3|0|623.99|181.19|302.09|2|False
holdQueue|trailingstress|holdRenewFlow|0|0|0.0|NA|NA|0|False
holdRest|all|holdCarryFlow|2|0|121.02|-96.28|-149.31|1|False
holdRest|all|holdBroadFlow|2|0|121.02|-96.28|-149.31|1|False
holdRest|all|holdRenewFlow|0|6|0.0|NA|NA|0|False
holdRest|stress|holdCarryFlow|2|0|56.26|-119.35|-119.35|1|False
holdRest|stress|holdBroadFlow|2|0|56.26|-119.35|-119.35|1|False
holdRest|stress|holdRenewFlow|0|4|0.0|NA|NA|0|False
holdRest|test|holdCarryFlow|1|0|463.09|NA|NA|1|False
holdRest|test|holdBroadFlow|1|0|463.09|NA|NA|1|False
holdRest|test|holdRenewFlow|0|2|0.0|NA|NA|0|False
holdRest|teststress|holdCarryFlow|1|0|442.8|NA|NA|1|False
holdRest|teststress|holdBroadFlow|1|0|442.8|NA|NA|1|False
holdRest|teststress|holdRenewFlow|0|2|0.0|NA|NA|0|False
holdRest|trailing|holdCarryFlow|1|0|463.09|NA|NA|1|False
holdRest|trailing|holdBroadFlow|1|0|463.09|NA|NA|1|False
holdRest|trailing|holdRenewFlow|0|2|0.0|NA|NA|0|False
holdRest|trailingstress|holdCarryFlow|1|0|442.8|NA|NA|1|False
holdRest|trailingstress|holdBroadFlow|1|0|442.8|NA|NA|1|False
holdRest|trailingstress|holdRenewFlow|0|2|0.0|NA|NA|0|False

去最佳仅做归因，NA 为不足两笔。相对 holdQueue 滚动普通去最佳 219.45，双倍 181.19；全历史分别为 -135.17、-649.53。相对 holdRest 近两年仅一笔，跨年独立性未证实。

## 数据补充

12 月 1 至 4 日 111 个候选，107 个分钟 OHLC 与股数一致，111 个资金请求错返 12 月 29 日未采用。巨潮累计 757 条，161 条具体非零点时间，不代表已证实全网首发。12 月 29 日盘中 34 只匹配 1734 个分钟点，非完整日，未纳入过往账户。
