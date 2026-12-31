"""Read-only union of frozen research data and verified closing sessions."""
import numpy as np
import pandas as pd
from collect_closes import ROOT, equities
from backfill_closes import read

BASE='2026-12-18'


def session(day,listing,bars):
    stocks=equities(listing)
    active={k for k,v in stocks.items() if v[0]=='1'}
    missing=active-bars.keys()
    if len(active)<5000 or missing:
        raise ValueError(f'{day}: missing {len(missing)} active quotes')
    for code in sorted(active):
        row=bars[code]
        op,high,low,close,prev,volume,amount=map(float,row[1:8])
        if (row[0]!=day or not 0<low<=min(op,close)<=max(op,close)<=high
                or not prev>0 or not volume>0 or not amount>0):
            raise ValueError(f'Invalid close {day} {code}')
        name=stocks[code][1]
        if len(row)==8:
            row=row+['','','','',int('ST' in name),'1']
        yield [code[3:],pd.Timestamp(day),op,high,low,close,prev,volume,amount,
               *[float(x) if x not in ('','--','-') else np.nan for x in row[8:11]],bool(int(row[12]))]


class Overlay:
    first_year=2026

    def __init__(self,study,index):
        self.study=study
        self.index=index
        self.coverage={}

    def attach(self,db):
        if str(db.sql("select max(date)::date from daily").fetchall()[0][0])!=BASE:
            raise ValueError('Frozen baseline changed')
        from cycle_factors import daily_factors
        rows,leaders,reports=[],[],[]
        self.study.metadata={}
        for ix in self.index:
            day=ix[0]
            folder=ROOT/day
            if (folder/'universe.json').exists():
                listing=read(folder/'universe.json')
                bars=read(folder/'cross.json') if (folder/'cross.json').exists() else {}
                if (folder/'bars.json').exists():
                    bars.update(read(folder/'bars.json'))
                source='BaoStock + Sina/Tencent'
            else:
                quote=read(folder/'snapshot.json')
                listing,bars=quote['listing'],quote['bars']
                source=quote.get('source','Tencent')
            self.study.names.update({c[3:]:v[1] for c,v in equities(listing).items()})
            current=list(session(day,listing,bars))
            info=daily_factors(day,current)
            self.study.metadata[day]=info
            rows.extend(current)
            financial=read(folder/'reports.json')
            for r in financial:
                if not r['SECUCODE'].endswith(('.SH','.SZ','.BJ')):
                    continue
                def ratio(key):
                    return r[key]/100 if r[key] is not None else None
                reports.append([r['SECURITY_CODE'],r['NOTICE_DATE'][:10],r['REPORTDATE'][:10],
                                ratio('WEIGHTAVG_ROE'),ratio('SJLTZ'),r['MGJYXJJE'],ratio('XSMLL')])
            sina=read(folder/'flows.json') if (folder/'flows.json').exists() else {}
            self.coverage[day]=dict(active=len(current),source=source,reports=len(financial),
                sinaSectors=sum(k.startswith('new_') for k in sina),
                rounded=sum(v.get('flowSource')=='大波浪（公开取整）' for v in info.values()),
                industries=len({v['industry'] for v in info.values() if v['industry']}),
                valuations=sum(v['pe'] is not None and v['pb'] is not None for v in info.values()),
                funds=sum('stockFlow' in v for v in info.values()),
                sectors=len({v['industry'] for v in info.values() if 'sectorFlow' in v}),
                sameDayTurn=sum('turnSource' in v for v in info.values()),
                missingTurn=sum(not np.isfinite(r[9]) for r in current))
            if day!=self.index[-1][0]:
                leaders.extend((k,pd.Timestamp(day),v) for k,v in read(folder/'lhb.json').items())
        self.leaders=pd.DataFrame(leaders,columns=['stock_code','dt','net'])
        if reports:
            db.register('new_reports',pd.DataFrame(reports,columns='stock_code pub_date stat_date roe yoy_pni ocf_ps gross_margin'.split()))
            db.sql("create or replace view fundamentals as from 'cache/multiyear/fundamentals.parquet' union all by name from new_reports")
        frame=pd.DataFrame(rows,columns='stock_code date open high low close prev volume amount turn pe_ttm pb_mrq is_st circ_mv'.split())
        index=pd.DataFrame(self.index,columns='date open high low close volume amount'.split())
        index['date']=pd.to_datetime(index.date)
        index['index_code']='000001'
        prior=db.sql("select stock_code,close from daily where date='2026-12-18' and volume>0").df().set_index('stock_code')
        factors=dict(db.sql('select stock_code,arg_max(back_factor,ex_date) from adj_factor group by 1').fetchall())
        adjustments=[]
        for date,part in frame.groupby('date'):
            old=prior.reindex(part.stock_code).set_axis(part.index)
            unchanged=(old.close-part.prev).abs()<.005
            for j in part.index[~unchanged & old.close.notna()]:
                code=part.at[j,'stock_code']
                factors[code]=factors.get(code,1)*old.at[j,'close']/part.at[j,'prev']
                adjustments.append((code,date,factors[code]))
            prior=frame.loc[part.index].set_index('stock_code')
        db.register('close_extension',frame)
        db.register('index_extension',index.astype({k:float for k in index.columns[1:7]}))
        for name,table in [('daily','close_extension'),('valuation','close_extension'),('index_daily','index_extension')]:
            db.sql(f"create or replace view {name} as from 'cache/multiyear/{name}.parquet' union all by name from {table}")
        if adjustments:
            db.register('factor_extension',pd.DataFrame(adjustments,columns=['stock_code','ex_date','back_factor']))
            db.sql("create or replace view adj_factor as from 'cache/multiyear/adj_factor.parquet' union all by name from factor_extension")
        print('Coverage',self.coverage,flush=True)

    def groups(self,year,dates,codes):
        from replay_cycles import flow_matrices
        stock=np.full((len(dates),len(codes)),np.nan,dtype='float32')
        sector=stock.copy()
        industry=np.zeros(stock.shape,dtype='int16')
        if year==self.first_year:
            n=sum(dates<=BASE)
            stock[:n],sector[:n],industry[:n]=flow_matrices(year,dates[:n],codes)
        base=read(ROOT/'base-industry.json')
        for i,date in enumerate(dates):
            day=str(date.date())
            if day<BASE:
                continue
            info=self.study.metadata.get(day,{})
            names=base if day==BASE else {k:v['industry'] for k,v in info.items()}
            industry[i]=pd.factorize(pd.Series(names).reindex(codes))[0]+1
            for code,v in info.items():
                j=codes.get_loc(code)
                stock[i,j]=v.get('stockFlow',np.nan)
                sector[i,j]=v.get('sectorFlow',np.nan)
        return stock,sector,industry
