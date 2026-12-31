const { composite } = require('../lib/composite-analysis');
const input = require('node:readline').createInterface({input:process.stdin});
input.on('line', line=>{
  const [date,h,advance,rows] = JSON.parse(line);
  const market = {weak:advance<1/2.3,strong:advance>1.3/2.3,label:'分化'};
  const results = rows.map(([price,changePct,peRatio,profitGrowth,net,sector,volumeRatio,...averages])=>{
    const ma = Object.fromEntries([5,10,20,30,60,120].map((d,i)=>['ma'+d,averages[i]]));
    const model = composite({
      analysis:{tradeDate:date,observationPhase:{phase:'closed'},volumeRatio,...ma},
      quote:{tradeDate:date,price,changePct,peRatio},market,
      sector:{capitalTradeDate:date,mainNetInflow:sector},
      financial:{rows:[{profitGrowth}]},flow:{current:{tradeDate:date,mainNetInflow:net}}
    });
    return model.scores[({1:'短线',20:'波段',60:'中长线'})[h]].score;
  });
  console.log(JSON.stringify(results));
});
