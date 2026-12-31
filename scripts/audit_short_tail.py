"""Reconcile --tail fills against the prior control; never feed outcome data to ranking."""
import csv
import json
import sys
from pathlib import Path

import duckdb


def audit(folder, control):
    legs = json.loads((folder/'legs.json').read_text())
    trades = json.loads((control/'trailingstress-paired.json').read_text())
    expected = {(t['code'], t['signal']): t['base'] for t in trades if t['base']}
    if not legs or len(expected) != sum('net' in r for r in legs):
        raise ValueError('Incomplete control ledger')
    db = duckdb.connect(config={'threads': 2})
    db.execute("create view flow as from 'cache/multiyear/aligned-*.parquet'")
    db.execute("create view bars as from 'cache/multiyear/daily.parquet'")
    for r in legs:
        code, signal, entry = r['code'], r['signal'], r['entry']
        if 'net' in r:
            t = expected.pop((code, signal))
            if (entry != t['entry'] or r['exit'] != t['exit'] or
                    abs(r['net']*100-t['netPct']) > .000006 or
                    abs(r['net']-sum(r[k] for k in ('intraday','gap','remaining'))) > 1e-10):
                raise ValueError((code, signal))
        r['minuteFile'] = (Path('data/minute-funds')/entry/'observations'/(code+'.jsonl')).is_file()
        for prefix, day in [('signal',signal),('entry',entry)]:
            row = db.execute("""select (b.close-b.low)/nullif(b.high-b.low,0), b.close/b.open-1,
                f.stock_net, f.inferred, f.sector_net from bars b left join flow f
                on b.stock_code=f.stock_code and b.date=f.day
                where b.stock_code=? and b.date=?""",[code,day]).fetchone()
            for field, value in zip(('Location','Move','Net','Industry','Board'),row or [None]*5):
                r[prefix+field]=value
    if expected:
        raise ValueError('Unmatched fills')
    with (folder/'audit.csv').open('w',encoding='utf-8-sig',newline='') as file:
        writer=csv.DictWriter(file,fieldnames=list(dict.fromkeys(k for r in legs for k in r)))
        writer.writeheader()
        writer.writerows(legs)
    print(len(legs),'entries;',sum(r['minuteFile'] for r in legs),'with minute file')


if __name__=='__main__':
    audit(Path(sys.argv[1]), Path(sys.argv[2]))
