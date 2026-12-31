"""Resumable exchange session collection. One anonymous BaoStock connection per worker."""
import json
import os
import re
import sys
import socket
import requests
from pathlib import Path
from datetime import datetime, timedelta, timezone
from concurrent.futures import ProcessPoolExecutor
sys.path.insert(0,'cache/research-python')

ROOT = Path('cache/cycle-updates')
FIELDS = 'date,open,high,low,close,preclose,volume,amount,turn,peTTM,pbMRQ,psTTM,isST,tradestatus'
START = '2026-12-19'


def save(path, obj):
    path.parent.mkdir(parents=True,exist_ok=True)
    tmp = path.with_suffix('.tmp')
    tmp.write_text(json.dumps(obj,ensure_ascii=False),encoding='utf8')
    os.replace(tmp,path)


def connect():
    import baostock as bs
    socket.setdefaulttimeout(35)
    if bs.login().error_code!='0':
        raise RuntimeError('BaoStock login failed')


def records(query):
    rows = []
    while query.error_code=='0' and query.next():
        rows.append(query.get_row_data())
    if query.error_code!='0':
        raise RuntimeError(query.error_msg)
    return rows


def fetch(job):
    import baostock as bs
    code,start,end = job
    rows = records(bs.query_history_k_data_plus(code,FIELDS,start_date=start,end_date=end,adjustflag='3'))
    return code,rows


def equities(stocks):
    return {c:v for c,v in stocks.items() if re.fullmatch(r'sh\.6\d{5}|sz\.[03]0\d{4}',c)}


def leaderboard(day):
    path = ROOT/day/'lhb.json'
    if path.exists():
        return
    params = dict(reportName='RPT_DAILYBILLBOARD_DETAILSNEW',columns='ALL',pageSize=500,pageNumber=1,
                  filter=f"(TRADE_DATE='{day}')")
    result = requests.get('https://datacenter-web.eastmoney.com/api/data/v1/get',
                          params=params,timeout=15).json()['result']
    if not result or result['pages']!=1 or len(result['data'])!=result['count']:
        raise ValueError('Incomplete leaderboard '+day)
    net = {}
    for row in result['data']:
        if row['TRADE_DATE'][:10]!=day:
            raise ValueError('Wrong leaderboard date')
        code = row['SECURITY_CODE']
        value = float(row['BILLBOARD_NET_AMT'])
        net[code] = min(net.get(code,value),value)
    save(path,net)


def collect():
    import baostock as bs
    today = datetime.now(timezone(timedelta(hours=8))).date().isoformat()
    ROOT.mkdir(exist_ok=True,parents=True)
    connect()
    index = records(bs.query_history_k_data_plus('sh.000001','date,open,high,low,close,volume,amount',
                    start_date=START,end_date=today,adjustflag='3'))
    if not index:
        raise RuntimeError('No published index closes')
    dates = [r[0] for r in index]
    save(ROOT/'index.json',index)
    missing = {}
    for d in dates:
        path = ROOT/d/'universe.json'
        if not path.exists():
            listing = records(bs.query_all_stock(d))
            stocks = equities({c:[status,name] for c,status,name in listing})
            if len(stocks)<5000:
                raise RuntimeError('Incomplete listing '+d)
            save(path,stocks)
        stocks = equities(json.loads(path.read_text(encoding='utf8')))
        done = json.loads((ROOT/d/'bars.json').read_text()) if (ROOT/d/'bars.json').exists() else {}
        for code,(status,_) in stocks.items():
            if status=='1' and code not in done:
                missing.setdefault(code,d)
        print(d,len(stocks),len(done),flush=True)
    bs.logout()
    for d in dates[:-1]:
        leaderboard(d)
    if not missing:
        return
    bars = {d:json.loads((ROOT/d/'bars.json').read_text()) if (ROOT/d/'bars.json').exists() else {} for d in dates}
    jobs = [(c,start,dates[-1]) for c,start in sorted(missing.items())]
    with ProcessPoolExecutor(max_workers=4,initializer=connect) as pool:
        for i,(code,rows) in enumerate(pool.map(fetch,jobs),1):
            for row in rows:
                if row[0] in bars and row[-1]=='1' and float(row[6] or 0)>0:
                    bars[row[0]][code]=row
            if i%200==0 or i==len(jobs):
                for d,items in bars.items():
                    if d>=min(missing.values()):
                        save(ROOT/d/'bars.json',items)
                print(i,len(jobs),flush=True)


if __name__=='__main__':
    collect()
