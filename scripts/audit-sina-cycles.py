"""Conditional trade attribution only. No inferred returns for missing flows."""
import json
import sys
from pathlib import Path

sys.path.insert(0, 'cache/research-python')
import duckdb as db

root = Path('cache/multiyear')
db.sql("set threads=3")
db.sql("set memory_limit='1GB'")
db.sql(f"set temp_directory='{root}/tmp'")
db.sql(f"""create temp table flows as
    select s.code, s.day, s.r0_net, s.cate_na,
           d.close > 0 and d.volume > 0 and abs(s.trade-d.close)<.005 as aligned
    from read_csv('{root}/sina/*.csv', types={{'code':'VARCHAR','day':'DATE',
          'r0_net':'DOUBLE','cate_na':'DOUBLE','trade':'DOUBLE'}}) s
    left join '{root}/daily.parquet' d on d.stock_code=s.code and d.date::date=s.day""")
db.sql(f"""create temp table sessions as select date::date as signal_day,
    lag(date::date) over(order by date) as prior_day from '{root}/index_daily.parquet'
    where index_code='000001'""")
report = db.sql("""select year(day) as yr,count(*) as downloaded,count(distinct code) as codes,
    countif(aligned) as matched,countif(aligned and r0_net<>0) as nonzero,
    countif(aligned and cate_na<>0) as category_nonzero
    from flows group by 1 order by 1""").df()
report.to_csv(root/'sina-coverage.csv',index=False)
print(report[['downloaded','matched','nonzero','category_nonzero']].sum())
result = {}
for key in ('1-liquid','1-bid','1-take15','1-broad15','1-broad30','20-defensive','60-defensive','60-pullback'):
    horizon = int(key.split('-')[0])
    trades = db.sql(f"""select case when not coalesce(aligned,false) or r0_net is null or r0_net=0
        then 'unknown' when r0_net>0 then 'in' else 'out' end as direction,
        count(*) as entries, round(100*avg((age={horizon} and net>0)::int),2) as wins,
        round(100*avg(net),3) as mean_net_pct
        from read_csv('{root}/all-{key}.csv',types={{'code':'VARCHAR'}}) t
        join sessions on t.signal=signal_day
        left join flows f on f.code=t.code and f.day=prior_day
        group by 1 order by 1""").df()
    result[key] = trades.to_dict('records')
    print(key, result[key])
(root/'sina-attribution.json').write_text(json.dumps(result,indent=2),encoding='utf8')
