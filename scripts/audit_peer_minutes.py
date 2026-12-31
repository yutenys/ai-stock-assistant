"""Retrospective price checks only. Never send these rows to the live ledger."""
import csv
import json
from pathlib import Path
import runpy
import sys

import duckdb

check = runpy.run_path(str(Path(__file__).with_name('verify-minute-parquet.py')))['check']


def timing(rows, daily, bid, slip):
    result = check(rows, daily)
    if 'error' in result:
        return result
    through = [t for t, _, _, low, _, shares, _, _ in rows
               if t > 570 and shares > 0 and low * (1 + slip) < bid - .5]
    if not through:
        return dict(error='no post-open cross')
    prior = confirmed = None
    for (t, close, shares, value), bar in zip(result['bars'],rows):
        if value is None:
            break
        if t > through[0] and shares > 0 and close * shares >= value and bar[5] > 0:
            if prior == t - 1:
                confirmed = t
                break
            prior = t
    return dict(first=through[0], last=through[-1], confirmed=confirmed,
                after=next((t for t in through if confirmed and t >= confirmed + 2), None),
                missing=result['missing'])


def audit(folder):
    root = Path('cache/overnight-history')
    with (folder/'versus-holdCarryFlow.csv').open(encoding='utf-8-sig') as f:
        keys = sorted({(r['entry'], r['code'], r['signal']) for r in csv.DictReader(f)
                       if r['state']=='added' and r['model'] not in ('washHold','holdQueue','holdRest')})
    output = []
    for day, code, signal in keys:
        ex = 'SH' if code.startswith('6') else 'SZ'
        files = list(root.rglob(f"{ex}-{day[:7].replace('-', '')}.parquet"))
        if len(files)!=1:
            output.append(dict(day=day,code=code,error='no unique archive'))
            continue
        daily = duckdb.execute("""select open,high,low,close,volume,amount from 'cache/multiyear/daily.parquet'
            where stock_code=? and date in (?,?) order by date""",[code,signal,day]).fetchall()
        if len(daily)!=2 or duckdb.execute("""select count(*) from 'cache/multiyear/adj_factor.parquet'
                where stock_code=? and ex_date>? and ex_date<=?""",[code,signal,day]).fetchone()[0]:
            output.append(dict(day=day,code=code,error='daily or adjustment'))
            continue
        rows = duckdb.execute("""select minute,open,high,low,close,shares,value_fen,flags
            from read_parquet(?) where symbol=? and date=? order by minute""",[str(files[0]),ex+code,day]).fetchall()
        bid = int(daily[0][3]*99+.0001)
        output.append(dict(day=day,code=code,bidFen=bid,
                           normal=timing(rows,daily[1],bid,.001),stress=timing(rows,daily[1],bid,.002)))
    (folder/'minute-price-audit.json').write_text(json.dumps(output,indent=2))
    print([r for r in output if 'normal' in r])


if __name__=='__main__':
    audit(Path(sys.argv[1]))
