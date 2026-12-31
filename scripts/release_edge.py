"""Retrospective event-level open-to-next-open study, not a portfolio NAV."""
import json
import sys
from pathlib import Path
from collections import Counter, defaultdict
from statistics import mean, median
from cycle_account import Account
from cycle_overlay import session, ROOT, BASE, read


def simulate(code, dates, bars, adjustments, slip):
    account=Account(1,slip=slip,dated_rules=True)
    account.step(dates[0],{},[code])
    for day,prior in zip(dates[1:],dates):
        row=bars.get((day,code))
        if (day,code) in adjustments:
            return dict(state='corporate_action')
        if not row:
            if not account.book:
                return dict(state='no_quote')
            account.step(day,{},[])
            continue
        op,high,low,close,st,ref=row
        last=bars.get((prior,code))
        if not last or st is None or (ref and abs(ref-last[3])>.005):
            return dict(state='reference_missing_or_adjusted')
        account.step(day,{code:(op,close,1,last[3],st,high,low)},[])
        if account.trades:
            _,_,_,exit_day,age,net=account.trades[0]
            return dict(state='closed',exit=exit_day,age=age,net=net)
        if not account.book:
            return dict(state='blocked')
    return dict(state='pending')


def run(file):
    sys.path.insert(0,'cache/research-python')
    import duckdb
    events=json.loads(file.read_bytes())['rows']
    codes=sorted({r['code'] for r in events})
    db=duckdb.connect(config={'threads':2})
    index={d.isoformat()[:10]:p for d,p in db.sql("""select date,open from
        'cache/multiyear/index_daily.parquet' where index_code='000001' and date>='2026-08-01'""").fetchall()}
    index.update({r[0]:float(r[1]) for r in read(ROOT/'index.json')})
    bars={(d.isoformat()[:10],c):(op,h,l,p,st,None) for d,c,op,h,l,p,st in db.execute("""
        select date,stock_code,open,high,low,close,is_st from 'cache/multiyear/daily.parquet'
        left join 'cache/multiyear/valuation.parquet' using(stock_code,date)
        where date>='2026-08-01' and stock_code in (select unnest(?))""",[codes]).fetchall()}
    adjustments={(d.isoformat()[:10],c) for d,c in db.sql("""select ex_date,stock_code from
        'cache/multiyear/adj_factor.parquet' where ex_date>='2026-08-01'""").fetchall()}
    dates=[d.isoformat()[:10] for d, in db.sql("""select distinct date from 'cache/multiyear/daily.parquet'
        where date>='2026-08-01' order by date""").fetchall()]
    for path in sorted(ROOT.iterdir()):
        day=path.name
        if not BASE<day<='2026-12-29':
            continue
        if (path/'universe.json').exists():
            listing=read(path/'universe.json')
            data={}
            for f in ['cross.json','bars.json']:
                if (path/f).exists():
                    data.update(read(path/f))
        else:
            snapshot=read(path/'snapshot.json')
            if snapshot['index'][0]!=day:
                raise ValueError('index date mismatch')
            index[day]=float(snapshot['index'][1])
            listing,data=snapshot['listing'],snapshot['bars']
        for c,_,op,h,l,p,ref,*_,st in session(day,listing,data):
            bars[day,c]=(op,h,l,p,st,ref)
        dates.append(day)
    counts=Counter((e['date'],e['code']) for e in events)
    for e in events:
        d,c=e['date'],e['code']
        if d not in dates or d==dates[0]:
            raise ValueError('missing event session or preceding close')
        for name,slip in [('normal',.001),('double',.002)]:
            e[name]=simulate(c,dates[dates.index(d)-1:],bars,adjustments,slip) if counts[d,c]==1 else dict(state='duplicate')
            trade=e[name]
            if trade['state']=='closed':
                trade['excess']=trade['net']-(index[trade['exit']]/index[d]-1)
    for name in ['normal','double']:
        print(name,Counter(e[name]['state'] for e in events))
        for kind in sorted({e['kind'] for e in events}):
            closed=[e[name] for e in events if e['kind']==kind and e[name]['state']=='closed']
            values=[e['net'] for e in closed]
            if values:
                print(kind,len(values),sum(x>0 for x in values),sum(r['age']>1 for r in closed),
                      round(100*mean(values),3),round(100*median(values),3))
                by_date=defaultdict(list)
                for e in events:
                    if e['kind']==kind and e[name]['state']=='closed':
                        by_date[e['date']].append(e[name]['excess'])
                print('days / equal-day excess % / trade mean ex-best %',len(by_date),
                      round(100*mean(map(mean,by_date.values())),3),
                      round(100*mean(sorted(values)[:-1]),3) if len(values)>1 else None)
    file.with_suffix('.edge.json').write_text(json.dumps(events,indent=2),encoding='utf8')


if __name__=='__main__':
    run(Path(sys.argv[1]))
