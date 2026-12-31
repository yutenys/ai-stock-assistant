"""Build auditable stock/session joins. No current membership or forward fills."""
import json
import sys
from pathlib import Path

sys.path.insert(0, 'cache/research-python')
import duckdb as db
import pandas as pd

ROOT = Path('cache/multiyear')


def inventory():
    return {str(path.relative_to(ROOT)): [info.st_size, info.st_mtime_ns]
            for folder in ('sina','sina-industries','sina-csrc')
            for path in (ROOT/folder).glob('*.csv') for info in [path.stat()]}


def industry_panel(folder, dates):
    names = json.loads((folder/'names.json').read_text(encoding='utf8'))
    frames = []
    for code in names:
        path = folder/f'{code}.csv'
        if path.exists():
            frame = pd.read_csv(path, parse_dates=['day'])
            if not frame.industry.eq(code).all() or frame.day.duplicated().any():
                raise ValueError(path)
            frames.append(frame)
    data = pd.concat(frames,ignore_index=True)
    panel = data.pivot(index='day', columns='industry', values='r0_net').reindex(index=dates,columns=names)
    coverage = pd.DataFrame({'rows':panel.count(), 'nonzero':panel.ne(0).where(panel.notna()).sum(),
                             'name':pd.Series(names)})
    coverage.to_csv(folder/'coverage.tsv',sep='\t')
    print(folder,len(names),len(data),len(panel.dropna(how='all')),flush=True)
    return data, panel


def prepare():
    manifest = ROOT/'flow-inventory.json'
    manifest.unlink(missing_ok=True)
    sources = inventory()
    db.sql("set threads=3")
    db.sql("set memory_limit='1200MB'")
    db.sql(f"set temp_directory='{ROOT}/tmp'")
    dates = pd.to_datetime(db.sql(f"""select date from '{ROOT}/index_daily.parquet'
        where index_code='000001' and date >= '2015-01-01' order by date""").df().date)
    _, panel = industry_panel(ROOT/'sina-industries', dates)
    valid = panel.notna() & panel.ne(0)
    breadth = panel.gt(0).sum(axis=1) / valid.sum(axis=1)
    breadth.where(valid.sum(axis=1) >= 44).to_csv(ROOT/'sector-breadth.csv', index_label='day',header=['breadth'])
    csrc, _ = industry_panel(ROOT/'sina-csrc', dates)
    # Match contemporaneous total flow, not main flow; reject ambiguous or zero amounts.
    db.register('categories', csrc)
    db.sql("""create temp table mapping as select day, round(netamount*1000)::bigint as key_amount,
        min(industry) as industry, min(r0_net) as sector_net from categories
        where netamount<>0 group by 1,2 having count(*)=1""")
    db.sql(f"""copy (select * from read_csv('{ROOT}/sina/*.csv', header=true,auto_detect=false,
        columns={{'code':'varchar','day':'date','trade':'double','r0_net':'double','cate_na':'double'}}))
        to '{ROOT}/raw-sina.parquet' (format parquet,compression zstd)""")
    annual = []
    by_code = []
    for year in range(2015,2027):
        db.sql(f"""create or replace temp table joined as
          with prices as (select stock_code, date::date as day, close from '{ROOT}/daily.parquet'
            where date between '{year}-01-01' and '{year}-12-31' and volume>0 and open>0 and close>0),
          flows as (select * from '{ROOT}/raw-sina.parquet' where year(day)={year})
          select p.stock_code,p.day,s.code is not null as received,
                 abs(s.trade-p.close)<.005 as aligned, abs(s.trade/p.close-1) as relative_error,
                 case when aligned then nullif(s.r0_net,0) end as stock_net,
                 case when aligned then m.industry end as inferred,
                 case when aligned then nullif(m.sector_net,0) end as sector_net
          from prices p left join flows s on s.code=p.stock_code and s.day=p.day
          left join mapping m on m.day=p.day and m.key_amount=round(s.cate_na*1000)::bigint""")
        stats = db.sql(f"""select {year} as yr,count(*) as expected,count(distinct stock_code) as codes,
            countif(received) as received_rows,countif(aligned) as aligned_rows,
            countif(not received) as no_record,
            countif(not aligned and relative_error<=.005) as small_difference,
            countif(received and (relative_error>.005 or relative_error is null)) as other_difference,
            countif(aligned and stock_net is null) as no_direction,
            count(stock_net) as usable_stock,count(sector_net) as usable_sector,
            countif(stock_net is not null and sector_net is not null) as both_valid
            from joined""").df()
        annual.append(stats)
        by_code.append(db.sql("""select stock_code,count(*) as expected,countif(received) as received_rows,
            countif(aligned) as aligned_rows,count(stock_net) as usable_stock,
            count(sector_net) as usable_sector from joined group by 1""").df())
        print(stats.iloc[0].tolist(),flush=True)
        db.sql(f"""copy (select stock_code,day,stock_net,inferred,sector_net from joined
            where stock_net is not null or sector_net is not null)
            to '{ROOT}/aligned-{year}.parquet' (format parquet,compression zstd)""")
    coverage = pd.concat(annual)
    assert (coverage.expected == coverage[['no_record','small_difference','other_difference',
                                             'no_direction','usable_stock']].sum(axis=1)).all()
    coverage.to_csv(ROOT/'joined-coverage.csv',index=False)
    pd.concat(by_code).groupby('stock_code').sum().to_csv(ROOT/'coverage-by-code.csv')
    if sources != inventory():
        raise RuntimeError('Raw flows changed during preparation; rerun after collection')
    manifest.write_text(json.dumps(sources),encoding='utf8')


if __name__ == '__main__':
    prepare()
