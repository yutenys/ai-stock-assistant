const { app, BrowserWindow, ipcMain } = require('electron');
const path = require('path');
const os = require('os');
const fs = require('fs');
const {renderDailyReportHtml} = require('../lib/daily-report');

process.on('unhandledRejection', error => {
  console.error(error?.stack || error);
  app.exit(1);
});

app.setPath('userData', path.join(os.tmpdir(), `ai-stock-assistant-ui-smoke-${process.pid}`));
app.disableHardwareAcceleration();

app.whenReady().then(async () => {
  let quoteRequestCount = 0;
  let marketRequestCount = 0;
  let fundFlowRequestCount = 0;
  let profileRequestCount = 0;
  let newsRequestCount = 0;
  let historyRequestCount = 0;
  let liveNewsRequestCount = 0;
  let reportGenerateCount = 0;
  let reportBrowserOpenCount = 0;
  const reportBrowserRequests = [];
  let savedUserState = null;
  let researchAccount = null;
  let pushSaveCalls = 0;
  let pushTestCalls = 0;
  let mockPushConfig = {
    enabled: true,
    provider: 'serverchan-turbo',
    sendKey: 'SCT123456MockTestKeyAbCd',
    sendKeys: [{ id: 'default', name: '默认微信推送', sendKey: 'SCT123456MockTestKeyAbCd', enabled: true, provider: 'serverchan-turbo' }],
    activeSendKeys: [{ id: 'default', name: '默认微信推送', sendKey: 'SCT123456MockTestKeyAbCd', enabled: true, provider: 'serverchan-turbo' }],
    scheduleTime: '09:12',
    weekdaysOnly: true,
    autoSaveFavorites: true
  };
  let mockTaskStatus = {
    exists: true,
    enabled: true,
    scheduleTime: '09:12',
    weekdaysOnly: true,
    nextRunTime: '2027-01-01 09:12',
    rawNextRunTime: '2027-01-01 09:12',
    nextPushTime: '2027-01-04 09:12',
    skippedHolidays: [{ date: '2027-01-01', name: '元旦' }],
    lastRunTime: '2026-12-31 09:00',
    lastResult: 0
  };
  ipcMain.handle('append-operation-log', async () => true);
  ipcMain.handle('merge-morning-favorites', async () => []);
  ipcMain.handle('get-push-config', async () => ({ ok: true, config: mockPushConfig, taskStatus: mockTaskStatus }));
  ipcMain.handle('save-push-config', async (_event, payload = {}) => {
    pushSaveCalls += 1;
    const keys = (payload.sendKeys || []).map((k, idx) => ({
      id: k.id || `k-${idx}`,
      name: k.name || `通道${idx + 1}`,
      sendKey: String(k.sendKey || '').trim(),
      enabled: k.enabled !== false,
      provider: String(k.sendKey || '').startsWith('scx-') ? 'serverchan-max' : 'serverchan-turbo'
    }));
    const active = keys.filter(k => k.enabled);
    mockPushConfig = {
      enabled: payload.enabled !== false,
      provider: active[0]?.provider || 'serverchan-turbo',
      sendKey: active[0]?.sendKey || keys[0]?.sendKey || '',
      sendKeys: keys,
      activeSendKeys: active,
      scheduleTime: payload.scheduleTime || '09:12',
      weekdaysOnly: payload.weekdaysOnly !== false,
      autoSaveFavorites: payload.autoSaveFavorites !== false
    };
    mockTaskStatus = { ...mockTaskStatus, enabled: mockPushConfig.enabled, scheduleTime: mockPushConfig.scheduleTime, weekdaysOnly: mockPushConfig.weekdaysOnly };
    return { ok: true, config: mockPushConfig, taskStatus: mockTaskStatus, taskSyncNote: `系统定时任务已同步为${mockPushConfig.weekdaysOnly ? '交易日（自动排除周末及法定节假日）' : '每日'} ${mockPushConfig.scheduleTime}` };
  });
  ipcMain.handle('test-push-sendkey', async (_event, req = {}) => {
    pushTestCalls += 1;
    return { ok: true, statusCode: 200, error: null, keyMasked: String(req.sendKey || '').slice(0, 6) + '***', url: 'https://sct.ftqq.com/readpush?id=12345&readkey=abcde' };
  });
  ipcMain.handle('list-push-history', async () => ({
    ok: true,
    records: [
      {
        id: 'ph-1',
        at: '2026-12-30T01:00:00.000Z',
        status: 'sent',
        source: 'morning-push',
        title: '【每日统一推股】2026-12-30 盘前策略',
        short: '共振:1 | 短:4 中:4 长:4',
        desp: '### 核心共振标的\n- `605499` **东鹏饮料** ｜ 限价 **¥114.35**',
        todayDate: '2026-12-30',
        favoritesSummary: '20261230推送(4只)',
        channels: [{ name: '主微信', keyMasked: 'SCT123...AbCd', ok: true, url: 'https://sct.ftqq.com/readpush?id=12345&readkey=abcde' }],
        url: 'https://sct.ftqq.com/readpush?id=12345&readkey=abcde'
      },
      {
        id: 'ph-2',
        at: '2026-12-29T01:00:00.000Z',
        status: 'failed',
        source: 'test-push',
        title: '【测试推送】失败样例',
        short: 'HTTP 400',
        desp: '测试失败说明',
        channels: [{ name: '备用', keyMasked: 'scx-99...1234', ok: false, error: 'HTTP 400' }],
        url: null,
        error: 'HTTP 400'
      }
    ]
  }));
  ipcMain.handle('load-user-state', async () => ({value:savedUserState,recoveredFromBackup:false}));
  ipcMain.handle('save-user-state', async (_event, state) => { savedUserState = state; return {ok:true}; });
  ipcMain.handle('load-research-account', async () => ({value:researchAccount,recoveredFromBackup:false}));
  ipcMain.handle('create-research-account', async (_event, request) => {
    researchAccount = {accountId:'ui-test',initialCash:Number(request.initialCash),cash:Number(request.initialCash),positions:[],orders:[],fills:[],realizedPnl:0,rules:{commissionRate:.00025,minimumCommission:5,stampDutyRate:.0005,transferFeeRate:.00001,lotSize:100,tPlusOne:true}};
    return {ok:true,account:researchAccount};
  });
  ipcMain.handle('execute-research-order', async () => ({ok:false,error:'UI测试未执行研究委托',account:researchAccount}));
  ipcMain.handle('mark-research-account', async () => ({ok:true,account:researchAccount}));
  ipcMain.handle('get-full-market-research-status', async () => ({state:'idle',completed:0,total:0}));
  ipcMain.handle('start-full-market-research', async () => ({state:'running',completed:0,total:5000}));
  ipcMain.handle('cancel-full-market-research', async () => ({state:'cancelled',completed:0,total:5000}));
  const dailyReport = {
    schemaVersion:2, tradeDate:'2026-09-18', revision:1, generatedAt:'2026-09-18T07:35:00.000Z', status:'partial', summary:'测试全局收盘报告',
    market:{breadth:{up:3200,down:1800,flat:500},turnover:1900000000000},
    sectors:[{name:'半导体',changePct:2.5,mainNetInflow:1200000000,rotationState:'持续扩散'}],
    recommendations:{
      stable:[{code:'600001',name:'方案A测试',industry:'半导体',tracks:['A'],primaryRole:'资金前排',holdingPeriod:'短线',checkpoint:'10:00',changePct:1,closeChangePct:3,priceReturnPct:1.98,dataStatus:'完整'}],
      momentum:[{code:'600002',name:'方案B测试',industry:'通信设备',tracks:['B'],primaryRole:'首次回踩',holdingPeriod:'波段',checkpoint:'14:30',changePct:-1,closeChangePct:2,priceReturnPct:3.03,dataStatus:'完整'}],
      all:[{code:'600001',name:'方案A测试',industry:'半导体',tracks:['A'],primaryRole:'资金前排',holdingPeriod:'短线',checkpoint:'10:00',changePct:1,closeChangePct:3,priceReturnPct:1.98,dataStatus:'完整'},{code:'600002',name:'方案B测试',industry:'通信设备',tracks:['B'],primaryRole:'首次回踩',holdingPeriod:'波段',checkpoint:'14:30',changePct:-1,closeChangePct:2,priceReturnPct:3.03,dataStatus:'完整'}],
      best:[{code:'600002',name:'方案B测试',industry:'通信设备',tracks:['B'],primaryRole:'首次回踩',holdingPeriod:'波段',checkpoint:'14:30',changePct:-1,closeChangePct:2,priceReturnPct:3.03,dataStatus:'完整'}],
      worst:[{code:'600001',name:'方案A测试',industry:'半导体',tracks:['A'],primaryRole:'资金前排',holdingPeriod:'短线',checkpoint:'10:00',changePct:1,closeChangePct:3,priceReturnPct:1.98,dataStatus:'完整'}],
      overlapCount:0
    },
    favorites:{count:4,codeCount:3,validCount:3,averageReturnPct:1.25,missingOriginalCount:4,rows:[
      {label:'personal',code:'600001',name:'手工收藏测试',referencePrice:10,currentPrice:10.2,returnPct:2,originalPlanStatus:'missing'},
      {label:'重点关注',code:'600002',name:'重点收藏测试',referencePrice:10,currentPrice:9.9,returnPct:-1,originalPlanStatus:'missing'}]},
    portfolio:{positions:[]},nextDayConditions:[{code:'600001',planId:'test-plan',entryPermission:'watch',trigger:'突破确认'}],
    publishedOutcomes:{counts:{episodes:1},episodeChunks:[{count:1,file:'outcome-details/test.jsonl'}]},
    termDefinitions:[{id:'track.B',name:'方案B',status:'现行规则',version:'v26',definition:'强势追踪',limit:'不等于接力B2'}],
    news:[{title:'测试收盘消息',url:'https://example.com/report-news',publishedAt:'2026-09-18 15:00',source:'测试源'}],
    dataQuality:{warnings:['逐日资金明细缺失']}
  };
  for (const rows of Object.values(dailyReport.recommendations)) {
    if (Array.isArray(rows)) rows.forEach(row => { row.price = 10; row.closePrice = 10.2; });
  }
  ipcMain.handle('list-daily-reports', async () => [{tradeDate:'2026-09-18',latestRevision:1,status:'partial'}]);
  ipcMain.handle('get-daily-report', async () => ({manifest:{latestRevision:1},report:dailyReport}));
  ipcMain.handle('get-daily-report-episode-page', async () => ({rows:[{episodeId:'event-1',code:'600001',tradeDate:'2026-09-18',tracks:['A'],execution:{status:'unverified'}}],total:1,page:0,limit:20,hasMore:false}));
  ipcMain.handle('generate-daily-report', async () => { reportGenerateCount += 1; return {preview:true,report:{...dailyReport,revision:0,status:'preview'}}; });
  ipcMain.handle('open-daily-report', async (_event, request) => { reportBrowserOpenCount += 1; reportBrowserRequests.push(request); return {ok:true,file:'report.html'}; });
  ipcMain.handle('search-a-share-stocks', async (_event, keyword) => {
    if (keyword === 'race') await new Promise(resolve => setTimeout(resolve, 350));
    return [];
  });
  ipcMain.handle('run-industry-workflow', async () => ({
    subject: '中药',
    stocks: [{ code: '603567', name: '珍宝岛', sector: '线上搜索', type: '待观察', status: '已突破', focus: '搜索添加', holdingPeriod:'短线', reason: '测试数据', news: '等待刷新' }],
    errors: []
  }));
  ipcMain.handle('fetch-a-share-quotes', async () => {
    quoteRequestCount += 1;
    return {
      quotes: [{ code: '603567', name: '珍宝岛', price: 11.08, change: -0.08, changePct: -0.72, open: 11.16, high: 11.25, low: 11.02, prevClose: 11.16, volume: 350000, amount: 389000000, turnoverRate: 3.26, peRatio: 28.61, pbRatio: 3.22, snapshotVolumeRatio: 1.43, amplitude: 2.06, upperLimit: 12.28, lowerLimit: 10.04, mainNetInflow: 1666200, mainNetPct: 0.43, floatMarketCap: 6454000000, totalMarketCap: 9432000000, source: `腾讯实时行情 + 东方财富资金#${quoteRequestCount}`, fetchedAt: new Date(2026, 7, 12, 11, 17, quoteRequestCount).toISOString() }],
      errors: [], warnings: [], requested: 1, updated: 1, cached: 0, failed: 0
    };
  });
  ipcMain.handle('fetch-stock-fund-flow', async () => {
    fundFlowRequestCount += 1;
    return ({
    mainInflow: 32662000,
    mainOutflow: 30995800,
    mainNetInflow: 1666200,
    mainNetPct: 0.43,
    source: '腾讯逐笔成交汇总估算（主力口径≥20万元）',
    tradeDate: '2026-08-12',
    estimated: true,
    errors: []
    });
  });
  ipcMain.handle('fetch-company-profile', async () => {
    profileRequestCount += 1;
    return ({
    profile: { industry: '中药', business: '中药材种植、中成药研发生产与销售。', products: '中成药；中药材', summary: '公司主营中药制剂，业务覆盖研发、生产和销售。', source: `公司资料接口#${profileRequestCount}` },
    errors: []
    });
  });
  ipcMain.handle('fetch-stock-news', async () => {
    newsRequestCount += 1;
    return ({
    news: [
      { title: '较早资讯', link: 'https://example.com/old', publishedAt: '2026-08-10 09:00:00', source: '测试资讯' },
      { title: '最新资讯', link: 'https://example.com/new', publishedAt: '2026-08-12 10:00:00', source: '测试资讯' },
      { title: '次新资讯', link: 'https://example.com/middle', publishedAt: '2026-08-11 10:00:00', source: '测试资讯' }
    ],
    errors: []
    });
  });
  ipcMain.handle('fetch-live-news', async () => {
    liveNewsRequestCount += 1;
    return ({
      news: Array.from({ length: 17 }, (_, index) => ({
        title: `实时财经新闻${index + 1}`,
        summary: `第${index + 1}条实时新闻摘要`,
        link: `https://example.com/live-news-${index + 1}`,
        publishedAt: `2026-08-12 ${String(13 - Math.floor(index / 3)).padStart(2, '0')}:${String(50 - index).padStart(2, '0')}:00`,
        source: index % 2 ? '新浪财经滚动' : '金十数据快讯'
      })),
      source: `金十数据快讯 + 新浪财经滚动#${liveNewsRequestCount}`,
      fetchedAt: new Date(2026, 7, 12, 14, 10, liveNewsRequestCount).toISOString(),
      errors: ['金十连接暂不可用', '财经滚动连接暂不可用']
    });
  });
  ipcMain.handle('fetch-stock-history', async (_event, request) => {
    historyRequestCount += 1;
    return ({
    history: Array.from({ length: 66 }, (_, index) => ({ date: `2026-06-${String(index + 1).padStart(2, '0')}`, close: 6 + index * 0.01 })),
    analysis: {
      summary: '近3个月累计上涨18.42%，当前处于震荡上行阶段。',
      ma5: 6.92, ma10: 6.81, ma20: 6.55, ma30: 6.42, ma60: 6.18, rsi14: 61.3,
      return5: 3.18, return20: 9.26, return60: 18.42,
      macdDif: 0.18, macdDea: 0.12, macdHistogram: 0.12,
      bollUpper: 7.52, bollMiddle: 6.55, bollLower: 5.58,
      rangeLow: 4.21, rangeHigh: 8.00,
      volume: '近5日平均成交量高于20日均量，量能偏活跃。',
      volumeRatio: 1.43, volume5Ratio: 1.31,
      breakoutPrice: 7.40, supportPrice: 6.20, distanceToBreakout: 2.10,
      score: request?.force ? 82 : 76, verdict: '可关注', risk: '波动率偏高，ATR14为0.26元。',
      maAlignment: 'MA5/10/20/30/60多头排列',
      accumulationSetup: {
        passed: true, bullishAlignment: true, diverging: true, notMainWave: true,
        volumeSurgeCount: 3, surgePriceRisePct: 8.6,
        summary: '底部五线粘合后开始多头发散；识别3次温和放量，最近三次价格重心抬高8.6%，尚未进入快速主升'
      },
      capitalSetupAssessment: {
        status: '蓄势增强', scoreAdjustment: 6,
        summary: '近10日主力买入8.00亿、卖出5.00亿，净流入3.00亿，净流入7日；底部五线粘合后开始多头发散，三次温和放量价格抬高，资金与形态相互确认。'
      },
      consolidationBreakout: {
        available:true, isConsolidating:true, status:'突破蓄势', technicalScore:72,
        boxDays:9, boxLow:8.00, boxHigh:8.60, rangePct:7.2, distanceToBreakoutPct:2.5,
        volumeCompressionRatio:.83, pressureTestCount:1, failedPressureCount:0,
        breakoutConfirmed:false, summary:'近9日横盘箱体8.00-8.60元，箱体宽度7.2%，现价距箱顶2.5%；量能压缩比0.83，放量试压1次',
        trigger:'放量收盘突破8.60元，成交量达到20日均量1.5-4.0倍',
        invalidation:'收盘跌破8.00元，或放量冲高回落后连续两日未收复箱顶'
      },
      breakoutPotential: {
        available:true, isConsolidating:true, status:'接近突破', score:82, technicalScore:72,
        boxDays:9, boxLow:8.00, boxHigh:8.60, rangePct:7.2, distanceToBreakoutPct:2.5,
        volumeCompressionRatio:.83, pressureTestCount:1, failedPressureCount:0,
        breakoutConfirmed:false,
        summary:'近9日横盘箱体8.00-8.60元；近10日主力净流入3.00亿；综合状态接近突破',
        trigger:'放量收盘突破8.60元，成交量达到20日均量1.5-4.0倍',
        invalidation:'收盘跌破8.00元，或放量冲高回落后连续两日未收复箱顶'
      },
      buyCondition: '支撑有效且阶段资金持续净流入时，可分批低吸。',
      entryAssessment: {
        allowed:true, status:'震荡洗盘，可分批低吸', tone:'positive', setupType:'sideways-washout',
        summary:'近9日维持6.20-7.40元箱体，近5日量能压缩至20日均量的0.83倍，价格反复震荡但未破箱底，偏向缩量洗盘。近10日阶段主力净流入3.00亿，资金与量价结构相互确认。消息面偏积极，大盘环境偏强。',
        structureSummary:'吸筹特征部分成立：五线粘合后温和放量3次；洗盘特征成立：近9日箱体内量能压缩比0.83，箱底未破。',
        evidence:['现价7.25元','箱体6.20-7.40元','量能压缩比0.83','近10日阶段主力净流入3.00亿','消息面偏积极','大盘环境偏强']
      },
      newsImpact: '消息面偏积极，但需等待量价确认。',
      combinedConclusion: `可关注（技术评分${request?.force ? 82 : 76}/100）。支撑有效且阶段资金持续净流入时，可分批低吸。消息面偏积极。`,
      entry: '未来3-5个交易日回踩MA10后企稳，或放量突破7.40元再确认。',
      exit: '收盘连续2日跌破MA20，或跌破6.20元止损；接近8.00元留意止盈。',
      tradePlan: {
        enabled: true, entryLow: 6.11, entryHigh: 6.25, confirmationPrice: 7.40,
        invalidationPrice: 5.99, stopPct: 3.1, maxPositionPct: 30,
        entrySteps: [
          { buyPct: 40, condition: '进入6.11-6.25元区间，缩量企稳' },
          { buyPct: 30, condition: '重新站上MA5并保持MA5不低于MA10' },
          { buyPct: 30, condition: '收盘突破7.40元且量比处于1.5-4.0倍' }
        ],
        targets: [{ price: 7.40, sellPct: 30 }, { price: 7.75, sellPct: 30 }, { price: 8.10, sellPct: 40 }],
        targetNotes: ['第一目标后保护到成本附近', '第二目标后以MA10保护', '第三目标退出剩余仓位'],
        rationale: '最近支撑、MA20、MA30及ATR14计算'
      },
      entryWindow: '未来3-10个交易日，条件未触发则继续等待。',
      exitWindow: '入场后1-4周持续观察，价格条件优先于日期。',
      source: '腾讯前复权日线'
    },
    riskProfile: {
      status: 'clear', passed: true, windowStart: '2026-08-13', windowEnd: '2027-02-13',
      st: { status: 'clear', reason: '当前无ST或退市标记' },
      reduction: { status: 'clear', events: [] },
      unlock: { status: 'clear', events: [] },
      summary: '当前无ST标记，未来半年未发现减持计划或限售解禁',
      source: '东方财富公司公告 + 东方财富限售解禁'
    },
    financialAnalysis: {
      source:'东方财富F10主要指标', latestReport:'2026一季报', score:86, hardRisks:[],
      quality:{available:true,score:86,evidence:'ROE18.0%，经营现金流/股1.20，流动比率2.00，资产负债率35.0%'},
      rows:[{report:'2026一季报',eps:.62,epsGrowth:32,revenueGrowth:18,profitGrowth:30,roe:18,cashPerShare:1.2}]
    },
    investmentAnalysis: {
      canslim:{score:81,rawScore:62,availableMax:75,available:5,total:7,note:'总分仅按可核验维度归一化；缺失维度不按零分处理，也不视为已通过。',dimensions:[
        {key:'C',label:'当季盈利',max:15,available:true,score:14,evidence:'2026一季报 EPS同比32.0%，营收同比18.0%'},
        {key:'A',label:'年度盈利',max:15,available:true,score:13,evidence:'近三年EPS持续增长，ROE18.0%'},
        {key:'N',label:'创新变化',max:15,available:true,score:12,evidence:'近期可核验消息偏积极'},
        {key:'S',label:'供需关系',max:15,available:true,score:12,evidence:'量比1.43，换手温和'},
        {key:'L',label:'行业领先',max:15,available:true,score:11,evidence:'近60日涨18.42%'},
        {key:'I',label:'机构认可',max:15,available:false,score:null,evidence:'机构持仓序列未接入'},
        {key:'M',label:'市场方向',max:10,available:false,score:null,evidence:'大盘数据待补充'}
      ]},
      value:{score:80,valuationScore:74,quality:{available:true,score:86,evidence:'ROE18.0%，经营现金流/股1.20，流动比率2.00，资产负债率35.0%'},pe:28.6,pb:3.2,dcf:{available:false,evidence:'缺少可验证的自由现金流预测、净债务与增长假设，暂不计算DCF或目标价'},moat:{available:false,evidence:'护城河需要人工核验，当前不自动给高分'},source:'东方财富F10主要指标'},
      fundamentalProfile:{
        version:'fundamental-v1',available:true,isFinancial:false,institutionKind:'',latestReport:'2026一季报',source:'东方财富F10主要指标',
        score:81,grade:'A+ 核心优质',gradeCode:'A+',gradeTone:'green',availablePillars:5,totalPillars:5,
        dupont:{driver:'高净利驱动',detail:'净利率 22.0% × 周转 0.65 × 乘数 1.54'},
        fScore:{score:7,available:8,max:9,grade:'卓越',priorReport:'2025一季报',items:[
          {key:'roaPos',label:'资产回报为正 (ROA>0)',status:'pass',value:'11.20%'},
          {key:'ocfPos',label:'经营现金流为正 (OCF>0)',status:'pass',value:'1.20元/股'},
          {key:'dRoa',label:'同报告期 ROA 改善',status:'pass',value:'+0.80pct'}
        ]},
        pillars:{
          profitability:{key:'profitability',label:'盈利与杜邦',score:84,status:'优质',metrics:'ROE 18.0% · 毛利 42.0%',knowledge:'高净利驱动'},
          growth:{key:'growth',label:'成长与拐点',score:82,status:'高景气',metrics:'扣非/净利 30.0% · 营收 18.0%',knowledge:'扣非占比 92%'},
          cashflow:{key:'cashflow',label:'现金流含金',score:79,status:'扎实',metrics:'净现比 1.15 · OCF/股 1.20',knowledge:'收现比 1.04'},
          safety:{key:'safety',label:'负债与排雷',score:80,status:'安全',metrics:'负债率 35.0% · 流动比 2.00',knowledge:'未触发财务排雷条件'},
          valuation:{key:'valuation',label:'估值安全边际',score:76,status:'低估/合理',metrics:'PE 28.6 · PB 3.20',knowledge:'PEG 0.95 · 中盘'}
        },
        landmines:{hard:[],soft:[],hasHard:false},
        horizonFit:{
          short:{horizon:'short',score:80,verdict:'排雷通过',scoreDelta:3,exposureMultiplier:1,reason:'无硬雷'},
          mid:{horizon:'mid',score:82,verdict:'景气适配',scoreDelta:6,exposureMultiplier:1,reason:'成长拐点匹配'},
          long:{horizon:'long',score:83,verdict:'长线优选',scoreDelta:10,exposureMultiplier:1,reason:'安全边际充足'}
        },
        summary:'基本盘 A+ 核心优质(81分) · F-Score 7/8 · ROE 18.0% · PE 28.6 · 无硬雷'
      }
    },
    fundFlowPeriod: {
      available:true, days:10, startDate:'2026-07-30', endDate:'2026-08-12',
      mainInflow:8e8, mainOutflow:5e8, mainNetInflow:3e8, netRatio:23.08, positiveDays:7,
      source:'新浪历史资金流向'
    },
    errors: []
    });
  });
  let chartRequestCount = 0;
  ipcMain.handle('fetch-stock-chart', async (_event, request) => ({
    period: request.period,
    rows: Array.from({ length: 80 }, (_, index) => {
      const close = 6.2 + index * 0.012 + Math.sin(index / 5) * 0.08;
      return {
        time: request.period === 'minute' || request.period === 'five-day'
          ? `202608${String(8 + Math.floor(index / 16)).padStart(2, '0')}${String(930 + index).padStart(4, '0')}`
          : `2026-${String(4 + Math.floor(index / 28)).padStart(2, '0')}-${String(index % 28 + 1).padStart(2, '0')}`,
        open: close - 0.025,
        close,
        high: close + 0.06,
        low: close - 0.07,
        volume: 1200000 + index * 16000
      };
    }),
    previousClose: 6.18,
    structure:request.period === 'hour60' ? {state:'retest-confirmed',boxLower:6.4,boxUpper:6.7,
      confirmationPrice:6.9,invalidationPrice:6.2} : null,
    source: `测试${request.period}行情#${++chartRequestCount}`,
    errors: []
  }));
  ipcMain.handle('read-opening-study',()=>null);
  ipcMain.handle('read-notice-study',()=>null);
  let morningFixture=null;
  ipcMain.handle('read-cycle-signals',()=>({today:'2026-08-14',live:true,morning:morningFixture,models:{1:'shallow'},sessions:{
    '2026-08-13':{1:[{model:'shallow',flowVote:1,code:'600172',name:'黄河旋风',industry:'非金属材料',stockFlow:12340000,flowSource:'东方财富',sectorFlow:125000000,price:7,bid:6.93,ranked:true,reach:3,horizon:1,weight:20}],
      20:[{code:'603151',name:'邦基科技',price:15,horizon:20,weight:10,relative:2,distance:1}],
      60:[{code:'603567',name:'珍宝岛',price:11.08,changePct:-.72,horizon:60,weight:10,relative:3,distance:2},
        {code:'600200',name:'北方稀土股份',price:15,changePct:1.25,horizon:60,weight:10,relative:1,distance:4}]},
    '2026-08-12':{1:[],20:[],60:[]}
  }}));
  ipcMain.handle('review-intraday-watch', (_event,rows)=>rows.map(q=>({...q,label:'涨停跟踪'})));
  ipcMain.handle('fetch-market-overview', async () => {
    marketRequestCount += 1;
    return {
    intradayWatch:[{code:'600012',name:'跟踪样本',price:12,changePct:10,snapshotVolumeRatio:3,
      quoteObservedAt:new Date().toISOString(),tradeDate:'2026-08-14'}],
    indices: [
      { code: '000001', name: '上证指数', price: 3936.83, changePct: 0.07 },
      { code: '399001', name: '深证成指', price: 14359.57, changePct: 0.70 },
      { code: '399006', name: '创业板指', price: 3587.06, changePct: 1.07 }
    ],
    breadth: { up: 3210, down: 1780, flat: 126 },
    turnover: 1146711000000,
    sectors: [{ name: '中药', changePct: 2.31, mainNetInflow: 1860000000, mainNetPct:6.8, mainNet5:2e9, mainNet10:3e9, capitalTradeDate:'2026-08-12', capitalTrend:{available:true}, participation:{summary:'有效成分2只，上涨2只，小样本'}, capitalRank:8, capitalEstimated:false, rotationState:'资金升温', leader: '珍宝岛' }],
    weakSectors: [{ name: '煤炭', changePct: -1.25, leader: '测试股票' }],
    fundSectors: [{ name: '猪肉概念', changePct: 5.92, mainNetInflow: 1555330704, mainNetPct:9.65, capitalRank:2, capitalEstimated:false, rotationState:'资金升温', leader: '邦基科技' }],
    limits: { upCount: 68, downCount: 7, upStocks: [{ code: '603567', name: '珍宝岛', industry: '中药' }], downStocks: [] },
    recommendations: [
      { code: '603567', name: '珍宝岛', price:11.08, changePct:-0.72, signal: '底部待反弹', newsLabel: '消息确认', holdingPeriod:'短线', signalScore: 84, verdict: '等待确认', score: 76, breakoutPrice: 7.40, supportPrice: 6.20, ma30: 6.42, reason: '底部待反弹；回撤充分且短均线改善；阶段低点以来存在正向消息催化。', canslim:{score:81,available:6,total:7}, factorAnalysis:{score:78,available:5,total:7,sectorProfile:{name:'中药',score:76,label:'强势板块'}}, newsContext: { summary: '最新消息偏积极。' } },
      { code: '600111', name: '北方稀土股份', industry:'稀土', price:42.36, changePct:1.25, signal: '已反弹', newsLabel: '消息中性', signalScore: 80, verdict: '可关注', score: 78, breakoutPrice: 44.60, supportPrice: 39.20, ma30: 40.10, reason: '已反弹；站上MA20且MA5高于MA10；阶段低点以来消息面中性。', factorAnalysis:{score:70,available:4,total:7,sectorProfile:{name:'稀土',score:68,label:'活跃板块'}}, newsContext: { summary: '消息面中性。' } },
      ...Array.from({ length: 11 }, (_, index) => ({
        code: String(600200 + index), name: `测试推荐${index + 1}`, signal: '待突破', newsLabel: '消息中性',
        industry:index < 7 ? '半导体' : '软件', price:11.08 + index * .1, signalScore: 79 - index, verdict: '等待确认', score: 70 - index, breakoutPrice: 12.40,
        supportPrice: 10.20, ma30: 11.42, reason: '待突破；满足量价与质量闸门。', factorAnalysis:{score:72-index,available:4,total:7,sectorProfile:{name:index < 7 ? '半导体' : '软件',score:index < 7 ? 74 : 60,label:index < 7 ? '强势板块' : '活跃板块'}}, newsContext: { summary: '消息面中性。' }
      }))
    ],
    momentumRecommendations:[{code:'603151',name:'邦基科技',industry:'饲料',price:18.13,changePct:10.01,signal:'强势追踪',recommendationTier:'强势追踪',newsLabel:'消息中性',signalScore:89,verdict:'等待回踩',entryAssessment:{allowed:false,status:'强势追踪，不追高',summary:'等待首次缩量回踩。'},reason:'强势追踪：猪肉概念主力资金净流入15.55亿，不追高。',momentumDecision:{passed:true,score:89,profile:{name:'猪肉概念'},entryAssessment:{allowed:false,status:'强势追踪，不追高',summary:'等待首次缩量回踩。'}},factorAnalysis:{score:76,available:5,total:7,sectorProfile:{name:'猪肉概念',score:91,label:'资金升温'}}}],
    shortReboundCandidates:[{code:'600172',name:'黄河旋风',industry:'非金属材料',price:11.53,changePct:3.88,signal:'短线超跌首修复',recommendationTier:'短线修复影子',newsLabel:'消息中性',signalScore:72,verdict:'仅观察，不构成买入许可',entryPermission:'shadow-only',reason:'超跌首修复：低点稳定，等待量价确认。',shortRebound:{route:'R1',type:'超跌首修复',state:'condition-pending',detectionScore:72,executionScore:58,resistance:11.8,invalidation:10.1,firstDetectedAt:'2026-11-04T10:15:00+08:00',firstDetectedChangePct:2.1,evidence:['近3日低点停止下移'],missingEvidence:['量比需处于1.5-4.0倍']}}],
    sectorCapital:{direct:true,source:'东方财富概念板块主力资金',fetchedAt:'2026-08-12T13:30:00.000Z',cached:true,stale:true},
    recommendationCoverage: { scanned: 5230, prefiltered: 428, analyzed: 60, fullMarketHistoryCovered:5200, fullMarketCandidates:700, industries: 42, directoryAvailable: true, consolidationCandidates:5, directSectorCapital:120, rotationCandidates:32, momentumCandidates:18, momentumQualified:1, riskChecked: 16, riskRejected: 2, riskUnknown: 1, riskUnverifiedIncluded: 1, qualified: 13, signals: { bottomWaiting: 3, rebounded: 18, breakout: 12 } },
    newsContext: { signal: '偏积极', summary: '政策与行业消息偏积极，仍需结合盘面确认。', items: [{ title: '中药行业最新政策消息', link: 'https://example.com/market-news', publishedAt: '2026-08-12 11:00:00', source: '测试资讯' }] },
    analysis: '三大指数多数上涨，市场情绪偏强；资金集中于半导体、中药。',
    source: '腾讯指数 + 东方财富市场统计',
    fetchedAt: new Date(2026, 7, 12, 13, 30, marketRequestCount).toISOString(),
    warnings: ['技术形态候选本轮未生成，已回退最近一次成功推荐（13只）'],
    errors: []
    };
  });
  const errors = [];
  const win = new BrowserWindow({
    width: 1480,
    height: 920,
    show: false,
    webPreferences: {
      preload: path.join(__dirname, '..', 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false
    }
  });
  win.webContents.on('console-message', (_event, level, message) => {
    if (level >= 2) {
      errors.push(message);
      console.error(`[renderer] ${message}`);
    }
  });
  const executeJavaScript = win.webContents.executeJavaScript.bind(win.webContents);
  win.webContents.executeJavaScript = (code, ...args) => executeJavaScript(code, ...args).catch(error => {
    throw new Error(`UI脚本 ${String(code).trim().slice(0, 100)}: ${error.message || error}`);
  });
  await win.loadFile(path.join(__dirname, '..', 'index.html'));
  const browserReportFile=path.join(app.getPath('userData'),'report-browser-smoke.html');
  fs.mkdirSync(path.dirname(browserReportFile),{recursive:true});
  fs.writeFileSync(browserReportFile,renderDailyReportHtml(dailyReport),'utf8');
  const reportWindow=new BrowserWindow({show:false});
  const reportLoadErrors=[];
  reportWindow.webContents.on('did-fail-load',(_event,_code,description)=>reportLoadErrors.push(description));
  await reportWindow.loadFile(browserReportFile);
  const browserReportUsable=await reportWindow.webContents.executeJavaScript(`({
    title:document.title,review:!!document.getElementById('page-review'),
    plan:!!document.getElementById('next-day-plan'),terms:!!document.getElementById('report-terms'),
    hasRecommendation:document.body.innerText.includes('方案A测试')
  })`);
  reportWindow.destroy();
  await win.webContents.executeJavaScript(`localStorage.clear(); location.reload()`);
  await new Promise(resolve => setTimeout(resolve, 50));
  await win.webContents.executeJavaScript(`document.getElementById('startFullMarketResearch').click()`);
  await new Promise(resolve => setTimeout(resolve, 30));
  win.webContents.send('full-market-research-progress',{state:'failed',completed:120,total:5000,
    message:'全市场历史任务线程异常',error:'ERR_WORKER_OUT_OF_MEMORY: JS heap out of memory'});
  await new Promise(resolve => setTimeout(resolve, 30));
  const fullMarketTaskState = await win.webContents.executeJavaScript(`({
    status:document.getElementById('fullMarketResearchStatus')?.textContent || '',
    button:document.getElementById('startFullMarketResearch')?.textContent || '',
    commandUsable:!document.getElementById('commandInput')?.disabled
  })`);
  await win.webContents.executeJavaScript(`
    document.getElementById('commandInput').value = '中药';
    document.getElementById('generateBtn').click();
  `);
  await new Promise(resolve => setTimeout(resolve, 50));
  await win.webContents.executeJavaScript(`
    document.getElementById('openAddPanel').click();
    document.getElementById('modalSelectAll').click();
    document.getElementById('tagName').value = '半导体';
    document.getElementById('confirmAdd').focus();
    document.getElementById('confirmAdd').click();
  `);
  const focusAfterAdd = await win.webContents.executeJavaScript(`document.activeElement?.id || ''`);
  const multiLabelState = await win.webContents.executeJavaScript(`(() => {
    document.querySelector('[data-edit-stock-labels="603567"]').click();
    document.getElementById('newStockLabelName').value = '医疗';
    document.getElementById('saveStockLabels').click();
    return [...document.querySelectorAll('[data-active-label]')].map(button => button.innerText.trim());
  })()`);
  const detailClickQuoteState = await win.webContents.executeJavaScript(`(async () => {
    labels = labels.map(label => ({...label, stocks:label.stocks.map(stock => stock.code === '603567'
      ? {...stock, price:9.99, changePct:-9.99}
      : stock)}));
    renderLabels();
    const before = document.querySelector('#labelStocks [data-detail-code="603567"]')?.innerText || '';
    document.querySelector('#labelStocks [data-detail-code="603567"]').click();
    for(let index = 0; index < 50; index += 1){
      await new Promise(resolve => setTimeout(resolve, 10));
      const card = document.querySelector('#labelStocks [data-detail-code="603567"]')?.innerText || '';
      const state = JSON.parse(localStorage.getItem('ai-stock-assistant-state-v1') || '{}');
      const stock = state.labels?.flatMap(label => label.stocks || []).find(item => item.code === '603567');
      if(card.includes('¥11.08') && stock?.price === 11.08 && stock?.changePct === -0.72) break;
    }
    const after = document.querySelector('#labelStocks [data-detail-code="603567"]')?.innerText || '';
    const saved = JSON.parse(localStorage.getItem('ai-stock-assistant-state-v1') || '{}');
    const savedStock = saved.labels?.flatMap(label => label.stocks || []).find(stock => stock.code === '603567');
    return {before, after, savedPrice:savedStock?.price, savedChangePct:savedStock?.changePct};
  })()`);
  const detailRequestsBeforeRefresh = {
    quote: quoteRequestCount,
    fundFlow: fundFlowRequestCount,
    profile: profileRequestCount,
    news: newsRequestCount,
    history: historyRequestCount,
    chart: chartRequestCount
  };
  const detailRefreshState = await win.webContents.executeJavaScript(`(async () => {
    const button = document.querySelector('[data-detail-refresh="603567"]');
    const quoteSourceBefore = document.querySelector('[data-quote-source-for="603567"]')?.innerText || '';
    const marketBefore = document.querySelector('[data-history-for="603567"] .market-context')?.innerText || '';
    button.click();
    const busyImmediately = button.disabled && button.textContent === '刷新分析中';
    for (let index = 0; index < 100; index += 1) {
      await new Promise(resolve => setTimeout(resolve, 10));
      if (!button.disabled) break;
    }
    const quoteSourceAfter = document.querySelector('[data-quote-source-for="603567"]')?.innerText || '';
    const marketAfter = document.querySelector('[data-history-for="603567"] .market-context')?.textContent || '';
    return {
      exists:Boolean(button), busyImmediately, disabled:button.disabled, text:button.textContent,
      quoteSourceBefore, quoteSourceAfter, marketBefore, marketAfter,
      analysis:document.querySelector('[data-analysis-for="603567"]')?.innerText || ''
    };
  })()`);
  detailRefreshState.requestCounts = {
    before: detailRequestsBeforeRefresh,
    after: {
      quote: quoteRequestCount,
      fundFlow: fundFlowRequestCount,
      profile: profileRequestCount,
      news: newsRequestCount,
      history: historyRequestCount,
      chart: chartRequestCount
    }
  };
  const chartState = await win.webContents.executeJavaScript(`(async () => {
    const periods = ['minute', 'five-day', 'hour60', 'day', 'week', 'month'];
    const rendered = [];
    const features = [];
    for (const period of periods) {
      document.querySelector('[data-chart-period="' + period + '"]').click();
      for (let index = 0; index < 20; index += 1) {
        await new Promise(resolve => setTimeout(resolve, 10));
        if (document.querySelector('[data-chart-for="603567"]')?.dataset.rendered === 'true') break;
      }
      rendered.push(document.querySelector('[data-chart-for="603567"]')?.dataset.rendered === 'true');
      const currentCanvas = document.querySelector('[data-chart-for="603567"]');
      features.push({ period, averageLine:currentCanvas?.dataset.hasAverageLine, zeroLine:currentCanvas?.dataset.hasZeroLine, meta:document.querySelector('[data-chart-meta="603567"]')?.textContent || '', legend:document.querySelector('[data-chart-legend="603567"]')?.textContent || '' });
    }
    const canvas = document.querySelector('[data-chart-for="603567"]');
    const pixels = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data;
    let nonBlank = false;
    for (let index = 3; index < pixels.length; index += 4) {
      if (pixels[index] > 0) { nonBlank = true; break; }
    }
    const rect = canvas.getBoundingClientRect();
    canvas.dispatchEvent(new PointerEvent('pointerdown', { bubbles:true, pointerId:1, pointerType:'mouse', clientX:rect.left + rect.width * .35, clientY:rect.top + rect.height * .45 }));
    const firstIndex = canvas.dataset.selectedIndex;
    canvas.dispatchEvent(new PointerEvent('pointermove', { bubbles:true, pointerId:1, pointerType:'mouse', clientX:rect.left + rect.width * .72, clientY:rect.top + rect.height * .45 }));
    const interaction = {
      locked: canvas.dataset.locked,
      firstIndex,
      selectedIndex: canvas.dataset.selectedIndex,
      selectedDate: canvas.dataset.selectedDate,
      selectedClose: canvas.dataset.selectedClose,
      selectedChangePct: canvas.dataset.selectedChangePct,
      title: canvas.title
    };
    const refreshButton = document.querySelector('[data-chart-refresh="603567"]');
    const metaBeforeRefresh = document.querySelector('[data-chart-meta="603567"]')?.textContent || '';
    refreshButton.click();
    for (let index = 0; index < 30; index += 1) {
      await new Promise(resolve => setTimeout(resolve, 10));
      if (!refreshButton.disabled && document.querySelector('[data-chart-for="603567"]')?.dataset.rendered === 'true') break;
    }
    const metaAfterRefresh = document.querySelector('[data-chart-meta="603567"]')?.textContent || '';
    return {
      rendered, nonBlank, features, interaction,
      tabs: [...document.querySelectorAll('[data-chart-period]')].map(button => button.textContent.trim()),
      refresh: { exists:Boolean(refreshButton), text:refreshButton?.textContent, disabled:refreshButton?.disabled, metaBeforeRefresh, metaAfterRefresh }
    };
  })()`);
  await win.webContents.executeJavaScript(`document.querySelectorAll('#detailPanel .cycle-fold').forEach(d=>d.open=true)`);
  const detailState = await win.webContents.executeJavaScript(`({
    text: document.getElementById('detailPanel').innerText,
    labelText: document.getElementById('labelStocks').innerText,
    holdingPeriodTag: document.querySelector('#detailPanel .holding-period-tag')?.textContent.trim() || '',
    newsTitles: [...document.querySelectorAll('[data-news-for="603567"] .news-row b')].map(node => node.textContent),
    dimensionNames: [...document.querySelectorAll('[data-history-for="603567"] .framework-table:not(.financial-table) tbody td:first-child')].map(node => ({
      text:node.innerText.trim(),
      whiteSpace:getComputedStyle(node).whiteSpace,
      lineHeight:parseFloat(getComputedStyle(node).lineHeight),
      height:node.getBoundingClientRect().height
    }))
  })`);
  const marketBatchLabelState = await win.webContents.executeJavaScript(`(async () => {
    const changeState = selector => [...document.querySelectorAll(selector)].map(node => ({ text:node.textContent.trim(), color:getComputedStyle(node).color }));
    const tab=h=>document.querySelector('[data-cycle="'+h+'"]');
    const initialTrack=tab(1).getAttribute('aria-selected')==='true' && document.querySelectorAll('[data-cycle]').length===3;
    const shortText=document.getElementById('cycleRows').innerText;
    const pulse=document.getElementById('cycleLivePulseBar');
    const selected=document.getElementById('cycleDate').selectedOptions[0];
    if(selected.value!=='2026-08-14'||!selected.text.includes('实时')) throw new Error('Missing current trading day');
    const watchShown=pulse && !pulse.classList.contains('hidden') && pulse.innerText.includes('跟踪样本') && !shortText.includes('跟踪样本');
    tab(20).click();
    const watchSeparate=watchShown && pulse.classList.contains('hidden');
    document.getElementById('addMarketRecommendations').click();
    const momentumChoices = [...document.querySelectorAll('[data-market-stock-choice]')];
    const momentumModal = {
      count:momentumChoices.length,
      codes:momentumChoices.map(choice => choice.dataset.marketStockChoice),
      title:document.getElementById('marketRecommendationListTitle').innerText
    };
    document.getElementById('newMarketLabelName').value = '强势追踪收藏';
    await saveMarketRecommendations();
    const momentumSavedCodes = (JSON.parse(localStorage.getItem('ai-stock-assistant-state-v1') || '{}').labels || [])
      .find(label => label.name === '强势追踪收藏')?.stocks?.map(stock => stock.code) || [];
    tab(60).click();
    const marketChanges = changeState('#cycleRows .cycle-row b:last-child.up,#cycleRows .cycle-row b:last-child.down');
    document.getElementById('addMarketRecommendations').click();
    const stockChoices = [...document.querySelectorAll('[data-market-stock-choice]')];
    const firstChoiceText = stockChoices[0]?.closest('.market-stock-choice')?.innerText || '';
    const labelsAboveStocks = Boolean(document.getElementById('marketLabelChoices').compareDocumentPosition(document.getElementById('marketStockChoices')) & Node.DOCUMENT_POSITION_FOLLOWING);
    const recommendationTitle = document.getElementById('marketRecommendationListTitle').innerText;
    const fits = [...document.querySelectorAll('.cycle-row')].every(node=>node.scrollWidth<=node.clientWidth+1);
    const coloredCount = getComputedStyle(document.querySelector('.market-label-count')).color;
    const initialAll = stockChoices.every(choice => choice.checked);
    document.getElementById('toggleMarketStocks').click();
    const afterClear = stockChoices.every(choice => !choice.checked) && document.getElementById('toggleMarketStocks').textContent === '全选';
    document.getElementById('toggleMarketStocks').click();
    document.getElementById('newMarketLabelName').value = '大盘推荐';
    await saveMarketRecommendations();
    const saved = JSON.parse(localStorage.getItem('ai-stock-assistant-state-v1') || '{}');
    const label = saved.labels?.find(item => item.name === '大盘推荐');
    document.querySelector('[data-market-recommendation="603567"]').click();
    return {initialTrack,shortText,watchSeparate,momentumModal,momentumSavedCodes,labelsAboveStocks,marketChanges,fits,initialAll,afterClear,
      savedCount:label?.stocks?.length,closed:document.getElementById('marketLabelPanel').classList.contains('hidden')};
  })()`);
  await win.webContents.executeJavaScript(`
    window.scrollTo(0, document.body.scrollHeight);
    [...document.querySelectorAll('[data-detail-add-label="603567"]')].at(-1).click();
  `);
  await new Promise(resolve => setTimeout(resolve, 20));
  const labelModalState = await win.webContents.executeJavaScript(`({
    position: getComputedStyle(document.getElementById('stockLabelPanel')).position,
    visible: !document.getElementById('stockLabelPanel').classList.contains('hidden'),
    focused: document.activeElement?.dataset?.stockLabelName || document.activeElement?.id || '',
    columns: getComputedStyle(document.getElementById('stockLabelChoices')).gridTemplateColumns
  })`);
  await win.webContents.executeJavaScript(`document.getElementById('closeStockLabelPanel').click()`);
  await win.webContents.executeJavaScript(`document.getElementById('refreshLabel').click()`);
  await new Promise(resolve => setTimeout(resolve, 100));
  const refreshedLabelText = await win.webContents.executeJavaScript(`document.getElementById('labelStocks').innerText`);
  const refreshedLabelMetrics = await win.webContents.executeJavaScript(`(() => {
    const card = document.querySelector('#labelStocks .label-stock-card');
    const returns = card?.querySelector('.compact-returns');
    const ratings = [...(returns?.querySelectorAll('.compact-rating') || [])];
    const ratingGroup = returns?.querySelector('.compact-rating-group');
    const changeGroup = returns?.querySelector('.compact-change-group');
    const states = [...(card?.querySelectorAll('.compact-state') || [])];
    return {
      height: card?.getBoundingClientRect().height || 0,
      text: card?.innerText || '',
      returnText: returns?.innerText || '',
      ratingTexts: ratings.map(node => node.textContent.trim()),
      scoreMovedToReturns: !card?.querySelector('.compact-score b') && ratings.length === 2,
      returnsSingleLine: returns ? returns.scrollWidth <= returns.clientWidth && returns.getBoundingClientRect().height < 20 : false,
      splitAlignment: ratingGroup && changeGroup ? {
        ratingLeft:ratingGroup.getBoundingClientRect().left,
        returnsLeft:returns.getBoundingClientRect().left,
        changeRight:changeGroup.getBoundingClientRect().right,
        returnsRight:returns.getBoundingClientRect().right,
        gap:changeGroup.getBoundingClientRect().left - ratingGroup.getBoundingClientRect().right
      } : null,
      stateTexts: states.map(node => node.textContent.trim()),
      stateClasses: states.map(node => node.className)
    };
  })()`);
  const favoriteChangeState = await win.webContents.executeJavaScript(`(() => {
    const originalLabels = structuredClone(labels);
    const originalStocks = structuredClone(stocks);
    const label = labels.find(item => item.name === activeLabel);
    const stock = label.stocks.find(item => item.code === '603567');
    stock.favoriteBasePrice = 10;
    stock.favoriteAddedAt = '2026-08-01T01:00:00.000Z';
    stock.price = 11;
    stock.changePct = -1;
    renderLabels();
    const before = [...document.querySelectorAll('#labelStocks .compact-rating, #labelStocks .compact-change-group > span')].map(node => ({text:node.textContent.trim(), className:node.className}));
    applyQuoteData([{code:'603567', name:'珍宝岛', price:12, changePct:2, source:'累计涨跌测试', fetchedAt:'2026-08-13T02:00:00.000Z'}]);
    renderLabels();
    const updatedStock = labels.find(item => item.name === activeLabel).stocks.find(item => item.code === '603567');
    const after = [...document.querySelectorAll('#labelStocks .compact-rating, #labelStocks .compact-change-group > span')].map(node => ({text:node.textContent.trim(), className:node.className}));
    const preserved = labelStockSnapshot({...updatedStock, price:15}, updatedStock);
    const independent = labelStockSnapshot({...updatedStock, price:15});
    labels = originalLabels;
    stocks = originalStocks;
    renderLabels();
    saveState();
    return {
      before, after,
      baseAfterRefresh:updatedStock.favoriteBasePrice,
      addedAtAfterRefresh:updatedStock.favoriteAddedAt,
      preservedBase:preserved.favoriteBasePrice,
      independentBase:independent.favoriteBasePrice
    };
  })()`);
  const labelSortState = await win.webContents.executeJavaScript(`(() => {
    const label = labels.find(item => item.name === activeLabel);
    const base = label.stocks.find(item => item.code === '603567');
    Object.assign(base, { pinned:false, signalScore:82, score:82, price:11.08, changePct:-0.72 });
    label.stocks.push(
      { ...base, code:'600001', name:'Sort low', pinned:false, signalScore:60, score:60, price:8, changePct:-2 },
      { ...base, code:'600002', name:'Sort high', pinned:false, signalScore:90, score:90, price:15, changePct:3 },
      { ...base, code:'600003', name:'Sort pinned', pinned:true, signalScore:50, score:50, price:1, changePct:-9 }
    );
    renderLabels();
    const order = () => [...document.querySelectorAll('#labelStocks [data-detail-code]')].map(card => card.dataset.detailCode);
    const setSort = (id, value) => {
      const select = document.getElementById(id);
      select.value = value;
      select.dispatchEvent(new Event('change', { bubbles:true }));
      return order();
    };
    const optionLabels = Object.fromEntries(['labelScoreSort','labelChangeSort','labelPriceSort'].map(id => [id, [...document.getElementById(id).options].map(option => option.textContent)]));
    const orders = {
      scoreAsc:setSort('labelScoreSort', 'asc'),
      scoreDesc:setSort('labelScoreSort', 'desc'),
      scoreNone:setSort('labelScoreSort', 'none'),
      changeAsc:setSort('labelChangeSort', 'asc'),
      changeDesc:setSort('labelChangeSort', 'desc'),
      priceAsc:setSort('labelPriceSort', 'asc'),
      priceDesc:setSort('labelPriceSort', 'desc')
    };
    const selectedValues = Object.fromEntries(['labelScoreSort','labelChangeSort','labelPriceSort'].map(id => [id, document.getElementById(id).value]));
    const persisted = JSON.parse(localStorage.getItem('ai-stock-assistant-state-v1')).labelSorts[activeLabel];
    setSort('labelPriceSort', 'none');
    label.stocks = label.stocks.filter(stock => !['600001','600002','600003'].includes(stock.code));
    renderLabels();
    saveState();
    return { optionLabels, orders, selectedValues, persisted };
  })()`);
  const labelRenameState = await win.webContents.executeJavaScript(`(() => {
    const oldName = activeLabel;
    labelSorts[oldName] = { field:'score', direction:'desc' };
    saveState();
    document.getElementById('editLabelStocks').click();
    let input = document.getElementById('activeLabelNameInput');
    const editModeShown = Boolean(input) && input.value === oldName;
    if(!input) return { editModeShown:false, duplicateRejected:false, activeLabel, title:document.getElementById('activeLabelTitle').textContent.trim(), buttonText:document.getElementById('editLabelStocks').textContent.trim(), stockCount:0, oldMissing:false, sort:null, oldSortMissing:false };
    input.value = '医疗';
    input.dispatchEvent(new Event('input', { bubbles:true }));
    document.getElementById('editLabelStocks').click();
    const duplicateRejected = Boolean(document.getElementById('activeLabelNameInput')) && activeLabel === oldName;
    input = document.getElementById('activeLabelNameInput');
    input.value = '核心观察';
    input.dispatchEvent(new Event('input', { bubbles:true }));
    document.getElementById('editLabelStocks').click();
    const saved = JSON.parse(localStorage.getItem('ai-stock-assistant-state-v1') || '{}');
    const renamed = saved.labels?.find(label => label.name === '核心观察');
    return {
      editModeShown,
      duplicateRejected,
      activeLabel,
      title:document.getElementById('activeLabelTitle').textContent.trim(),
      buttonText:document.getElementById('editLabelStocks').textContent.trim(),
      stockCount:renamed?.stocks?.length || 0,
      oldMissing:!saved.labels?.some(label => label.name === oldName),
      sort:saved.labelSorts?.['核心观察'],
      oldSortMissing:!saved.labelSorts?.[oldName]
    };
  })()`);
  const contextMenuState = await win.webContents.executeJavaScript(`(() => {
    const card = document.querySelector('#labelStocks [data-detail-code="603567"]');
    card.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 200, clientY: 180 }));
    const menu = document.getElementById('labelStockMenu');
    const visible = !menu.classList.contains('hidden');
    const actions = menu.innerText;
    document.getElementById('pinLabelStock').click();
    const pinnedCard = document.querySelector('#labelStocks .pinned-stock-card');
    return { visible, actions, pinnedText: document.getElementById('labelStocks').innerText, pinnedBackground:getComputedStyle(pinnedCard).backgroundColor, pinnedBorder:getComputedStyle(pinnedCard).borderLeftColor };
  })()`);
  const contextDeleteState = await win.webContents.executeJavaScript(`(() => {
    const card = document.querySelector('#labelStocks [data-detail-code="603567"]');
    card.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 200, clientY: 180 }));
    document.getElementById('removeLabelStock').click();
    return document.getElementById('labelStocks').innerText;
  })()`);
  await win.webContents.executeJavaScript(`
    window.confirm = () => { throw new Error('删除标签不应调用原生 confirm'); };
    const deleteLabelButton = document.querySelector('[data-delete-label="' + activeLabel + '"]');
    deleteLabelButton.click();
    deleteLabelButton.click();
  `);
  await new Promise(resolve => setTimeout(resolve, 20));
  const focusAfterDelete = await win.webContents.executeJavaScript(`document.activeElement?.id || ''`);
  const tableScoreState = await win.webContents.executeJavaScript(`(() => {
    document.getElementById('tableView').click();
    return document.getElementById('stockContainer').innerText;
  })()`);
  const simulationState = await win.webContents.executeJavaScript(`(async () => {
    window.originalTradeClock = Date.now;
    window.simulatedTradeClock = Date.parse('2026-08-12T10:00:00+08:00');
    Date.now = () => window.simulatedTradeClock;
    const defaultPrice = document.querySelector('[data-sim-price="603567"]').value;
    document.querySelector('[data-sim-price="603567"]').value = '10';
    document.querySelector('[data-sim-amount="603567"]').value = '10000';
    document.querySelector('[data-sim-trade="buy"]').click();
    await new Promise(resolve => setTimeout(resolve, 20));
    document.getElementById('simulationView').click();
    await new Promise(resolve => setTimeout(resolve, 80));
    const afterBuy = document.getElementById('stockContainer').innerText;
    const profitCell = document.querySelector('.portfolio-table td.up');
    const profitPct = profitCell?.querySelector('small');
    const lossProbe = document.createElement('table');
    lossProbe.className = 'portfolio-table';
    lossProbe.innerHTML = '<tbody><tr><td class="down"><small>-1.00%</small></td></tr></tbody>';
    document.body.appendChild(lossProbe);
    const lossCell = lossProbe.querySelector('td');
    const lossPct = lossProbe.querySelector('small');
    const pnlColors = {
      profitCell:getComputedStyle(profitCell).color,
      profitPct:getComputedStyle(profitPct).color,
      lossCell:getComputedStyle(lossCell).color,
      lossPct:getComputedStyle(lossPct).color
    };
    lossProbe.remove();
    document.querySelector('[data-portfolio-code="603567"]').click();
    await new Promise(resolve => setTimeout(resolve, 20));
    const defaultSellQuantity = document.querySelector('[data-sim-sell-quantity="603567"]').value;
    const quickSellLabels = [...document.querySelectorAll('[data-sim-sell-ratio]')].map(button => button.textContent.trim());
    document.querySelector('[data-sim-sell-ratio="0.5"]').click();
    const halfSellQuantity = document.querySelector('[data-sim-sell-quantity="603567"]').value;
    document.querySelector('[data-sim-price="603567"]').value = '12';
    document.querySelector('[data-sim-trade="sell"]').click();
    const sameDayBlocked = portfolioPosition('603567').quantity === 1000;
    window.simulatedTradeClock = Date.parse('2026-08-13T10:00:00+08:00');
    document.querySelector('[data-sim-trade="sell"]').click();
    await new Promise(resolve => setTimeout(resolve, 20));
    document.getElementById('simulationView').click();
    await new Promise(resolve => setTimeout(resolve, 80));
    const saved = JSON.parse(localStorage.getItem('ai-stock-assistant-state-v1') || '{}');
    return {
      afterBuy, sameDayBlocked,
      afterSell:document.getElementById('stockContainer').innerText,
      active:document.getElementById('simulationView').classList.contains('active'),
      defaultPrice, defaultSellQuantity, halfSellQuantity, quickSellLabels, pnlColors,
      position:saved.portfolio?.find(item => item.code === '603567'),
      tradeCount:saved.simulatedTrades?.filter(item => item.code === '603567').length || 0
    };
  })()`);
  const portfolioBatchState = await win.webContents.executeJavaScript(`(async () => {
    const refreshExists = Boolean(document.querySelector('[data-portfolio-refresh]'));
    document.querySelector('[data-portfolio-refresh]').click();
    await new Promise(resolve => setTimeout(resolve, 60));
    const refreshReady = document.querySelector('[data-portfolio-refresh]')?.textContent === '刷新'
      && document.querySelector('[data-portfolio-refresh]')?.disabled === false;
    document.querySelector('[data-portfolio-toggle]').click();
    const selectedAll = [...document.querySelectorAll('[data-portfolio-choice]')].every(choice => choice.checked)
      && document.querySelector('[data-portfolio-toggle]').textContent === '取消全选';
    document.querySelector('[data-portfolio-buy-amount]').value = '1200';
    document.querySelector('[data-portfolio-batch="buy"]').click();
    const afterBatchBuy = JSON.parse(localStorage.getItem('ai-stock-assistant-state-v1') || '{}').portfolio?.find(item => item.code === '603567')?.quantity;
    document.querySelector('[data-portfolio-sell-ratio]').value = '0.5';
    document.querySelector('[data-portfolio-batch="sell"]').click();
    const afterBatchSell = JSON.parse(localStorage.getItem('ai-stock-assistant-state-v1') || '{}').portfolio?.find(item => item.code === '603567')?.quantity;
    Date.now = window.originalTradeClock;
    return { refreshExists, refreshReady, selectedAll, afterBatchBuy, afterBatchSell };
  })()`);
  const liveNewsState = await win.webContents.executeJavaScript(`(async () => {
    document.getElementById('liveNewsView').click();
    await new Promise(resolve => setTimeout(resolve, 120));
    const rows = [...document.querySelectorAll('.live-news-row')];
    const firstPageText = document.getElementById('stockContainer').innerText;
    const firstTitle = rows[0]?.querySelector('.live-news-title')?.innerText || '';
    const firstMeta = rows[0]?.querySelector('.live-news-row-meta')?.innerText || '';
    rows[0]?.click();
    await new Promise(resolve => setTimeout(resolve, 30));
    const modalVisible = !document.getElementById('liveNewsModal').classList.contains('hidden');
    const modalTitle = document.getElementById('liveNewsModalTitle').innerText;
    const modalContent = document.getElementById('liveNewsModalContent').innerText;
    const modal = document.querySelector('.live-news-modal');
    const modalContentEl = document.getElementById('liveNewsModalContent');
    const closeButton = document.getElementById('closeLiveNewsModal');
    const closeStyle = getComputedStyle(closeButton);
    const closeLineHeight = Number.parseFloat(closeStyle.lineHeight) || 20;
    const closeHeight = closeButton.getBoundingClientRect().height;
    const modalWidth = Math.round(modal?.getBoundingClientRect().width || 0);
    const contentScrollable = getComputedStyle(modalContentEl).overflowY === 'auto';
    document.getElementById('closeLiveNewsModal').click();
    document.querySelector('[data-live-news-page="next"]').click();
    await new Promise(resolve => setTimeout(resolve, 30));
    const secondPageText = document.getElementById('stockContainer').innerText;
    const secondFirstTitle = document.querySelector('.live-news-row .live-news-title')?.innerText || '';
    document.querySelector('[data-live-news-refresh]').click();
    await new Promise(resolve => setTimeout(resolve, 120));
    const notice = document.getElementById('statusNotice');
    const noticeRect = notice.getBoundingClientRect();
    const commandRect = document.getElementById('commandInput').getBoundingClientRect();
    const searchRect = document.getElementById('searchInput').getBoundingClientRect();
    return {
      active:document.getElementById('liveNewsView').classList.contains('active'),
      countText:document.querySelector('.portfolio-head-actions span')?.innerText || '',
      rows:rows.length,
      firstTitle,
      firstMeta,
      firstPageText,
      modalVisible,
      modalTitle,
      modalContent,
      modalWidth,
      closeNoWrap:closeStyle.whiteSpace === 'nowrap' && closeHeight < closeLineHeight * 2.2,
      contentScrollable,
      secondPageText,
      secondFirstTitle,
      refreshedSource:document.querySelector('.live-news-toolbar span')?.innerText || '',
      refreshText:document.querySelector('[data-live-news-refresh]')?.innerText || '',
      noticeText:notice.innerText,
      noticeCentered:Math.abs((noticeRect.left + noticeRect.width / 2) - document.documentElement.clientWidth / 2) < 2,
      noticePointerEvents:getComputedStyle(notice).pointerEvents,
      noticeAvoidsControls:noticeRect.bottom <= commandRect.top && noticeRect.bottom <= searchRect.top
    };
  })()`);
  const scoreConsistencyState = await win.webContents.executeJavaScript(`(async () => {
    const recommendations = [...document.querySelectorAll('[data-market-recommendation]')];
    const card = document.querySelector('[data-market-recommendation="603567"]');
    const cardText = card?.innerText || '';
    card?.click();
    await new Promise(resolve => setTimeout(resolve, 180));
    document.querySelectorAll('#detailPanel .cycle-fold').forEach(d=>d.open=true);
    const score = document.querySelector('[data-history-for="603567"] .analysis-score');
    const saved = JSON.parse(localStorage.getItem('ai-stock-assistant-state-v1') || '{}');
    const savedStock = saved.labels?.find(item => item.name === '大盘推荐')?.stocks?.find(item => item.code === '603567');
    return {
      recommendationCount:recommendations.length,
      cardText,
      detailScore:score?.querySelector('b')?.textContent || '',
      detailScoreLabel:score?.querySelector('span')?.textContent || '',
      detailText:document.querySelector('[data-history-for="603567"]')?.innerText || '',
      canslimRows:document.querySelectorAll('[data-history-for="603567"] .framework-table tbody tr').length,
      fundamentalPillars:document.querySelectorAll('[data-history-for="603567"] .fundamental-pillar-card').length,
      fundamentalFScoreItems:document.querySelectorAll('[data-history-for="603567"] .fscore-item').length,
      intradayTPanel:Boolean(document.querySelector('[data-intraday-t-for="603567"] .intraday-t-panel')),
      intradayTGridCols:document.querySelectorAll('[data-intraday-t-for="603567"] .intraday-t-grid > div').length,
      intradayTControls:Boolean(document.querySelector('[data-t-toggle="603567"]') && document.querySelector('[data-t-interval="603567"]') && document.querySelector('[data-t-refresh="603567"]')),
      savedScore:savedStock?.score,
      savedSignalScore:savedStock?.signalScore
    };
  })()`);
  async function clickAndType(id, value) {
    let state;
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const point = await win.webContents.executeJavaScript(`(() => {
        const input = document.getElementById('${id}');
        input.scrollIntoView({ block: 'center' });
        input.value = '';
        const rect = input.getBoundingClientRect();
        return { x: Math.round(rect.left + rect.width / 2), y: Math.round(rect.top + rect.height / 2) };
      })()`);
      win.webContents.sendInputEvent({ type: 'mouseDown', ...point, button: 'left', clickCount: 1 });
      win.webContents.sendInputEvent({ type: 'mouseUp', ...point, button: 'left', clickCount: 1 });
      await win.webContents.executeJavaScript(`document.getElementById('${id}').focus()`);
      for (const char of value) win.webContents.sendInputEvent({ type: 'char', keyCode: char });
      state = await win.webContents.executeJavaScript(`({ active: document.activeElement?.id, value: document.getElementById('${id}').value })`);
      if (state.active === id && state.value === value) return state;
    }
    return state;
  }
  const typed = {
    commandInput: await clickAndType('commandInput', 'abc'),
    searchInput: await clickAndType('searchInput', 'xyz')
  };
  morningFixture={prior:'2026-08-13',brief:['行业轮动 <i>测试</i>'],byHorizon:{
    short:[{code:'600001',name:'测试股份',price:10,industry:'电池',sourceTag:'WFO精选',
      morning:{status:'补涨观察'},unified:{executionPlan:{entryHigh:10}}}],mid:[],long:[]
  }};
  await win.webContents.executeJavaScript(`(async () => {
    await loadCycleSignals();
    const date=document.getElementById('cycleDate');
    date.value='2026-08-14';
    document.querySelector('[data-cycle="1"]').click();
    const brief=document.getElementById('morningBrief');
    if(brief.hidden || brief.querySelector('i') || !brief.textContent.includes('行业轮动') ||
      !document.getElementById('cycleRows').textContent.includes('补涨观察')) throw new Error('Morning snapshot not rendered');
    const detail=unifiedStrategyDetailHtml({}, {analysis:{unifiedStrategy:{morning:{
      status:'补涨观察',picked:[],prior:'2026-08-13',facts:['<i>公告</i>'],review:'资金待核验',check:'等待回踩'
    }}}});
    if(!detail.includes('资金待核验') || detail.includes('<i>公告')) throw new Error('Morning detail not escaped');
    date.value='2026-08-12';
    date.dispatchEvent(new Event('change'));
    if(!brief.hidden) throw new Error('Morning brief leaked into historical view');
    if(document.querySelector('[data-market-recommendation]') || !document.getElementById('addMarketRecommendations').disabled) throw new Error('Empty day retained old picks');
    date.value='2026-08-13';
    date.dispatchEvent(new Event('change'));
    if(!document.getElementById('cycleLivePulseBar').classList.contains('hidden') || document.getElementById('cycleStatus').textContent.includes('实时复核')) throw new Error('Live data leaked into historical view');
    document.querySelector('[data-cycle="1"]').click();
    const group=document.querySelector('#cycleRows [data-market-industry-group="非金属材料"]');
    const save=document.getElementById('addMarketRecommendations').getBoundingClientRect();
    const status=document.getElementById('cycleStatus').getBoundingClientRect();
    if(save.left<status.right || save.top>status.bottom || save.bottom>group.getBoundingClientRect().top) throw new Error('Save button misplaced');
    if(!group?.textContent.includes('1.25 亿') || !group.querySelector('.cycle-tags')?.textContent.includes('主力')) throw new Error('Cycle industry or tags missing');
  })()`);
  morningFixture=null;
  const backToTopState = await win.webContents.executeJavaScript(`(async () => {
    const button = document.getElementById('backToTop');
    const panels = [...document.querySelectorAll('.market,.right')];
    window.scrollTo(0, document.body.scrollHeight);
    panels.forEach(panel => { panel.scrollTop = panel.scrollHeight; });
    const before = {window:window.scrollY, panels:panels.map(panel => panel.scrollTop)};
    button.click();
    for(let index = 0; index < 80; index += 1){
      await new Promise(resolve => setTimeout(resolve, 10));
      if(window.scrollY <= 1 && panels.every(panel => panel.scrollTop <= 1)) break;
    }
    const style = getComputedStyle(button);
    return {
      position:getComputedStyle(button).position,
      title:button.title,
      text:button.textContent.trim(),
      before,
      after:{window:window.scrollY, panels:panels.map(panel => panel.scrollTop)},
      right:style.right,
      bottom:style.bottom
    };
  })()`);
  const reportState = await win.webContents.executeJavaScript(`(async () => {
    document.getElementById('reportView').click();
    for(let index = 0; index < 60; index += 1){
      await new Promise(resolve => setTimeout(resolve, 10));
      if(document.querySelector('.report-table')) break;
    }
    const initial = document.getElementById('stockContainer').innerText;
    document.querySelector('[data-report-page="plan"]').click();
    const planTab = getComputedStyle(document.querySelector('.report-plan-page')).display !== 'none'
      && getComputedStyle(document.querySelector('.report-terms-page')).display === 'none'
      && document.querySelector('.report-plan-page').innerText.includes('test-plan');
    document.querySelector('[data-report-page="terms"]').click();
    const termsTab = getComputedStyle(document.querySelector('.report-terms-page')).display !== 'none'
      && getComputedStyle(document.querySelector('.report-plan-page')).display === 'none'
      && document.querySelector('.report-terms-page').innerText.includes('track.B');
    document.querySelector('[data-report-page="review"]').click();
    document.querySelector('[data-report-episode-page="0"]:not([disabled])').click();
    for(let index = 0; index < 30; index += 1){
      await new Promise(resolve => setTimeout(resolve, 10));
      if(document.querySelector('.report-episode-page')?.innerText.includes('event-1')) break;
    }
    const episodePage = document.querySelector('.report-episode-page')?.innerText.includes('event-1');
    const trackButton = document.querySelector('[data-report-track="momentum"]');
    if(!trackButton) return {initial,error:'momentum tab missing',html:document.getElementById('stockContainer').innerHTML,active:document.getElementById('reportView').classList.contains('active')};
    trackButton.click();
    const momentum = document.querySelector('.report-table tbody').innerText;
    document.querySelector('[data-report-track="best"]').click();
    const best = document.querySelector('.report-table tbody').innerText;
    document.getElementById('openReportBrowser').click();
    for(let index = 0; index < 30; index += 1) await new Promise(resolve => setTimeout(resolve, 5));
    document.getElementById('generateReport').click();
    for(let index = 0; index < 60; index += 1){
      await new Promise(resolve => setTimeout(resolve, 10));
      if(!document.getElementById('generateReport')?.disabled) break;
    }
    document.getElementById('openReportBrowser').click();
    for(let index = 0; index < 30; index += 1) await new Promise(resolve => setTimeout(resolve, 5));
    const searchInput = document.getElementById('searchInput');
    searchInput.value = 'abc';
    searchInput.dispatchEvent(new Event('input', {bubbles:true}));
    document.getElementById('reportView').click();
    await new Promise(resolve => setTimeout(resolve, 550));
    const survivesPendingSearch = document.getElementById('reportView').classList.contains('active')
      && document.getElementById('stockContainer').innerText.includes('全局收盘报告');
    searchInput.value = 'race';
    searchInput.dispatchEvent(new Event('input', {bubbles:true}));
    await new Promise(resolve => setTimeout(resolve, 390));
    document.getElementById('reportView').click();
    await new Promise(resolve => setTimeout(resolve, 450));
    const survivesInFlightSearch = document.getElementById('reportView').classList.contains('active')
      && document.getElementById('stockContainer').innerText.includes('全局收盘报告');
    return {initial,planTab,termsTab,episodePage,momentum,best,survivesPendingSearch,survivesInFlightSearch,active:document.getElementById('reportView').classList.contains('active'),hasBrowserButton:Boolean(document.getElementById('openReportBrowser')),warning:document.querySelector('.report-warnings')?.innerText || ''};
  })()`);
  reportState.browserOpenCount = reportBrowserOpenCount;
  reportState.browserRequests = reportBrowserRequests;
  reportState.generateCount = reportGenerateCount;
  const state = await win.webContents.executeJavaScript(`({
    title: document.title,
    heading: document.querySelector('h1')?.textContent,
    hasApi: Boolean(window.stockApi?.fetchQuotes),
    stockContainer: Boolean(document.getElementById('stockContainer')),
    statusFixed: getComputedStyle(document.getElementById('statusNotice')).position,
    inputStates: Object.fromEntries(['commandInput', 'searchInput', 'tagName', 'newStockLabelName'].map(id => {
      const input = document.getElementById(id);
      input.focus();
      return [id, {
        focused: document.activeElement === input,
        disabled: input.disabled,
        readOnly: input.readOnly,
        pointerEvents: getComputedStyle(input).pointerEvents,
        hidden: input.closest('.hidden')?.id || ''
      }];
    })),
    typed: ${JSON.stringify(typed)},
    backToTopState: ${JSON.stringify(backToTopState)},
    focusAfterAdd: ${JSON.stringify(focusAfterAdd)},
    multiLabelState: ${JSON.stringify(multiLabelState)},
    removedFavoriteEvents: ${JSON.stringify(savedUserState?.removedFavoriteEvents || [])},
    focusAfterDelete: ${JSON.stringify(focusAfterDelete)},
    detailState: ${JSON.stringify(detailState)},
    detailClickQuoteState: ${JSON.stringify(detailClickQuoteState)},
    detailRefreshState: ${JSON.stringify(detailRefreshState)},
    chartState: ${JSON.stringify(chartState)},
    fullMarketTaskState: ${JSON.stringify(fullMarketTaskState)},
    labelModalState: ${JSON.stringify(labelModalState)},
    refreshedLabelText: ${JSON.stringify(refreshedLabelText)},
    refreshedLabelMetrics: ${JSON.stringify(refreshedLabelMetrics)},
    favoriteChangeState: ${JSON.stringify(favoriteChangeState)},
    labelSortState: ${JSON.stringify(labelSortState)},
    labelRenameState: ${JSON.stringify(labelRenameState)},
    contextMenuState: ${JSON.stringify(contextMenuState)},
    contextDeleteState: ${JSON.stringify(contextDeleteState)},
    tableScoreState: ${JSON.stringify(tableScoreState)},
    simulationState: ${JSON.stringify(simulationState)},
    portfolioBatchState: ${JSON.stringify(portfolioBatchState)},
    liveNewsState: ${JSON.stringify(liveNewsState)},
    reportState: ${JSON.stringify(reportState)},
    scoreConsistencyState: ${JSON.stringify(scoreConsistencyState)},
    marketText: document.getElementById('marketPanel')?.textContent || '',
    marketColorState: {
      up: getComputedStyle(document.querySelector('#marketUp + span')).color,
      down: getComputedStyle(document.querySelector('#marketDown + span')).color,
      sectorUp: getComputedStyle(document.querySelector('#marketSectors .up')).color,
      sectorDown: getComputedStyle(document.querySelector('#marketSectors .down')).color
    },
    desktopLayoutState: (() => {
      const toolbar = document.querySelector('.toolbar');
      const marketHead = document.querySelector('.market-head');
      const market = document.querySelector('.market');
      const labelHead = document.querySelector('.label-head');
      const hero = document.querySelector('.hero');
      const commandBox = document.querySelector('.command-box');
      return {
        toolbarPosition: getComputedStyle(toolbar).position,
        marketHeadPosition: getComputedStyle(marketHead).position,
        labelHeadPosition: getComputedStyle(labelHead).position,
        searchPlaceholder: document.getElementById('searchInput').placeholder,
        refreshInToolbar: toolbar.contains(document.getElementById('refreshAll')),
        marketWidth: Math.round(market.getBoundingClientRect().width),
        topAreaHeight: Math.round(commandBox.getBoundingClientRect().bottom - hero.getBoundingClientRect().top)
      };
    })()
    ,marketBatchLabelState: ${JSON.stringify(marketBatchLabelState)}
  })`);
  const inputsUsable = state.typed.commandInput.active === 'commandInput'
    && state.typed.commandInput.value === 'abc'
    && state.typed.searchInput.active === 'searchInput'
    && state.typed.searchInput.value === 'xyz';
  const desktopLayoutUsable = state.desktopLayoutState.toolbarPosition === 'sticky'
    && state.desktopLayoutState.marketHeadPosition === 'sticky'
    && state.desktopLayoutState.labelHeadPosition === 'sticky'
    && state.desktopLayoutState.searchPlaceholder.startsWith('线上股票搜索')
    && state.desktopLayoutState.refreshInToolbar
    && state.desktopLayoutState.marketWidth >= 350
    && state.desktopLayoutState.topAreaHeight < 140;
  const backToTopUsable = state.backToTopState.position === 'fixed'
    && state.backToTopState.title === '回到顶部'
    && state.backToTopState.text === '↑'
    && state.backToTopState.before.window > 0
    && state.backToTopState.before.panels.some(value => value > 0)
    && state.backToTopState.after.window <= 1
    && state.backToTopState.after.panels.every(value => value <= 1)
    && state.backToTopState.right === '22px'
    && state.backToTopState.bottom === '22px';
  const multiLabelUsable = state.multiLabelState.some(text => /半导体\s+1只/.test(text))
    && state.multiLabelState.some(text => /医疗\s+1只/.test(text))
    && state.removedFavoriteEvents.some(row => row.code && row.removedAt && row.favoriteEventId);
  const detailUsable = state.detailState.text.includes('所属行业：中药')
    && state.detailState.holdingPeriodTag === '短线'
    && state.detailState.text.includes('净流入166.62万')
    && state.detailState.text.includes('主力流入接口未提供')
    && state.detailState.text.includes('流出接口未提供')
    && state.detailState.text.includes('近3个月累计上涨18.42%')
    && state.detailState.text.includes('未来3-10个交易日')
    && state.detailState.text.includes('离场 / 风控')
    && state.detailState.text.includes('是否适合购买')
    && state.detailState.text.includes('当前入场结论：震荡洗盘，可分批低吸')
    && state.detailState.text.includes('偏向缩量洗盘')
    && state.detailState.text.includes('吸筹 / 洗盘评估：吸筹特征部分成立')
    && state.detailState.text.includes('近10日阶段主力净流入3.00亿')
    && state.detailState.text.includes('消息面偏积极 · 大盘环境偏强')
    && state.detailState.text.includes('当前放量')
    && state.detailState.text.includes('阶段主力资金')
    && state.detailState.text.includes('近10日主力买入8.00亿')
    && state.detailState.text.includes('蓄势增强')
    && state.detailState.text.includes('3次温和放量')
    && state.detailState.text.includes('横盘突破评估')
    && state.detailState.text.includes('箱顶 ¥8.60')
    && state.detailState.text.includes('箱底 ¥8.00')
    && state.detailState.text.includes('放量收盘突破8.60元')
    && state.detailState.text.includes('20日均量1.5-4.0倍')
    && state.detailState.text.includes('收盘跌破8.00元')
    && state.detailState.text.includes('MA30 ¥6.42')
    && state.detailState.text.includes('计划入场区间：¥6.11-¥6.25')
    && state.detailState.text.includes('第1档 ¥7.40 卖出30%')
    && state.detailState.text.includes('计划总仓位不超过30.0%')
    && state.detailState.text.includes('未来半年公司风险')
    && state.detailState.text.includes('当前无ST标记，未来半年未发现减持计划或限售解禁')
    && state.detailState.text.includes('2026-08-13 至 2027-02-13')
    && state.detailState.labelText.includes('评分 82')
    && !/当前归属|定位为待观察|状态为待刷新|行业 \/ 分类：线上搜索/.test(state.detailState.text)
    && JSON.stringify(state.detailState.newsTitles) === JSON.stringify(['最新资讯', '次新资讯', '较早资讯'])
    && state.detailRefreshState.exists
    && state.detailRefreshState.busyImmediately
    && state.detailRefreshState.disabled === false
    && state.detailRefreshState.text === '刷新分析'
    && state.detailRefreshState.quoteSourceBefore !== state.detailRefreshState.quoteSourceAfter
    && state.detailRefreshState.marketAfter.includes('上涨3210家、下跌1780家')
    && state.detailRefreshState.marketAfter.includes('板块表现：中药+2.31%')
    && /周期入选|三周期信号待更新/.test(state.detailRefreshState.marketAfter)
    && state.detailRefreshState.analysis.includes('大盘更新时间')
    && state.detailState.dimensionNames.length === 7
    && state.detailState.dimensionNames.every(item => item.whiteSpace === 'nowrap')
    && state.detailState.text.includes('3.26%\n换手率')
    && state.detailState.text.includes('28.61\n动态 PE')
    && state.detailState.text.includes('3.22\nPB')
    && state.detailState.text.includes('1.43\n量比')
    && state.detailState.text.includes('2.06%\n振幅')
    && state.detailState.text.includes('¥12.28\n涨停价')
    && state.detailState.text.includes('¥10.04\n跌停价')
    && state.detailRefreshState.requestCounts.after.quote === state.detailRefreshState.requestCounts.before.quote + 1
    && state.detailRefreshState.requestCounts.after.history === state.detailRefreshState.requestCounts.before.history + 1
    && state.detailRefreshState.requestCounts.after.fundFlow === state.detailRefreshState.requestCounts.before.fundFlow
    && state.detailRefreshState.requestCounts.after.profile === state.detailRefreshState.requestCounts.before.profile
    && state.detailRefreshState.requestCounts.after.news === state.detailRefreshState.requestCounts.before.news
    && state.detailRefreshState.requestCounts.after.chart === state.detailRefreshState.requestCounts.before.chart + 1;
  const detailClickQuoteUsable = state.detailClickQuoteState.before.includes('¥9.99')
    && state.detailClickQuoteState.before.includes('今 -9.99%')
    && state.detailClickQuoteState.after.includes('¥11.08')
    && state.detailClickQuoteState.after.includes('今 -0.72%')
    && state.detailClickQuoteState.savedPrice === 11.08
    && state.detailClickQuoteState.savedChangePct === -0.72;
  const marketUsable = /上证指数|深证成指|创业板指/.test(state.marketText)
    && ['板块轮动','板块主力资金','猪肉概念','15.55亿','涨停 68','跌停 7','短线 T+1','中线 T+20','长线 T+60','历史复盘'].every(text=>state.marketText.includes(text))
    && state.marketText.includes('5日净额20.00亿 / 10日净额30.00亿')
    && state.marketText.includes('资金截至2026-08-12')
    && state.marketText.includes('有效成分2只，上涨2只，小样本')
    && state.marketBatchLabelState.initialAll && state.marketBatchLabelState.afterClear
    && state.marketBatchLabelState.initialTrack && state.marketBatchLabelState.fits
    && state.marketBatchLabelState.shortText.includes('低开可达 3/20')
    && state.marketBatchLabelState.shortText.includes('低开动态止盈')
    && state.marketBatchLabelState.watchSeparate
    && state.marketBatchLabelState.shortText.includes('前日股板同流入')
    && state.marketBatchLabelState.shortText.includes('6.93')
    && state.marketBatchLabelState.momentumModal.count === 1
    && JSON.stringify(state.marketBatchLabelState.momentumModal.codes) === JSON.stringify(['603151'])
    && JSON.stringify(state.marketBatchLabelState.momentumSavedCodes) === JSON.stringify(['603151'])
    && state.marketBatchLabelState.momentumModal.title.includes('中线 T+20')
    && state.marketBatchLabelState.labelsAboveStocks
    && state.marketBatchLabelState.marketChanges[0]?.text === '-0.72%'
    && state.marketBatchLabelState.marketChanges[0]?.color === 'rgb(22, 163, 74)'
    && state.marketBatchLabelState.marketChanges[1]?.text === '+1.25%'
    && state.marketBatchLabelState.marketChanges[1]?.color === 'rgb(220, 38, 38)'
    && state.marketBatchLabelState.savedCount===2 && state.marketBatchLabelState.closed
    && state.scoreConsistencyState.recommendationCount===2
    && state.scoreConsistencyState.cardText.includes('同行强度')
    && state.scoreConsistencyState.detailText.includes('长线 T+60')
    && state.scoreConsistencyState.detailScore === '82'
    && state.scoreConsistencyState.detailScoreLabel === '当前技术评分 / 100'
    && state.scoreConsistencyState.detailText.includes('个股研判')
    && state.scoreConsistencyState.detailText.includes('CANSLIM 与价值质量分析')
    && state.scoreConsistencyState.detailText.includes('2026一季报')
    && state.scoreConsistencyState.detailText.includes('暂不计算DCF或目标价')
    && state.scoreConsistencyState.canslimRows >= 8
    && state.scoreConsistencyState.fundamentalPillars === 5
    && state.scoreConsistencyState.fundamentalFScoreItems === 3
    && state.scoreConsistencyState.intradayTPanel === true
    && state.scoreConsistencyState.intradayTGridCols === 4
    && state.scoreConsistencyState.intradayTControls === true
    && !state.scoreConsistencyState.detailText.includes('技术评分76/100')
    && state.marketColorState.up === 'rgb(220, 38, 38)'
    && state.marketColorState.down === 'rgb(22, 163, 74)'
    && state.marketColorState.sectorUp === 'rgb(220, 38, 38)'
    && state.marketColorState.sectorDown === 'rgb(22, 163, 74)';
  const liveNewsUsable = state.liveNewsState.active
    && state.liveNewsState.countText === '17 条'
    && state.liveNewsState.rows === 8
    && state.liveNewsState.firstTitle === '实时财经新闻1'
    && state.liveNewsState.firstMeta === '金十数据快讯\n2026-08-12 13:50:00'
    && state.liveNewsState.firstPageText.includes('24小时实时新闻')
    && state.liveNewsState.firstPageText.includes('1/3')
    && !state.liveNewsState.firstPageText.includes('新闻\t来源\t时间')
    && !state.liveNewsState.firstPageText.includes('第1条实时新闻摘要')
    && state.liveNewsState.modalVisible
    && state.liveNewsState.modalTitle === '实时财经新闻1'
    && state.liveNewsState.modalContent === '第1条实时新闻摘要'
    && state.liveNewsState.modalWidth >= 600
    && state.liveNewsState.closeNoWrap
    && state.liveNewsState.contentScrollable
    && state.liveNewsState.secondPageText.includes('2/3')
    && state.liveNewsState.secondFirstTitle === '实时财经新闻9'
    && state.liveNewsState.refreshedSource.includes('#2')
    && state.liveNewsState.refreshText === '刷新'
    && state.liveNewsState.noticeText === '实时新闻已更新 17 条，2 个来源暂不可用，已自动切换备用来源'
    && state.liveNewsState.noticeCentered
    && state.liveNewsState.noticePointerEvents === 'none'
    && state.liveNewsState.noticeAvoidsControls;
  const chartUsable = state.chartState.nonBlank
    && state.chartState.rendered.every(Boolean)
    && state.chartState.interaction.locked === 'true'
    && state.chartState.interaction.firstIndex !== state.chartState.interaction.selectedIndex
    && /^2026-\d{2}-\d{2}/.test(state.chartState.interaction.selectedDate)
    && Number.isFinite(Number(state.chartState.interaction.selectedChangePct))
    && /开 [\d.]+ 高 [\d.]+ 低 [\d.]+ 收 [\d.]+ 涨跌幅 [+-]?[\d.]+% 成交量/.test(state.chartState.interaction.title)
    && state.chartState.features[0]?.averageLine === 'true'
    && state.chartState.features[0]?.zeroLine === 'true'
    && /价格[\s\S]*成交均价[\s\S]*昨收 \/ 0%线/.test(state.chartState.features[0]?.legend || '')
    && /上涨60分钟K[\s\S]*箱体上沿[\s\S]*箱体下沿[\s\S]*确认价[\s\S]*失效价/.test(state.chartState.features[2]?.legend || '')
    && state.chartState.features.slice(3).every(item => /上涨K线[\s\S]*下跌K线[\s\S]*MA5 短线[\s\S]*MA30 中期趋势[\s\S]*MA60 中长期趋势/.test(item.legend))
    && state.chartState.features.slice(1).every(item => /收盘 ¥[\d.]+ · 涨跌 [+-]?[\d.]+%/.test(item.meta))
    && JSON.stringify(state.chartState.tabs) === JSON.stringify(['分时', '五日', '60分钟', '日K', '周K', '月K'])
    && state.chartState.refresh.exists
    && state.chartState.refresh.text === '刷新'
    && state.chartState.refresh.disabled === false
    && state.chartState.refresh.metaBeforeRefresh !== state.chartState.refresh.metaAfterRefresh;
  const simulationUsable = state.simulationState.active
    && state.simulationState.sameDayBlocked
    && /1000股[\s\S]*¥11.08 \/ ¥10.00[\s\S]*1080[\s\S]*\+10.80%/.test(state.simulationState.afterBuy)
    && /500股[\s\S]*¥11.08 \/ ¥10.00[\s\S]*540[\s\S]*\+10.80%[\s\S]*1000[\s\S]*1540/.test(state.simulationState.afterSell)
    && state.simulationState.position?.quantity === 500
    && state.simulationState.position?.costPrice === 10
    && state.simulationState.position?.realizedPnl === 1000
    && state.simulationState.tradeCount === 2
    && state.simulationState.defaultPrice === '11.08'
    && state.simulationState.defaultSellQuantity === '1000'
    && state.simulationState.halfSellQuantity === '500'
    && state.simulationState.pnlColors.profitCell === state.simulationState.pnlColors.profitPct
    && state.simulationState.pnlColors.lossCell === state.simulationState.pnlColors.lossPct
    && state.simulationState.pnlColors.profitPct !== state.simulationState.pnlColors.lossPct
    && JSON.stringify(state.simulationState.quickSellLabels) === JSON.stringify(['1/4','1/3','1/2','全部'])
    && state.portfolioBatchState.refreshExists
    && state.portfolioBatchState.refreshReady
    && state.portfolioBatchState.selectedAll
    && state.portfolioBatchState.afterBatchBuy === 600
    && state.portfolioBatchState.afterBatchSell === 300;
  const labelModalUsable = state.labelModalState.position === 'fixed'
    && state.labelModalState.visible
    && Boolean(state.labelModalState.focused)
    && Boolean(state.labelModalState.columns);
  const labelSortUsable = Object.values(state.labelSortState.optionLabels).every(labels => JSON.stringify(labels) === JSON.stringify(['不排序','正序','倒序']))
    && JSON.stringify(state.labelSortState.orders.scoreAsc) === JSON.stringify(['600003','600001','603567','600002'])
    && JSON.stringify(state.labelSortState.orders.scoreDesc) === JSON.stringify(['600003','600002','603567','600001'])
    && JSON.stringify(state.labelSortState.orders.scoreNone) === JSON.stringify(['600003','603567','600001','600002'])
    && JSON.stringify(state.labelSortState.orders.changeAsc) === JSON.stringify(['600003','600001','603567','600002'])
    && JSON.stringify(state.labelSortState.orders.changeDesc) === JSON.stringify(['600003','600002','603567','600001'])
    && JSON.stringify(state.labelSortState.orders.priceAsc) === JSON.stringify(['600003','600001','603567','600002'])
    && JSON.stringify(state.labelSortState.orders.priceDesc) === JSON.stringify(['600003','600002','603567','600001'])
    && state.labelSortState.selectedValues.labelScoreSort === 'none'
    && state.labelSortState.selectedValues.labelChangeSort === 'none'
    && state.labelSortState.selectedValues.labelPriceSort === 'desc'
    && state.labelSortState.persisted.field === 'price'
    && state.labelSortState.persisted.direction === 'desc';
  const labelRenameUsable = state.labelRenameState.editModeShown
    && state.labelRenameState.duplicateRejected
    && state.labelRenameState.activeLabel === '核心观察'
    && state.labelRenameState.title === '核心观察'
    && state.labelRenameState.buttonText === '编辑'
    && state.labelRenameState.stockCount === 1
    && state.labelRenameState.oldMissing
    && state.labelRenameState.sort?.field === 'score'
    && state.labelRenameState.sort?.direction === 'desc'
    && state.labelRenameState.oldSortMissing;
  const favoriteChangeUsable = JSON.stringify(state.favoriteChangeState.before.map(item => item.text)) === JSON.stringify(['评分 82','CAN 81','累 +10.00%','今 -1.00%'])
    && JSON.stringify(state.favoriteChangeState.after.map(item => item.text)) === JSON.stringify(['评分 82','CAN 81','累 +20.00%','今 +2.00%'])
    && state.favoriteChangeState.before[2].className === 'up'
    && state.favoriteChangeState.before[3].className === 'down'
    && state.favoriteChangeState.baseAfterRefresh === 10
    && state.favoriteChangeState.addedAtAfterRefresh === '2026-08-01T01:00:00.000Z'
    && state.favoriteChangeState.preservedBase === 10
    && state.favoriteChangeState.independentBase === 15;
  const labelListUsable = state.refreshedLabelText.includes('评分 82')
    && !state.refreshedLabelMetrics.text.includes('线上搜索')
    && state.refreshedLabelMetrics.height > 0 && state.refreshedLabelMetrics.height < 90
    && JSON.stringify(state.refreshedLabelMetrics.ratingTexts) === JSON.stringify(['评分 82','CAN 81'])
    && state.refreshedLabelMetrics.scoreMovedToReturns
    && state.refreshedLabelMetrics.returnsSingleLine
    && Math.abs(state.refreshedLabelMetrics.splitAlignment.ratingLeft - state.refreshedLabelMetrics.splitAlignment.returnsLeft) < 1
    && Math.abs(state.refreshedLabelMetrics.splitAlignment.changeRight - state.refreshedLabelMetrics.splitAlignment.returnsRight) < 1
    && state.refreshedLabelMetrics.splitAlignment.gap > 10
    && state.refreshedLabelMetrics.stateTexts[0] === '短线'
    && state.refreshedLabelMetrics.stateTexts.length === 4
    && state.refreshedLabelMetrics.stateClasses.every(value => /b-(red|amber|green|blue|purple)/.test(value))
    && state.contextMenuState.visible
    && /置顶|从当前标签删除/.test(state.contextMenuState.actions)
    && state.contextMenuState.pinnedText.includes('置顶')
    && state.contextMenuState.pinnedBackground === 'rgb(239, 246, 255)'
    && state.contextMenuState.pinnedBorder === 'rgb(37, 99, 235)'
    && state.contextDeleteState.includes('暂无股票')
    && /评分[\s\S]*82/.test(state.tableScoreState)
    && state.tableScoreState.includes('R24')
    && state.tableScoreState.includes('同行强度')
    && !state.tableScoreState.includes('已突破');
  const reportUsable = state.reportState.active
    && state.reportState.planTab && state.reportState.termsTab && state.reportState.episodePage
    && state.reportState.survivesPendingSearch
    && state.reportState.survivesInFlightSearch
    && state.reportState.hasBrowserButton
    && state.reportState.initial.includes('全局收盘报告')
    && state.reportState.initial.includes('方案A测试')
    && state.reportState.initial.includes('方案B测试')
    && state.reportState.initial.includes('推荐时价格')
    && state.reportState.initial.includes('当日收盘')
    && state.reportState.initial.includes('手工收藏测试')
    && state.reportState.initial.includes('重点收藏测试')
    && state.reportState.initial.includes('触发观察')
    && state.reportState.initial.includes('扣费收益')
    && !state.reportState.initial.includes('排除重点关注和personal')
    && state.reportState.initial.includes('10.20')
    && state.reportState.momentum.includes('方案B测试')
    && !state.reportState.momentum.includes('方案A测试')
    && state.reportState.best.includes('方案B测试')
    && !state.reportState.best.includes('方案A测试')
    && state.reportState.warning.includes('逐日资金明细缺失')
    && state.reportState.browserOpenCount === 2
    && state.reportState.browserRequests[1]?.revision === 0
    && state.reportState.generateCount === 1;
  await win.webContents.executeJavaScript(`(() => {
    labels = ['保留','批量一','批量二'].map(name=>({name,stocks:[{code:'600172',name:'黄河旋风'}]}));
    activeLabel = '保留';
    labelEditMode = false;
    renderLabels();
    const id = key=>document.getElementById(key);
    id('manageLabels').click();
    const del = id('deleteLabels');
    const all = id('selectAllLabels');
    if(!del.disabled) throw Error('Empty deletion enabled');
    all.click();
    if(document.querySelectorAll('[data-bulk-label]:checked').length!==3) throw Error('Select all failed');
    del.click();
    document.querySelector('[data-bulk-label="保留"]').click();
    if(!all.indeterminate || del.dataset.confirmDelete) throw Error('Changed selection still armed');
    del.click();
    if(labels.length!==3) throw Error('No confirmation');
    del.click();
    if(labels.length!==1 || labels[0].name!=='保留' || labels[0].stocks.length!==1) throw Error('Wrong labels removed');
    id('manageLabels').click();
    all.click();
    id('manageLabels').click();
    if(labels.length!==1 || document.querySelector('[data-bulk-label]')) throw Error('Cancel failed');
    id('manageLabels').click();
    all.click();
    del.click();
    del.click();
    if(labels.length || activeLabel || id('labelList').children.length) throw Error('Delete all failed');
  })()`);
  const abnormalUiState = await win.webContents.executeJavaScript(`(() => {
    detailHistoryCache.set('688041', {
      history: [{ date: '2026-08-10', close: 80 }, { date: '2026-08-11', close: 88 }, { date: '2026-08-12', close: 98 }, { date: '2026-08-13', close: 114 }],
      analysis: {
        tradeDate: '2026-08-13', latestTradeDate: '2026-08-13', latestPrice: 114, score: 86, verdict: '可关注',
        ma5: 105, ma10: 101, ma20: 97, ma30: 94, ma60: 89, maAlignment: '多头排列',
        return5: 14, return20: 22, return60: 36, volume: '温和放量', volumeRatio: 3.3,
        entry: '回踩确认介入', exit: '跌破MA10离场', entryWindow: '1-3日', exitWindow: '1-2周',
        entryAssessment: { allowed: true, status: '突破确认', tone: 'positive', summary: '放量突破' }
      }
    });
    const abStock = {
      code: '688041', name: '海光信息', industry: '半导体', sector: '半导体',
      price: 114.0, prevClose: 98.0, open: 102.5, high: 115.0, low: 102.0,
      changePct: 16.33, amplitude: 13.27, snapshotVolumeRatio: 3.3, turnoverRate: 9.8, floatMarketCap: 2500e8,
      mainNetInflow: 3.8e8, mainNetPct: 11.6, signal: '突破确认', signalScore: 89, score: 89, technicalScore: 86,
      holdingPeriod: '短期', newsLabel: '消息确认'
    };
    abStock.abnormalMovement = resolveStockAbnormalMovement(abStock, detailHistoryCache.get('688041'));
    const recCardHtml = recommendationCardHtml(abStock, false);
    const savedLabels = structuredClone(labels);
    labels.unshift({ name: '异动测试池', stocks: [labelStockSnapshot(abStock)] });
    activeLabel = '异动测试池';
    renderLabels();
    const favBadge = document.querySelector('#labelStocks [data-detail-code="688041"] .abnormal-badge');
    const favBadgeText = favBadge?.textContent?.trim() || '';
    const favIsPolicyTriggered = Boolean(favBadge?.classList?.contains('abnormal-policy-triggered'));
    stocks = [abStock];
    activeDetailCode = '688041';
    renderDetailPanel();
    renderHistoryAnalysis(abStock, detailHistoryCache.get('688041'));
    const detailHeaderBadge = document.querySelector('#detailPanel [data-detail-abnormal-badge="688041"] .abnormal-badge')?.textContent?.trim() || '';
    const detailAbnormalText = document.querySelector('#detailPanel [data-abnormal-panel-for="688041"]')?.innerText || '';
    const detailMacroText = document.querySelector('#detailPanel .macro-leader-section')?.textContent || '';
    const hasRedesignedLayout = Boolean(document.querySelector('#detailPanel .detail-quote-card')) &&
      Boolean(document.querySelector('#detailPanel .detail-hero-card')) &&
      Boolean(document.querySelector('#detailPanel .detail-quick-nav'));
    const toggleBtn = document.querySelector('#detailPanel [data-detail-toggle-all]');
    toggleBtn?.click();
    const expandedAll = [...document.querySelectorAll('#detailPanel [data-history-for="688041"] details.cycle-fold')].every(d => d.open);
    toggleBtn?.click();
    const collapsedAll = [...document.querySelectorAll('#detailPanel [data-history-for="688041"] details.cycle-fold')].every(d => !d.open);
    labels = savedLabels;
    activeLabel = labels[0]?.name || '';
    return {
      recHasYi: recCardHtml.includes('abnormal-policy-triggered') && recCardHtml.includes('>异<'),
      favHasYi: favBadgeText === '异' && favIsPolicyTriggered,
      detailHasYi: detailHeaderBadge === '异',
      detailPanelComplete: hasRedesignedLayout && expandedAll && collapsedAll && detailAbnormalText.includes('政策风控异动监测与触发距离测算') && detailAbnormalText.includes('差多少触发政策监控异动') && detailAbnormalText.includes('连续3日异常波动') && detailMacroText.includes('大盘资金流向 · 市场情绪 · 模块与龙头身位联动')
    };
  })()`);
  const abnormalUiUsable = abnormalUiState.recHasYi && abnormalUiState.favHasYi && abnormalUiState.detailHasYi && abnormalUiState.detailPanelComplete;
  const pushConfigUiState = await win.webContents.executeJavaScript(`(async () => {
    const wait = (ms) => new Promise(r => setTimeout(r, ms));
    const btn = document.getElementById('pushConfigBtn');
    if (!btn) return { ok: false, reason: 'missing btn' };
    btn.click();
    await wait(80);
    const modal = document.getElementById('pushConfigModal');
    const opened = modal && !modal.classList.contains('hidden');
    const initialListText = document.getElementById('pushSendKeyList')?.textContent || '';
    const showsInitialKey = initialListText.includes('SCT123456MockTestKeyAbCd');
    const showsScheduleTime = document.getElementById('pushScheduleTime')?.value === '09:12';
    const taskBarText = document.getElementById('pushTaskStatusBar')?.textContent || '';
    const showsTaskStatus = taskBarText.includes('交易日 09:12') &&
      taskBarText.includes('下次推送 2027-01-04 09:12') &&
      taskBarText.includes('已跳过 01-01 元旦') &&
      !taskBarText.includes('下次执行 2027-01-01');
    const gridRect = document.querySelector('#pushConfigModal .push-global-grid')?.getBoundingClientRect();
    const noGlobalGridOverflow = gridRect ? [...document.querySelectorAll('#pushConfigModal .push-global-grid > *')].every(el => el.getBoundingClientRect().right <= gridRect.right + 1) : false;

    // Add second key
    document.getElementById('pushKeyNameInput').value = '备用Max通道';
    document.getElementById('pushKeyValueInput').value = 'scx-99999-FakeUiSmokeKey123456';
    document.getElementById('submitPushKeyBtn').click();
    await wait(80);
    const countAfterAdd = document.querySelectorAll('#pushSendKeyList .push-key-row').length;

    // Edit second key
    const editBtns = document.querySelectorAll('#pushSendKeyList [data-push-edit]');
    editBtns[1]?.click();
    await wait(40);
    document.getElementById('pushKeyNameInput').value = '备用Max-已改';
    document.getElementById('submitPushKeyBtn').click();
    await wait(80);
    const editedVisible = (document.getElementById('pushSendKeyList')?.textContent || '').includes('备用Max-已改');

    // Test first key
    document.querySelector('#pushSendKeyList [data-push-test]')?.click();
    await wait(80);
    const testOkText = document.getElementById('pushConfigStatus')?.textContent || '';

    // Duplicate SendKey should be rejected without adding
    document.getElementById('pushKeyNameInput').value = '重复通道';
    document.getElementById('pushKeyValueInput').value = 'SCT123456MockTestKeyAbCd';
    document.getElementById('submitPushKeyBtn').click();
    await wait(40);
    const dupRejected = (document.getElementById('pushConfigStatus')?.textContent || '').includes('已存在') &&
      document.querySelectorAll('#pushSendKeyList .push-key-row').length === 2;

    // Delete second key
    const delBtns = document.querySelectorAll('#pushSendKeyList [data-push-delete]');
    delBtns[1]?.click();
    await wait(80);
    const countAfterDelete = document.querySelectorAll('#pushSendKeyList .push-key-row').length;

    // Close modal
    document.getElementById('closePushConfigModal').click();
    await wait(40);
    const closed = modal.classList.contains('hidden');

    return {
      ok: opened && showsInitialKey && showsScheduleTime && showsTaskStatus && noGlobalGridOverflow && countAfterAdd === 2 && editedVisible && dupRejected && testOkText.includes('测试推送已发送') && countAfterDelete === 1 && closed,
      opened, showsInitialKey, showsScheduleTime, showsTaskStatus, noGlobalGridOverflow, countAfterAdd, editedVisible, dupRejected, testOkText, countAfterDelete, closed
    };
  })()`);
  const pushConfigUiUsable = Boolean(pushConfigUiState?.ok) && pushSaveCalls >= 3 && pushTestCalls >= 1;
  const cycleHubUiState = await win.webContents.executeJavaScript(`(async () => {
    const wait = (ms) => new Promise(r => setTimeout(r, ms));
    const date = document.getElementById('cycleDate');
    const savedDate = date.value;
    date.value = '2026-08-14';
    date.dispatchEvent(new Event('change'));
    document.querySelector('[data-cycle="1"]').click();
    await wait(50);
    const pulseBar = document.getElementById('cycleLivePulseBar');
    const pulseVisibleLive = pulseBar && !pulseBar.classList.contains('hidden') && pulseBar.querySelectorAll('.cycle-pulse-tile').length === 3;
    const pulseUpColor = pulseBar?.querySelector('.cycle-pulse-tile .up') ? getComputedStyle(pulseBar.querySelector('.cycle-pulse-tile .up')).color : '';
    const legacyRemoved = !document.getElementById('noticeStudy') && !document.getElementById('openingStudy') && !document.getElementById('intradayWatch');
    document.querySelector('[data-cycle="20"]').click();
    await wait(30);
    const pulseHiddenMid = pulseBar && pulseBar.classList.contains('hidden');
    document.querySelector('[data-cycle="1"]').click();
    await wait(30);

    document.getElementById('openCycleHubBtn').click();
    await wait(60);
    const modal = document.getElementById('cycleHubModal');
    const hubOpened = modal && !modal.classList.contains('hidden');
    const cols = document.querySelectorAll('#cycleHubBody .hub-cycle-col').length;
    const hubText = document.getElementById('cycleHubBody')?.textContent || '';
    const hasAllThree = cols === 3 && hubText.includes('短线 T+1') && hubText.includes('中线 T+20') && hubText.includes('长线 T+60');

    modal.querySelector('[data-hub-tab="watch"]')?.click();
    await wait(40);
    const watchTabText = document.getElementById('cycleHubBody')?.textContent || '';
    const watchShowsSample = watchTabText.includes('跟踪样本');
    const hubUpColor = document.querySelector('#cycleHubBody .hub-card-price .up') ? getComputedStyle(document.querySelector('#cycleHubBody .hub-card-price .up')).color : '';

    const search = document.getElementById('hubWatchSearch');
    let searchNodePreserved = false;
    if (search) {
      search.value = '不存在代码999';
      search.dispatchEvent(new Event('input', { bubbles: true }));
      await wait(40);
      searchNodePreserved = document.getElementById('hubWatchSearch') === search;
    }
    const watchEmptyFiltered = (document.getElementById('cycleHubBody')?.textContent || '').includes('暂无实时异动标的');

    document.getElementById('closeCycleHubModal').click();
    await wait(40);
    const hubClosed = modal.classList.contains('hidden');
    date.value = savedDate;
    date.dispatchEvent(new Event('change'));
    return {
      ok: legacyRemoved && pulseVisibleLive && pulseHiddenMid && hubOpened && hasAllThree && watchShowsSample && searchNodePreserved && watchEmptyFiltered && hubClosed && pulseUpColor === 'rgb(220, 38, 38)' && hubUpColor === 'rgb(220, 38, 38)',
      legacyRemoved, pulseVisibleLive, pulseHiddenMid, hubOpened, cols, hasAllThree, watchShowsSample, searchNodePreserved, watchEmptyFiltered, hubClosed, pulseUpColor, hubUpColor
    };
  })()`);
  const cycleHubUiUsable = Boolean(cycleHubUiState?.ok);
  const toolbarAndHistoryState = await win.webContents.executeJavaScript(`(async () => {
    const wait = (ms) => new Promise(r => setTimeout(r, ms));
    const tableRect = document.getElementById('tableView').getBoundingClientRect();
    const rightIds = ['simulationView', 'reportView', 'pushHistoryBtn', 'pushConfigBtn'];
    const rects = rightIds.map(id => document.getElementById(id).getBoundingClientRect());
    const rowWidth = document.querySelector('.toolbar-actions-row')?.getBoundingClientRect().width || 0;
    const sameRowRight = rects.every(r => Math.abs(r.top - tableRect.top) <= 8) && rects[0].left >= tableRect.right - 2;
    const debugRects = { rowWidth, table: { top: tableRect.top, right: tableRect.right }, right: rects.map((r,i)=>({ id:rightIds[i], top:r.top, left:r.left, right:r.right, width:r.width })) };

    document.getElementById('pushHistoryBtn').click();
    await wait(80);
    const modal = document.getElementById('pushHistoryModal');
    const opened = modal && !modal.classList.contains('hidden');
    const itemCount = document.querySelectorAll('#pushHistoryList .push-history-item').length;
    const listOnlyTitleAndCopy = [...document.querySelectorAll('#pushHistoryList .push-history-item')].every(el => {
      const btns = el.querySelectorAll('button');
      return btns.length === 1 && btns[0].textContent.trim() === '复制链接' && !el.querySelector('.market-signal');
    });
    const noFavoritesOnlyFilter = !document.querySelector('#pushHistoryModal [data-ph-filter="favorites-only"]');
    const sentBgOk = getComputedStyle(document.querySelector('#pushHistoryList .push-history-item.is-sent')).backgroundColor === 'rgb(240, 253, 244)';
    const failedBgOk = getComputedStyle(document.querySelector('#pushHistoryList .push-history-item.is-failed')).backgroundColor === 'rgb(254, 242, 242)';
    const viewerText = document.getElementById('pushHistoryViewer')?.textContent || '';
    const viewerBtns = [...document.querySelectorAll('#pushHistoryViewer button')].map(b => b.textContent.trim());
    const viewerHasActions = viewerBtns.includes('复制全文') && viewerBtns.includes('复制链接');
    const showsLink = viewerText.includes('https://sct.ftqq.com/readpush?id=12345&readkey=abcde');
    const showsContent = viewerText.includes('核心共振标的') && viewerText.includes('东鹏饮料') && viewerText.includes('605499') && viewerText.includes('¥114.35');

    document.querySelector('#pushHistoryList [data-copy-push-link]')?.click();
    await wait(40);
    document.getElementById('closePushHistoryModal').click();
    await wait(40);
    const closed = modal.classList.contains('hidden');
    return { ok: sameRowRight && opened && itemCount === 2 && listOnlyTitleAndCopy && noFavoritesOnlyFilter && sentBgOk && failedBgOk && viewerHasActions && showsLink && showsContent && closed, sameRowRight, debugRects, opened, itemCount, listOnlyTitleAndCopy, noFavoritesOnlyFilter, sentBgOk, failedBgOk, viewerHasActions, showsLink, showsContent, closed };
  })()`);
  const toolbarAndHistoryUsable = Boolean(toolbarAndHistoryState?.ok);
  if (state.title !== '股票观察助手' || state.heading !== state.title || !state.hasApi || !state.stockContainer || state.statusFixed !== 'fixed' || state.focusAfterAdd !== 'searchInput' || state.focusAfterDelete !== 'searchInput' || !inputsUsable || !desktopLayoutUsable || !backToTopUsable || !multiLabelUsable || !detailUsable || !detailClickQuoteUsable || !marketUsable || !liveNewsUsable || !chartUsable || !simulationUsable || !labelModalUsable || !labelSortUsable || !labelRenameUsable || !favoriteChangeUsable || !labelListUsable || !reportUsable || !abnormalUiUsable || !pushConfigUiUsable || !cycleHubUiUsable || !toolbarAndHistoryUsable || !browserReportUsable.title.includes('全局收盘报告') || !browserReportUsable.review || !browserReportUsable.plan || !browserReportUsable.terms || !browserReportUsable.hasRecommendation || reportLoadErrors.length || !state.fullMarketTaskState.status.includes('ERR_WORKER_OUT_OF_MEMORY') || state.fullMarketTaskState.button !== '恢复任务' || !state.fullMarketTaskState.commandUsable || errors.length) {
    console.error(JSON.stringify({ state, checks: { inputsUsable, desktopLayoutUsable, backToTopUsable, multiLabelUsable, detailUsable, detailClickQuoteUsable, marketUsable, liveNewsUsable, chartUsable, simulationUsable, labelModalUsable, labelSortUsable, labelRenameUsable, favoriteChangeUsable, labelListUsable, reportUsable, abnormalUiUsable, abnormalUiState, pushConfigUiUsable, pushConfigUiState, pushSaveCalls, pushTestCalls, cycleHubUiUsable, cycleHubUiState, toolbarAndHistoryUsable, toolbarAndHistoryState, browserReportUsable, reportLoadErrors }, errors }, null, 2));
    app.exit(1);
    return;
  }
  console.log(JSON.stringify({ state, errors }, null, 2));
  app.exit(0);
});
