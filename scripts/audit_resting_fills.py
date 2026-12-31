"""Compare closed fills and year concentration without selecting winning dates."""
import csv
import json
import sys
from math import prod
from statistics import mean
from pathlib import Path


def stability(metrics,book):
    # Compound annual account marks, but only use realized exits for per-trade returns.
    years=sorted(metrics['annual'])
    earlier=years[:-1]
    values=[r['net'] for r in book.values()]
    realized=[r['net'] for r in book.values() if r['exit'][:4] in earlier]
    return dict(lastYear=years[-1],earlierNetPct=100*(prod(1+metrics['annual'][y]/100 for y in earlier)-1)
                if earlier else None,earlierClosed=len(realized),earlierMean=mean(realized) if realized else None,
                closed=len(values),mean=mean(values) if values else None,
                withoutBest=(sum(values)-max(values))/(len(values)-1) if len(values)>1 else None)


def overnight(rows):
    # Recorded gap uses entry cost as denominator. Convert to prior close.
    gaps=[r['gap']/(1+r['intraday']) for r in rows if r['age']==1]
    return dict(timely=len(gaps),delayed=len(rows)-len(gaps),
                gapMean=mean(gaps) if gaps else None,
                gapWorst=min(gaps,default=None),belowMinus2=sum(g<-.02 for g in gaps))


def concentration(book,control):
    # Attribute realized P&L by entry. Keep displaced and resized trades in the delta.
    def profit(row):
        return row['cost']*row['net'] if row else 0.
    added=sorted(book.keys()-control.keys())
    values=[profit(book[k]) for k in added]
    by_year={}
    for k,value in zip(added,values):
        year=k[2][:4]
        by_year[year]=by_year.get(year,0.)+value
    deltas={}
    for k in sorted(book.keys()|control.keys()):
        year=k[2][:4]
        deltas[year]=deltas.get(year,0.)+profit(book.get(k))-profit(control.get(k))
    gross=sum(max(0,x) for x in values)
    best=max(0.,max(values,default=0.))
    return dict(added=len(values),addedProfit=sum(values),removed=len(control.keys()-book.keys()),
                addedYears=json.dumps(by_year,sort_keys=True),addedPositiveYears=sum(v>.01 for v in by_year.values()),
                bestShare=best/gross if gross else None,
                addedExBest=sum(values)-best if len(values)>1 else None,
                delta=sum(deltas.values()),deltaExBest=sum(deltas.values())-best if len(values)>1 else None,
                positiveYears=sum(x>.01 for x in deltas.values()),negativeYears=sum(x<-.01 for x in deltas.values()),
                beforeLastYear=sum(x for y,x in deltas.items() if y!=max(deltas)))


def compare(folder, baseline):
    stats=json.loads((folder/'stats.json').read_text())
    differences=[]
    annual=[]
    periods=[]
    risk=[]
    concentration_rows=[]
    for window in stats['shallow']:
        trades=json.loads((folder/(window+'-fills.json')).read_text())
        ledgers={name:{} for name in stats}
        for r in trades:
            book=ledgers[r['model']]
            key=r['code'],r['signal'],r['entry']
            if key in book:
                raise ValueError(('duplicate',key))
            if r['model']!='shallow' and abs(r['intraday']+r['gap']+r['remaining']-r['net'])>1e-10:
                raise ValueError(('attribution mismatch',key))
            book[key]=r
        control=ledgers[baseline]
        for name,book in ledgers.items():
            metrics=stats[name][window]
            if len(book)!=metrics['closed'] or sum(r['age']==1 and r['net']>0 for r in book.values())!=metrics['timelyWins']:
                raise ValueError(('ledger mismatch',window,name))
            periods.append(dict(window=window,model=name,**stability(metrics,book)))
            if name!='shallow':
                for scope,keys in [('all',book.keys()),('added',book.keys()-control.keys())]:
                    risk.append(dict(window=window,model=name,scope=scope,
                                     **overnight([book[k] for k in sorted(keys)])))
            if name in ('shallow',baseline):
                continue
            if baseline!='shallow':
                change=concentration(book,control)
                ref=stats[baseline][window]
                passed=(all(metrics[k]>=ref[k] for k in ('winPct','entryDays','entries','drawdownPct'))
                        and metrics['winPct']>=70 and metrics['netPct']>=max(50,ref['netPct'])
                        and change['addedPositiveYears']>=2
                        and (change['addedExBest'] or 0)>0)
                concentration_rows.append(dict(window=window,model=name,**change,passesWindow=passed))
            for year in metrics['annual']:
                new=[book[k]['net'] for k in sorted(book.keys()-control.keys()) if k[2].startswith(year)]
                annual.append(dict(window=window,model=name,entryYear=year,added=len(new),
                    removed=sum(k[2].startswith(year) for k in control.keys()-book.keys()),
                    wins=sum(v>0 for v in new),mean=sum(new)/len(new) if new else None,
                    withoutBest=(sum(new)-max(new))/(len(new)-1) if len(new)>1 else None,
                    accountPct=metrics['annual'][year],baselinePct=stats[baseline][window]['annual'][year]))
            for key in sorted(book.keys()|control.keys(),key=lambda k:k[2]):
                old,new=control.get(key),book.get(key)
                if old and new and old['net']==new['net'] and old['exit']==new['exit']:
                    continue
                state='changed' if old and new else 'added' if new else 'removed'
                code,signal,entry=key
                differences.append(dict(window=window,model=name,state=state,code=code,signal=signal,entry=entry,
                    before=old and old['net'],after=new and new['net'],intraday=new and new['intraday'],
                    age=new and new['age'],gap=new['gap'] if new and new['age']==1 else None,
                    delayedToExitOpen=new['gap'] if new and new['age']>1 else None,remaining=new and new['remaining'],
                    minuteFile=(Path('data/minute-funds')/entry/'observations'/(code+'.jsonl')).is_file()))
            if window=='trailingstress':
                added=book.keys()-control.keys()
                print(name,'added',len(added),'wins',sum(book[k]['net']>0 for k in added),
                      'removed',len(control.keys()-book.keys()),'pending',metrics['entries']-metrics['closed'])
    with (folder/'stability.csv').open('w',encoding='utf-8-sig',newline='') as output:
        writer=csv.DictWriter(output,fieldnames=list(periods[0]))
        writer.writeheader()
        writer.writerows(periods)
    if risk:
        with (folder/('overnight-versus-'+baseline+'.csv')).open('w',encoding='utf-8-sig',newline='') as output:
            writer=csv.DictWriter(output,fieldnames=list(risk[0]))
            writer.writeheader()
            writer.writerows(risk)
    if concentration_rows:
        with (folder/('concentration-versus-'+baseline+'.csv')).open('w',encoding='utf-8-sig',newline='') as output:
            writer=csv.DictWriter(output,fieldnames=list(concentration_rows[0]))
            writer.writeheader()
            writer.writerows(concentration_rows)
    if annual:
        with (folder/('years-versus-'+baseline+'.csv')).open('w',encoding='utf-8-sig',newline='') as output:
            writer=csv.DictWriter(output,fieldnames=list(annual[0]))
            writer.writeheader()
            writer.writerows(annual)
    if differences:
        with (folder/('versus-'+baseline+'.csv')).open('w',encoding='utf-8-sig',newline='') as output:
            writer=csv.DictWriter(output,fieldnames=list(differences[0]))
            writer.writeheader()
            writer.writerows(differences)


if __name__=='__main__':
    compare(Path(sys.argv[1]),sys.argv[2])
