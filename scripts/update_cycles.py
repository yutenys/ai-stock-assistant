"""Publish verified trading days using the same R19 / R24 research accounts."""
import sys
import tempfile
from publish_cycles import ProductionPublisher, replay, Path, os
from cycle_overlay import Overlay, BASE, session
from collect_closes import ROOT, save, leaderboard, equities
from backfill_closes import read, history
from close_snapshot import snapshot
from concurrent.futures import ThreadPoolExecutor
import requests


def recover(days,listing):
    # Only use completed minutes. Never skip a missing day in an account replay.
    quotes=requests.get('https://web.ifzq.gtimg.cn/appstock/app/fqkline/get?param=sh000001,day,,,12,',timeout=15)
    indices={d:[d,o,h,l,c,float(v)*100,None] for d,o,c,h,l,v,*_ in quotes.json()['data']['sh000001']['day']}
    minutes=requests.get('https://web.ifzq.gtimg.cn/appstock/app/day/query?code=sh000001',timeout=15)
    amounts={x['date']:x['data'][-1].split() for x in minutes.json()['data']['sh000001']['data'] if x['data']}
    for day in days:
        last=amounts.get(day.replace('-',''))
        if not last or last[0]<'1500' or float(last[1])!=float(indices[day][4]):
            raise ValueError('Missing index close '+day)
        indices[day][-1]=last[3]
    paths={d:ROOT/d/'recovered.json' for d in days}
    recovered={d:read(p) if p.exists() else {} for d,p in paths.items()}
    jobs=[c for c,v in listing.items() if v[0]=='1' and any(c not in recovered[d] for d in days)]
    with ThreadPoolExecutor(4) as pool:
        for i,(code,data) in enumerate(pool.map(history,jobs),1):
            for day in days:
                if day in data:
                    recovered[day][code]=data[day]
                if i%250==0 or i==len(jobs):
                    save(paths[day],recovered[day])
    for day in days:
        list(session(day,listing,recovered[day]))
        save(ROOT/day/'snapshot.json',dict(index=indices[day],listing=listing,bars=recovered[day],source='Sina/Tencent'))


def update(dates,refresh=False):
    target=dates[-1]
    index=read(ROOT/'index.json')
    current=Path('cache/cycle-signals.json')
    if current.exists() and read(current)['date']>=target and not refresh:
        return
    for path in sorted(ROOT.glob('????-??-??/snapshot.json')):
        row=read(path)['index']
        if row[0]>index[-1][0]:
            index.append(row)
    pending=[d for d in dates if d>index[-1][0]]
    if pending:
        last=index[-1][0]
        previous=ROOT/last
        listing=read(previous/'universe.json') if (previous/'universe.json').exists() else read(previous/'snapshot.json')['listing']
        path=ROOT/'provisional.json'
        if not path.exists() or read(path)['index'][0]!=target:
            snapshot(target,last)
        latest=path.exists() and read(path)['index'][0]==target
        if not latest or len(pending)>1:
            recover(pending[:-1] if latest else pending,listing)
        if latest:
            data=read(path)
            if equities(listing).keys()-data['listing'].keys():
                path.unlink()
                raise ValueError('Incomplete listing')
            list(session(target,data['listing'],data['bars']))
            save(ROOT/target/'snapshot.json',data)
        index.extend(read(ROOT/day/'snapshot.json')['index'] for day in pending)
    if index[-1][0]!=target:
        raise ValueError('Unexpected target session')
    for row in index[:-1]:
        leaderboard(row[0])
    from cycle_factors import sync
    sync(index)
    with tempfile.TemporaryDirectory(dir='cache') as tmp:
        study=ProductionPublisher(Path(tmp))
        overlay=Overlay(study,index)
        replay.run(study,extension=overlay)
        study.coverage=overlay.coverage
        study.publish()


if __name__=='__main__':
    if os.name=='nt':
        import ctypes
        ctypes.windll.kernel32.SetPriorityClass(ctypes.c_void_p(-1),0x4000)
    ROOT.mkdir(exist_ok=True,parents=True)
    with (ROOT/'updating.lock').open('a+b') as lock:
        if os.name=='nt':
            import msvcrt
            lock.seek(0)
            try:
                msvcrt.locking(lock.fileno(),msvcrt.LK_NBLCK,1)
            except OSError:
                sys.exit(0)
        update([d for d in sys.argv[1:] if d!='--refresh'],'--refresh' in sys.argv)
