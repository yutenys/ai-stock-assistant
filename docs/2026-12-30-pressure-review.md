# T+1 方向复核：先验证收益来源，再决定是否扩池

截至 2026-12-29，八组均未通过。保留正式策略。全期从 2015 年起，test 从 2025 年起，trailing 为滚动两年；stress 为双倍滑点独立账户。反复比较过的历史不能当作盲测。下列为模拟，不是实盘或盈利预测。

## 方向判断

- Carry 滚动两年 92 笔，37 笔买入日收亏。按成本归因，这 37 笔平均买入日 -2.121%、持有到次日开盘 +0.892%、之后 +1.156%，合计 -0.074%。不能用事后看到收盘走弱来删除当日成交，也不能假定次日开盘卖必然减少亏损。
- 市场宽度下降且不足四分之一上涨时次日开盘退出（wideMarket），全期收益 89.946%，回撤 11.120%，但相对 Wide，主要改善在 2015、2022，滚动两年反而少 4.235 个百分点。wideSector 要求同行上涨不足三成且前一日行业净出；wideSupply 要求放量、低于日均价且收在振幅底部四分之一。均只在买入收盘后改变退出规则。
- wideRecovery 仅在卖压与市场或行业风险同时满足时开盘退出；浮亏但无上述卖压且同行多数上涨时改用 0.5% 止盈。滚动双滑点胜率提高，最大回撤仍 2.343%，超过 Carry 的 2.326%。不能只看胜率。
- wideCrash 再要求至少 20% 的有效股票跌幅达 5%；wideRepair 另加弱股修复，wideRelief 对强收盘设至少 2% 止盈，nearRepair 将修复规则用于近支撑候选。都没有稳定解决两年收益不足。
- 相对 Carry，全期新增交易去最大盈利后，wideSupply 普通 +214.20 元、双滑点 +177.90 元。但各只有 2015-07-08 的 600674、2026-09-08 的 603806 两笔。后者已有于 Wide，前者是账户退出变化导致多出来的交易。相对 Wide 去最佳均无剩余。nearRepair 各新增 19/12 笔，去最佳 -2406.16/-688.52 元。

## 公告是否值得扩池

80 个交易日的双源时间匹配样本。取首次可匹配隔夜窗口，剔除同股同日多条歧义 8 条，账户规则未成交 8 条。每条独立初始化 10 万、20% 上限，按事后可见日线模拟开盘买、下一个可卖日开盘退出，双边费用与滑点沿用 cycle_account。不是等额可同时执行的组合，也不是有分钟承接确认的实盘成交。范围限 2026-09 至 12 月、行情截止 12-29，不能外推全年。时间是双源均已显示的上界，未证实首发。

事件|笔数|日期数|普通均值%|双滑点均值%|双滑点中位数%|双滑点去最佳均值%|双滑点按日等权较上证百分点
---|---:|---:|---:|---:|---:|---:|---:
回购方案|78|40|-0.067|-0.267|-0.502|-0.546|-0.198
增持计划|30|26|-0.695|-0.894|-0.620|-1.295|-1.109
首次回购|103|55|0.236|0.036|-0.181|-0.163|-0.409

超额按相同入场、退出开盘区间减上证指数，先同日平均再按日平均。上证不是行业或风格匹配基准。盘前事件仅适合继续观察；下一步优先做同日、同业、相似流动性的对照验证，而非扩事件数。12-30 两轮各 31 只实采后，独立前向档案 11946 个去重分钟量价点；严格承接没有可验证新增订单。补核 2024-08 共 187 条，17 条有非零点时间，不替代首发。

## 六窗口

模型|窗口|净收益%|胜率%|买入日|笔数|最大回撤%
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
wideMarket|all|89.946|70.106|244|378|-11.12
wideMarket|stress|65.252|70.03|222|337|-12.309
wideMarket|test|37.432|79.348|60|92|-2.173
wideMarket|teststress|36.732|80|56|85|-2.386
wideMarket|trailing|37.787|79.57|61|93|-2.167
wideMarket|trailingstress|37.091|80.233|57|86|-2.359
wideSector|all|73.628|71.85|238|373|-13.634
wideSector|stress|53.532|70.642|212|327|-14.327
wideSector|test|38.16|78.261|60|92|-2.157
wideSector|teststress|37.143|76.471|56|85|-2.351
wideSector|trailing|38.557|78.495|61|93|-2.15
wideSector|trailingstress|37.452|76.744|57|86|-2.345
wideSupply|all|78.724|72.995|238|374|-15.38
wideSupply|stress|60.089|72.948|213|329|-14.794
wideSupply|test|40.737|80.435|60|92|-2.146
wideSupply|teststress|39.691|80|56|85|-2.34
wideSupply|trailing|41.478|80.645|61|93|-2.14
wideSupply|trailingstress|40.019|80.233|57|86|-2.334
wideRecovery|all|78.144|73.727|238|373|-15.178
wideRecovery|stress|59.088|73.78|213|328|-14.703
wideRecovery|test|41.674|83.696|60|92|-2.177
wideRecovery|teststress|40.278|83.529|56|85|-2.33
wideRecovery|trailing|42.065|83.871|61|93|-2.316
wideRecovery|trailingstress|40.647|83.721|57|86|-2.343
wideCrash|all|84.243|72.46|239|374|-14.184
wideCrash|stress|63.849|71.646|213|328|-13.404
wideCrash|test|39.341|82.609|60|92|-2.141
wideCrash|teststress|38.392|82.353|56|85|-2.335
wideCrash|trailing|40.205|82.796|61|93|-2.262
wideCrash|trailingstress|38.738|82.558|57|86|-2.328
wideRepair|all|83.316|72.727|239|374|-14.184
wideRepair|stress|63.136|71.951|213|328|-13.404
wideRepair|test|39.305|83.696|60|92|-2.142
wideRepair|teststress|38.404|83.529|56|85|-2.334
wideRepair|trailing|40.169|83.871|61|93|-2.263
wideRepair|trailingstress|38.75|83.721|57|86|-2.328
wideRelief|all|72.462|70.442|227|362|-16.265
wideRelief|stress|57.567|70.427|213|328|-14.435
wideRelief|test|38.59|81.522|60|92|-2.155
wideRelief|teststress|37.881|81.176|56|85|-2.346
wideRelief|trailing|38.995|81.72|61|93|-2.148
wideRelief|trailingstress|38.182|81.395|57|86|-2.34
nearRepair|all|81.127|72.123|256|391|-14.374
nearRepair|stress|62.268|71.091|224|339|-13.643
nearRepair|test|38.482|81.553|71|103|-2.151
nearRepair|teststress|36.975|80.208|67|96|-2.355
nearRepair|trailing|36.916|80.952|73|105|-2.632
nearRepair|trailingstress|35.339|79.592|69|98|-2.402

## 复核

- python scripts/short_frontier.py --pressure：cache/dip-studies/short-20261230T021703.660759Z
- python scripts/short_frontier.py --dislocation：cache/dip-studies/short-20261230T022007.238248Z
- python scripts/audit_resting_fills.py <目录> holdCarryFlow，另用 holdResistWide
- python -X utf8 scripts/release_edge.py cache/overnight-history/release-pairs-1798596743278.json；逐笔输出同路径 .edge.json
- 研究参考：[A 股 T+1 与隔夜收益](https://www.sciencedirect.com/science/article/pii/S1386418120300033)、[流动性与短期反转](https://www.nber.org/papers/w30917)、[恐慌期动量风险](https://www.nber.org/papers/w20439)、[回测过拟合](https://www.davidhbailey.com/dhbpapers/backtest-prob.pdf)。论文用于提出检验假设，不为本项目的阈值或预期收益背书。
