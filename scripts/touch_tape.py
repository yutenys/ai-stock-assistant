"""Export reconciled minute bars for retrospective signal checks only."""
import json
import sys
from datetime import date
from itertools import groupby
from pathlib import Path

sys.path.insert(0, 'cache/research-python')
from audit_peer_minutes import check, duckdb


def export(day):
    folder = Path('data/minute-funds') / str(day)
    audit = json.loads((folder/'audit.json').read_bytes())
    assert audit['summary']['date'] == str(day)
    valid = {r['code']: r for r in audit['funds'] if r['semantics']=='cumulative-supported' and r['lastMatches']}
    daily = 'cache/multiyear/daily.parquet'
    prior = duckdb.execute('select max(date) from read_parquet(?) where date<?', [daily,day]).fetchone()[0]
    paired = dict(duckdb.execute("""select a.stock_code,a.close from read_parquet(?) a
        join read_parquet(?) b using(stock_code)
        where a.date=? and b.day=? and a.amount>=300000000 and b.stock_net>0 and b.sector_net>0
        and not exists(select 1 from 'cache/multiyear/adj_factor.parquet' x where x.stock_code=a.stock_code
            and x.ex_date>? and x.ex_date<=?)""",
        [daily,f'cache/multiyear/aligned-{prior.year}.parquet',prior,prior,prior,day]).fetchall())
    refs = {r[0]:r[1:] for r in duckdb.execute('select stock_code,open,high,low,close,volume,amount from read_parquet(?) where date=?',[daily,day]).fetchall()}
    for ex in ('SH','SZ'):
        archive, = Path('cache/overnight-history').rglob(f'{ex}-{day:%Y%m}.parquet')
        codes = sorted(c for c in valid.keys() & paired.keys() & refs.keys() if c.startswith(('60','68') if ex=='SH' else ('00','30')))
        rows = duckdb.execute("""select right(symbol,6),minute,open,high,low,close,shares,value_fen,flags
            from read_parquet(?) where date=? and right(symbol,6) in (select unnest(?)) order by symbol,minute""",
            [str(archive),day,codes]).fetchall()
        for code, group in groupby(rows,lambda r:r[0]):
            bars = check([r[1:] for r in group],refs[code])
            if 'error' in bars:
                continue
            raw = json.loads((folder/(code+'.json')).read_bytes())['raw']['data']
            lines = raw['klines']
            if raw['code']!=code or len(lines)!=240 or float(lines[-1].split(',')[1])!=float(valid[code]['dailyRaw'].split(',')[1]):
                continue
            unit = 1 if code.startswith('688') else 100
            prices = [f'{t//60:02}{t%60:02} {p} {v/unit} {a}' for t,p,v,a in bars['bars'] if a is not None]
            print(json.dumps(dict(code=code,prev=paired[code],prices=prices,flows=lines)))


if __name__=='__main__':
    export(date.fromisoformat(sys.argv[1]))
