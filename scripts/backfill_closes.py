"""Cross-check historical OHLCV against the final cumulative minute amount."""
import json
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime
import requests
from collect_closes import ROOT, equities, save


def read(path):
    return json.loads(path.read_text(encoding='utf8'))


def history(code):
    symbol=code.replace('.','')
    try:
        daily=requests.get('https://quotes.sina.cn/cn/api/json_v2.php/CN_MarketDataService.getKLineData',
            params=dict(symbol=symbol,scale=240,ma='no',datalen=12),timeout=10).json()
        rows={x['day']:x for x in daily}
        minutes=requests.get('https://web.ifzq.gtimg.cn/appstock/app/day/query?code='+symbol,timeout=10).json()
        result={}
        for x in minutes['data'][symbol]['data']:
            day=datetime.strptime(x['date'],'%Y%m%d').date().isoformat()
            if day not in rows or not x['data']:
                continue
            bar=rows[day]
            t,p,vol,*amounts=x['data'][-1].split()
            amount=amounts[0] if amounts else None
            if t<'1500' or float(p)!=float(bar['close']):
                continue
            if abs(float(vol)*100-float(bar['volume']))>100:
                if code.startswith('bj.'):
                    save(ROOT/day/(code+'-volume-conflict.json'),dict(sina=bar,tencent=x['data'][-1]))
                    result[day]=[day,bar['open'],bar['high'],bar['low'],p,x.get('prec'),None,None]
                continue
            result[day]=[day,bar['open'],bar['high'],bar['low'],p,x.get('prec'),bar['volume'],amount]
        return code,result
    except (ValueError,KeyError,TypeError,requests.RequestException):
        return code,{}


def backfill():
    dates=[x[0] for x in read(ROOT/'index.json')]
    snap=read(ROOT/'provisional.json')
    bj=[c for c in snap['bars'] if c.startswith('bj.')]
    extra={}
    missing=set()
    for d in dates:
        path=ROOT/d
        u=equities(read(path/'universe.json'))
        done=read(path/'bars.json') if (path/'bars.json').exists() else {}
        extra[d]=read(path/'cross.json') if (path/'cross.json').exists() else {}
        needed={c for c,v in u.items() if v[0]=='1'}|set(bj)
        missing.update(needed-done.keys()-extra[d].keys())
    print('Backfill',len(missing),flush=True)
    with ThreadPoolExecutor(4) as pool:
        for i,(code,data) in enumerate(pool.map(history,sorted(missing)),1):
            for d in dates:
                if d in data:
                    extra[d][code]=data[d]
            if i%100==0 or i==len(missing):
                for d in dates:
                    save(ROOT/d/'cross.json',extra[d])
                print(i,[len(x) for x in extra.values()],flush=True)


if __name__=='__main__':
    backfill()
