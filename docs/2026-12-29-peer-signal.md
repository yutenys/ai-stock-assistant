# holdCarryFlow 选股信号复核

研究截止 2026-12-28，近两年已用于策略开发。固定仓位、退出规则及新增回踩单的 1% 折价。原信号优先，仅空缺时使用新名单。六组日线规则均未达标，不替换正式推荐。两个分钟对照均无新增可验证订单，账户统计与 holdCarryFlow 一致，不能由此推断分钟策略收益。

## 规则与复现

1. scripts/short_frontier.py --peer-signal → cache/dip-studies/short-20261229T023606.667209Z。行业和个股滞后资金为正；排除自身后至少五个有资金数据的同行，过半净流入且合计为正。行业上涨比例过半，个股缩量回踩至少 1%，收于日均价之上且收盘位置至少 65%。Peers 为基础，Lead 增加月度相对强势与日内收阳，Rotation 要求同行业资金由非正转正。
2. --floor-signal → cache/dip-studies/short-20261229T023923.628687Z。加入守住复权前低、收复前收、日内走强和相对量能收缩。Floor 为基础，Persist 要求行业持续净流入，Turn 要求个股由非正转正。两轮 holdMinute 额外要求匹配冻结的盘前事件、真实分钟回流、回踩后放量和均价持续承接及后续穿价，不拿日线模拟冒充。
3. scripts/audit_resting_fills.py 对两目录分别用 holdCarryFlow、holdQueue 复核。每窗须收益≥50%且不低于对照，胜率≥70%且不降，买入日及笔数不减，回撤不增，至少两个新增盈利年份且剔除最佳新增后仍盈利。去最佳是归因，不是删单重跑。
4. scripts/audit_peer_minutes.py <目录> 按原挂价复核新增股票日，保存 minute-price-audit.json；时间为午夜起分钟数。只判断价格，不能证明实际成交。002648 在 2026-11-04 的 13:25 连续站稳，13:27 普通滑点仍可穿价，双倍不行。300657 在 11-12 的 14:26 确认，最后穿价已是 14:07。没有分时记录的窗口保留未知。

## 主要发现

近两年相对 holdCarryFlow，Peers 新增 31 笔平均买入日 -0.350%、隔夜 -0.304%、开盘后 +0.002%。第二轮 Turn 增加 10 笔净利仅 9.68 元，去最佳 -458.89 元；全历史去最佳 -4387.95 元，双倍 -4650.77 元。行业资金扩散不能单独确认次日承接。两个事件对照都缺有效历史盘前终版。

10 月 27 至 30 日新增 89 个候选，88 个分钟 OHLC 与股数通过核验，错返 12 月 29 日的 89 个资金响应全部拒收。公告累计 1067 条，209 条具备非零点公告时间，不能证明全网首发。12 月 29 日盘中 2380 个匹配点，不入历史回放。两轮研究仍需真实前向样本。

## 同业资金扩散

all 2015 起；test 2025 起；trailing 滚动两年；stress 双倍滑点。

窗口|策略|累计净收益%|胜率%|买入日|笔数|最大回撤%
---|---|---|---|---|---|---
all|holdQueue|77.183|73.626|229|364|-15.088
all|holdCarryFlow|78.475|73.387|237|372|-14.315
all|holdPeers|70.974|71.154|281|416|-14.64
all|holdLead|73.947|72.362|263|398|-14.636
all|holdRotation|72.742|72.123|256|391|-14.623
stress|holdQueue|57.777|73.52|206|321|-14.51
stress|holdCarryFlow|58.562|73.089|212|327|-13.823
stress|holdPeers|51.972|71.667|245|360|-14.034
stress|holdLead|55.005|72.493|234|349|-14.073
stress|holdRotation|55.393|72.434|226|341|-14.287
test|holdQueue|40.248|82.955|56|88|-2.152
test|holdCarryFlow|41.093|82.418|59|91|-2.139
test|holdPeers|36.07|74.79|87|119|-3.013
test|holdLead|38.512|78.899|77|109|-2.57
test|holdRotation|39.074|78.846|72|104|-2.978
teststress|holdQueue|39.359|82.716|52|81|-2.343
teststress|holdCarryFlow|39.976|82.143|55|84|-2.332
teststress|holdPeers|30.411|73.214|83|112|-4.625
teststress|holdLead|35.794|77.885|75|104|-2.88
teststress|holdRotation|38.19|79.167|67|96|-2.464
trailing|holdQueue|40.639|83.146|57|89|-2.146
trailing|holdCarryFlow|41.83|82.609|60|92|-2.317
trailing|holdPeers|36.425|75.0|88|120|-3.003
trailing|holdLead|38.748|79.091|78|110|-2.562
trailing|holdRotation|39.383|79.048|73|105|-2.969
trailingstress|holdQueue|39.621|82.927|53|82|-2.338
trailingstress|holdCarryFlow|40.366|82.353|56|85|-2.326
trailingstress|holdPeers|30.808|73.451|84|113|-4.611
trailingstress|holdLead|36.359|78.095|76|105|-2.87
trailingstress|holdRotation|38.518|79.381|68|97|-2.457

基准|窗口|策略|新增|移除|新增净利元|去最佳|账户差额去最佳|正年数|通过
---|---|---|---|---|---|---|---|---|---
holdQueue|all|holdPeers|53|1|-4511.93|-6063.94|-7760.59|1|False
holdQueue|all|holdLead|34|0|-3189.7|-4765.58|-4811.46|2|False
holdQueue|all|holdRotation|28|1|-3774.64|-5001.34|-5667.49|1|False
holdQueue|stress|holdPeers|41|1|-4859.45|-6335.7|-7362.16|2|False
holdQueue|stress|holdLead|28|0|-2631.55|-4107.8|-4247.29|2|False
holdQueue|stress|holdRotation|20|0|-2869.7|-4013.73|-3527.16|1|False
holdQueue|test|holdPeers|32|1|-3534.03|-4153.66|-4797.72|0|False
holdQueue|test|holdLead|21|0|-1717.1|-2336.74|-2355.57|0|False
holdQueue|test|holdRotation|17|1|-808.68|-1272.44|-1637.86|1|False
holdQueue|teststress|holdPeers|31|0|-5645.32|-6167.72|-9470.95|0|False
holdQueue|teststress|holdLead|23|0|-3021.93|-3544.32|-4087.22|0|False
holdQueue|teststress|holdRotation|15|0|-1160.16|-1604.03|-1613.29|0|False
holdQueue|trailing|holdPeers|32|1|-3519.52|-4139.16|-4833.73|0|False
holdQueue|trailing|holdLead|21|0|-1840.23|-2459.87|-2510.53|0|False
holdQueue|trailing|holdRotation|17|1|-835.06|-1298.82|-1719.54|1|False
holdQueue|trailingstress|holdPeers|31|0|-5645.32|-6167.72|-9334.67|0|False
holdQueue|trailingstress|holdLead|23|0|-3021.93|-3544.32|-3783.67|0|False
holdQueue|trailingstress|holdRotation|15|0|-1160.16|-1604.03|-1546.8|0|False
holdCarryFlow|all|holdPeers|50|6|-3762.37|-5314.38|-9053.13|1|False
holdCarryFlow|all|holdLead|29|3|-2710.6|-4286.48|-6104.01|2|False
holdCarryFlow|all|holdRotation|21|2|-5034.49|-5998.14|-6697.0|1|False
holdCarryFlow|stress|holdPeers|38|4|-4037.98|-5514.24|-8147.48|2|False
holdCarryFlow|stress|holdLead|23|1|-1989.58|-3465.83|-5032.61|3|False
holdCarryFlow|stress|holdRotation|15|1|-3543.25|-4374.78|-3999.98|1|False
holdCarryFlow|test|holdPeers|31|3|-3997.12|-4616.75|-5642.14|0|False
holdCarryFlow|test|holdLead|18|0|-2406.04|-3025.67|-3199.99|0|False
holdCarryFlow|test|holdRotation|15|2|-1618.98|-2082.74|-2482.28|0|False
holdCarryFlow|teststress|holdPeers|30|2|-6088.13|-6610.52|-10087.95|0|False
holdCarryFlow|teststress|holdLead|20|0|-3645.92|-4168.31|-4704.21|0|False
holdCarryFlow|teststress|holdRotation|13|1|-1927.96|-2371.83|-2230.29|0|False
holdCarryFlow|trailing|holdPeers|31|3|-3982.61|-4602.25|-6024.36|0|False
holdCarryFlow|trailing|holdLead|18|0|-2529.16|-3148.8|-3701.15|0|False
holdCarryFlow|trailing|holdRotation|15|2|-1645.36|-2109.12|-2910.17|0|False
holdCarryFlow|trailingstress|holdPeers|30|2|-6088.13|-6610.52|-10079.56|0|False
holdCarryFlow|trailingstress|holdLead|20|0|-3645.92|-4168.31|-4528.57|0|False
holdCarryFlow|trailingstress|holdRotation|13|1|-1927.96|-2371.83|-2291.7|0|False

## 缩量承接

all 2015 起；test 2025 起；trailing 滚动两年；stress 双倍滑点。

窗口|策略|累计净收益%|胜率%|买入日|笔数|最大回撤%
---|---|---|---|---|---|---
all|holdQueue|77.183|73.626|229|364|-15.088
all|holdCarryFlow|78.475|73.387|237|372|-14.315
all|holdFloor|75.867|71.788|262|397|-15.128
all|holdPersist|76.825|72.823|244|379|-14.265
all|holdTurn|72.238|72.487|243|378|-16.419
stress|holdQueue|57.777|73.52|206|321|-14.51
stress|holdCarryFlow|58.562|73.089|212|327|-13.823
stress|holdFloor|56.185|71.633|234|349|-14.441
stress|holdPersist|58.43|72.59|217|332|-13.823
stress|holdTurn|54.212|72.072|218|333|-15.304
test|holdQueue|40.248|82.955|56|88|-2.152
test|holdCarryFlow|41.093|82.418|59|91|-2.139
test|holdFloor|40.406|78.899|77|109|-2.379
test|holdPersist|39.515|79.381|65|97|-2.164
test|holdTurn|41.018|81.188|69|101|-2.492
teststress|holdQueue|39.359|82.716|52|81|-2.343
teststress|holdCarryFlow|39.976|82.143|55|84|-2.332
teststress|holdFloor|37.935|76.923|75|104|-2.414
teststress|holdPersist|38.221|77.174|63|92|-2.384
teststress|holdTurn|39.9|79.167|67|96|-2.347
trailing|holdQueue|40.639|83.146|57|89|-2.146
trailing|holdCarryFlow|41.83|82.609|60|92|-2.317
trailing|holdFloor|40.797|79.091|78|110|-2.372
trailing|holdPersist|39.854|79.592|66|98|-2.158
trailing|holdTurn|41.447|81.373|70|102|-2.485
trailingstress|holdQueue|39.621|82.927|53|82|-2.338
trailingstress|holdCarryFlow|40.366|82.353|56|85|-2.326
trailingstress|holdFloor|38.284|77.143|76|105|-2.407
trailingstress|holdPersist|38.533|77.419|64|93|-2.359
trailingstress|holdTurn|40.175|79.381|68|97|-2.342

基准|窗口|策略|新增|移除|新增净利元|去最佳|账户差额去最佳|正年数|通过
---|---|---|---|---|---|---|---|---|---
holdQueue|all|holdFloor|33|0|-1661.9|-3213.91|-2867.39|2|False
holdQueue|all|holdPersist|15|0|-452.38|-1679.07|-1584.78|2|False
holdQueue|all|holdTurn|16|2|-4120.69|-5084.34|-5908.27|0|False
holdQueue|stress|holdFloor|28|0|-1905.94|-3382.19|-3068.01|1|False
holdQueue|stress|holdPersist|11|0|405.91|-792.59|-545.15|2|False
holdQueue|stress|holdTurn|15|2|-3492.79|-4636.82|-4789.56|1|False
holdQueue|test|holdFloor|21|0|192.58|-340.88|-375.79|1|False
holdQueue|test|holdPersist|9|0|-697.15|-1160.24|-1195.99|0|False
holdQueue|test|holdTurn|13|0|703.95|235.39|301.64|1|False
holdQueue|teststress|holdFloor|23|0|-1353.09|-1861.47|-1932.32|0|False
holdQueue|teststress|holdPersist|11|0|-1073.23|-1516.04|-1580.89|0|False
holdQueue|teststress|holdTurn|15|0|533.18|89.32|96.99|1|False
holdQueue|trailing|holdFloor|21|0|227.7|-305.76|-375.78|1|False
holdQueue|trailing|holdPersist|9|0|-697.15|-1160.24|-1248.12|0|False
holdQueue|trailing|holdTurn|13|0|692.22|223.66|339.5|1|False
holdQueue|trailingstress|holdFloor|23|0|-1353.09|-1861.47|-1844.77|0|False
holdQueue|trailingstress|holdPersist|11|0|-1073.23|-1516.04|-1531.0|0|False
holdQueue|trailingstress|holdTurn|15|0|536.29|92.42|110.64|1|False
holdCarryFlow|all|holdFloor|28|3|-1186.66|-2738.67|-4159.94|2|False
holdCarryFlow|all|holdPersist|7|0|-1550.29|-2376.46|-2476.81|1|False
holdCarryFlow|all|holdTurn|12|6|-3424.3|-4387.95|-7200.82|0|False
holdCarryFlow|stress|holdFloor|23|1|-1268.95|-2745.2|-3853.33|1|False
holdCarryFlow|stress|holdPersist|5|0|-157.69|-956.3|-930.57|1|False
holdCarryFlow|stress|holdTurn|10|3|-3819.25|-4650.77|-5262.38|0|False
holdCarryFlow|test|holdFloor|18|0|-489.96|-1023.42|-1220.2|1|False
holdCarryFlow|test|holdPersist|6|0|-1379.69|-1685.97|-1883.59|0|False
holdCarryFlow|test|holdTurn|10|0|21.41|-447.15|-542.78|1|False
holdCarryFlow|teststress|holdFloor|20|0|-1977.08|-2485.46|-2549.32|0|False
holdCarryFlow|teststress|holdPersist|8|0|-1697.22|-1981.81|-2039.67|0|False
holdCarryFlow|teststress|holdTurn|12|0|-90.81|-534.67|-520.01|1|False
holdCarryFlow|trailing|holdFloor|18|0|-454.84|-988.3|-1566.4|1|False
holdCarryFlow|trailing|holdPersist|6|0|-1379.69|-1685.97|-2281.93|0|False
holdCarryFlow|trailing|holdTurn|10|0|9.68|-458.89|-851.12|1|False
holdCarryFlow|trailingstress|holdFloor|20|0|-1977.08|-2485.46|-2589.66|0|False
holdCarryFlow|trailingstress|holdPersist|8|0|-1697.22|-1981.81|-2117.68|0|False
holdCarryFlow|trailingstress|holdTurn|12|0|-87.7|-531.57|-634.26|1|False

