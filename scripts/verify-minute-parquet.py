"""Match unadjusted minute data to the independent daily ledger before retrospective use."""
from datetime import date
from pathlib import Path
import json
import sys
import duckdb

REVISION='872912736ee7ff2925d3cb4dc382838877505d9f'


def check(rows,daily):
    expected=[*range(570,691),*range(781,901)]
    if [r[0] for r in rows]!=expected:
        return dict(error='incomplete or duplicate minutes')
    o,h,l,c,volume,amount=daily
    if (rows[0][1],max(r[2] for r in rows),min(r[3] for r in rows),rows[-1][4])!=tuple(round(x*100) for x in (o,h,l,c)):
        return dict(error='ohlc')
    delta=sum(r[5] for r in rows)-volume
    if delta or any(r[7]&36 or r[5]<0 for r in rows):
        return dict(error='volume',shareDelta=delta)
    bars=[]
    shares=value=missing=0
    for t,_,_,_,close,v,money,flags in rows:
        shares+=v
        if money is None or flags&18:
            missing+=1
        else:
            value+=money
        # A cumulative average cannot be recovered after any missing turnover.
        bars.append([t,close/100,shares,None if missing else value/100])
    return dict(bars=bars,missing=missing,amountDelta=None if missing else round(value/100-amount,2))


def run(day,archive=None):
    folder=Path('cache/overnight-history')/day.isoformat()
    codes=list(json.loads((folder/'flow-check.json').read_text()))
    daily=duckdb.execute("""select stock_code,open,high,low,close,volume,amount
        from 'cache/multiyear/daily.parquet' where date=?""",[day]).fetchall()
    reference={r[0]:r[1:] for r in daily}
    if not reference and (Path('cache/cycle-updates')/str(day)).is_dir():
        from cycle_overlay import ROOT,read,session
        source=ROOT/str(day)
        if (source/'universe.json').exists():
            listing=read(source/'universe.json')
            bars={}
            for path in (source/'cross.json',source/'bars.json'):
                if path.exists():
                    bars.update(read(path))
        else:
            snapshot=read(source/'snapshot.json')
            listing,bars=snapshot['listing'],snapshot['bars']
        reference={r[0]:r[2:6]+r[7:9] for r in session(str(day),listing,bars)}
    by_code={c:[] for c in codes}
    files=[str((archive or folder)/f'{ex}-{day:%Y%m}.parquet') for ex in ('SH','SZ')]
    for symbol,*r in duckdb.execute("""select symbol,minute,open,high,low,close,shares,value_fen,flags
        from read_parquet(?) where date=? and right(symbol,6) in (select unnest(?)) order by minute""",
        [files,day,codes]).fetchall():
        code=symbol[2:]
        if symbol[:2]==('SH' if code.startswith('6') else 'SZ'):
            by_code[code].append(r)
    result={c:check(rows,reference[c]) if c in reference else dict(error='missing daily') for c,rows in by_code.items()}
    (folder/'verified-minute.json').write_text(json.dumps(dict(date=str(day),revision=REVISION,stocks=result),allow_nan=False))
    print('matched',sum('bars' in v for v in result.values()),'missing turnover',sum(v.get('missing',0) for v in result.values()))


if __name__=='__main__':
    run(date.fromisoformat(sys.argv[1]),Path(sys.argv[2]) if len(sys.argv)>2 else None)
