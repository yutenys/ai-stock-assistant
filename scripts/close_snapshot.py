"""Provisional closing quotes, isolated from final BaoStock sessions."""
from concurrent.futures import ThreadPoolExecutor
import re
import requests
from collect_closes import ROOT, save, leaderboard


def batch(symbols):
    r = requests.get('https://qt.gtimg.cn/q='+','.join(symbols),timeout=15)
    r.raise_for_status()
    return {s[:2]+'.'+s[2:]:row.split('~') for s,row in
            re.findall(r'v_((?:sh|sz|bj)\d{6})="([^"]+)"',r.content.decode('gb18030','replace'))}


def snapshot(day, last):
    index = batch(['sh000001'])['sh.000001']
    stamp = index[30]
    if stamp[:8]!=day.replace('-','') or stamp[8:12]<'1500':
        return False
    leaderboard(last)
    symbols = [f'{market}{n:06d}' for market,start,end in [
        ('sh',600000,606000),('sh',688000,690000),('sz',1,5000),
        ('sz',300000,303000),('bj',920000,921000)] for n in range(start,end)]
    listing, bars = {}, {}
    with ThreadPoolExecutor(3) as pool:
        for rows in pool.map(batch,[symbols[i:i+400] for i in range(0,len(symbols),400)]):
            for code,v in rows.items():
                if len(v)<47 or v[2]!=code[3:] or '退市' in v[1] or v[30][:8]!=stamp[:8]:
                    continue
                active = float(v[5] or 0)>0 and float(v[36] or 0)>0
                if active and v[30][8:12]<'1500':
                    raise ValueError('Not closed '+code)
                listing[code]=[str(int(active)),v[1]]
                if active:
                    amount=v[35].split('/')[-1]
                    bars[code]=[day,v[5],v[33],v[34],v[3],v[4],float(v[36])*100,amount,
                                v[38],v[39],v[46],'',str(int('ST' in v[1])),'1']
    print('Tencent',day,len(listing),len(bars),flush=True)
    if len(bars)<5000:
        raise ValueError('Incomplete Tencent snapshot')
    save(ROOT/'provisional.json',dict(index=[day,index[5],index[33],index[34],index[3],
         float(index[36])*100,index[35].split('/')[-1]],listing=listing,bars=bars,stamp=stamp))
    return True
