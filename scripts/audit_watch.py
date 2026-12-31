"""Check post-review minute evidence. Never count a quote touch as an execution."""
import json
import re
import sys
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone
from pathlib import Path

CHINA = timezone(timedelta(hours=8))


def evidence(row, reviewed, ticks, now):
    stamp = datetime.fromisoformat(reviewed.replace('Z', '+00:00')).astimezone(CHINA)
    if row['tradeDate'] != stamp.date().isoformat():
        return 'date_mismatch'
    if not row.get('upperLimit') or not row.get('lowerLimit'):
        return 'missing_limits'
    if row['price'] >= row['upperLimit'] - .005:
        return 'sealed_at_review'
    times = [stamp.replace(second=0, microsecond=0)+timedelta(minutes=i) for i in range(6)]
    if not all('0930' <= t.strftime('%H%M') <= '1130' or '1300' <= t.strftime('%H%M') < '1457' for t in times):
        return 'session_boundary'
    if now < times[-1]+timedelta(minutes=1):
        return 'pending'
    wanted = [t.strftime('%H%M') for t in times]
    points = {}
    for line in ticks:
        t, p, v, *_ = line.split()
        if t in wanted:
            if t in points or not (float(p)>0 and float(v)>=0):
                return 'invalid_ticks'
            points[t] = float(p),float(v)
    if len(points) != len(wanted):
        return 'missing_ticks'
    volume = [points[t][1] for t in wanted]
    if any(b<a for a,b in zip(volume, volume[1:])):
        return 'invalid_ticks'
    for i,t in enumerate(wanted[1:],1):
        p = points[t][0]
        if (volume[i] > volume[i-1] and row['lowerLimit']+.005 < p < row['upperLimit']-.005
                and p*1.002 < row['price']-.005):
            return 'price_through'
    return 'not_observed'


def audit(item):
    import requests
    reviewed, row = item
    code = row['code']
    symbol = ('sh' if code.startswith('6') else 'bj' if code.startswith(('4','8','9')) else 'sz')+code
    try:
        data = requests.get('https://web.ifzq.gtimg.cn/appstock/app/day/query',
                            params={'code':symbol}, timeout=8).json()['data'][symbol]['data']
        day = row['tradeDate'].replace('-','')
        ticks = next((d['data'] for d in data if d['date']==day), [])
        status = evidence(row, reviewed, ticks, datetime.now(CHINA))
    except (requests.RequestException,KeyError,ValueError,TypeError) as exc:
        status = 'error:'+type(exc).__name__
    return dict(code=code, reviewed=reviewed, confirmed=row['confirmed'], status=status)


if __name__ == '__main__':
    day = datetime.strptime(sys.argv[1],'%Y-%m-%d').date().isoformat()
    ledger = Path('data/intraday-watch')/(day+'.jsonl')
    first = {}
    for line in ledger.read_text(encoding='utf8').splitlines():
        snapshot = json.loads(line)
        for row in snapshot['rows']:
            if re.fullmatch(r'\d{6}',row['code']):
                key = row['code'],row['confirmed']
                first.setdefault(key,(snapshot['reviewedAt'],row))
    with ThreadPoolExecutor(max_workers=3) as pool:
        for result in pool.map(audit,first.values()):
            print(json.dumps(result))
