"""Export time-ordered raw bars and effective corporate actions for morning research."""
import sys
from pathlib import Path
from types import SimpleNamespace
from cycle_overlay import ROOT, Overlay, read
from replay_cycles import db

out=Path(sys.argv[1])
index=read(ROOT/'index.json')
for file in sorted(ROOT.glob('????-??-??/snapshot.json')):
    row=read(file)['index']
    if index[-1][0]<row[0]<=read(ROOT.parent/'cycle-signals.json')['date']:
        index.append(row)
db.sql("set threads=2")
db.sql("set memory_limit='900MB'")
db.sql(f"set temp_directory='{out.as_posix()}/work'")
for name in ['daily','valuation','fundamentals','adj_factor','index_daily']:
    db.sql(f"create view {name} as from 'cache/multiyear/{name}.parquet'")
study=SimpleNamespace(names={})
Overlay(study,index).attach(db)
import json
(out/'late.json').write_text(json.dumps({d:{k:[v.get('industry'),v.get('stockFlow'),v.get('sectorFlow')]
    for k,v in codes.items()} for d,codes in study.metadata.items()},allow_nan=False))
db.sql(f"""copy (select stock_code,ex_date::date,back_factor from adj_factor
    order by ex_date) to '{out.as_posix()}/actions.csv' (header false)""")
for y in range(2024, int(index[-1][0][:4])+1):
    db.sql(f"""copy (select d.date::date,d.stock_code,d.open,d.close,d.high,d.low,d.volume,v.is_st::int
        from daily d left join valuation v using(date,stock_code)
        where d.date>='2024-05-01' and year(d.date::date)={y} and d.volume>0 and d.open>0 and d.close>0
        and left(d.stock_code,1) in ('0','3','6') order by 1,2)
        to '{out.as_posix()}/bars-{y}.csv' (header false)""")
