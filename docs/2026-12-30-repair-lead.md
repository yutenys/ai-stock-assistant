# T+1：事件成交采样与普跌修复对照

不晋级。账户截至 2026-12-29。2015 起全期、固定 2025 起、滚动近两年均分别开普通和双滑点账户。近两年已多次查看，不能当作盲测。分钟和公告覆盖远短于日频账户。

## 成交证据

- 原程序在二次承接确认后移除股票，可能缺失验证后续穿价所需的分钟。改为保留四分钟、优先采集；其他五日观察每分钟轮换至多 12 只。仅在软件运行并触发扫描时采集，不补造历史接收时间。
- 12 月 29 日冻结 25 只，30 日冻结 31 只。30 日采集从覆盖其中 3 只扩至 31 只。按接收时间复核，即使对未入选者单独检查，在此次快照中也无通过二次确认者。稀疏批次不能代表全天；诊断不生成账户订单。30 日独立前向档案共有 376 个代码、11357 个股票分钟量价点。
- 25/28/29 日 55/130/102 份档案，补回腾讯量价 25/64/39 份，均有 240 分钟量价；完整分钟资金 30/66/63 份，末值与日资金精确一致 11/29/27 份。其余不得当成核验通过。东财按日期抽查 000026、000555、000066 都返回 30 日 09:31 开始的记录，不入库。2024 年 10 月核对 159 个公告，12 个非零点时间，不能证明首次发布。

## 新增亏损归因

上轮 600732 于 2021-07-23 买，26 日开收同为 13.06，27 日才退出；从买入收盘到退出开盘的损失不是单晚跌幅。差异表按 age 区分 gap 与 delayedToExitOpen，原账户净收益不变。002130 在 2026-04-24 开盘 24.17，相对前收 26.06 确实低开。

本轮保持 Carry 和 Wide 优先，空缺时要求前三日曾不足四分之一上涨、市场宽度回升、个股相对至少 15 个同行抗跌、前一日个股行业资金同向、信号日缩量下探后收阳站上均价。Gap 另要求最近 20 日低开至少 1% 不超过两次。仅日频假设，非分钟成交验证。

相对 Carry，全期 Lead 新增 6 笔，双滑点 3 笔，去最大盈利后 -4537.46/-3983.75 元；Gap 5/4 笔，去最佳 -829.88/-960.80 元。两组普通有两个新增盈利年，压力仅一个。Lead 最大新增亏损 603113（2021-09-23）-14.33%，买入日、隔夜、退出日剩余贡献分别 -4.64、-0.55、-9.14 个百分点。低开过滤不能消除日内失守风险。

策略|窗口|累计净收益%|胜率%|买入日|笔数|最大回撤%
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
holdRepairLead|all|72.151|72.776|236|371|-16.898
holdRepairLead|stress|50.176|72.152|202|316|-17.178
holdRepairLead|test|40.918|82.105|63|95|-2.141
holdRepairLead|teststress|39.752|81.609|58|87|-2.336
holdRepairLead|trailing|41.837|82.292|64|96|-2.261
holdRepairLead|trailingstress|40.057|81.818|59|88|-2.33
holdRepairGap|all|78.115|73.475|242|377|-14.19
holdRepairGap|stress|57.826|73.112|216|331|-13.882
holdRepairGap|test|40.263|81.915|62|94|-2.152
holdRepairGap|teststress|39.4|81.395|57|86|-2.342
holdRepairGap|trailing|40.817|82.105|63|95|-2.143
holdRepairGap|trailingstress|39.662|81.609|58|87|-2.337

## 复核

- python scripts/short_frontier.py --repair-lead
- python scripts/audit_resting_fills.py cache/dip-studies/short-20261230T020026.269772Z holdCarryFlow（另核 holdResistWide、holdQueue）
- node scripts/collect-resonance.js 2026-12-29 --sample --events（仅当日盘中）
- node scripts/audit-overnight.js 2026-12-30 --graded
- node scripts/recover-event-pairs.js 2026-12-25 2026-12-28 2026-12-29
- node scripts/index-overnight-notices.js 2024-10-01 2024-10-31；node scripts/verify-notice-times.js 2024-10-01 2024-10-31
