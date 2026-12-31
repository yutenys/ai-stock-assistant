"""Paired research only. Use the publisher's original orders and account rules."""
from datetime import datetime, timezone
from publish_cycles import Publisher, replay, np, json, Path, os, OUT, MODELS
from dip_study import sha
from cycle_overlay import Overlay, ROOT, read

RULE='Every window: higher netPct and winPct, no worse drawdown or fewer entry days; short winPct >=70'


def original_control():
    current=read(ROOT.parent/'cycle-signals.json')
    if not current.get('models'):
        return current
    return read(OUT/'ablation-20261225T015700.374186Z'/'original-signals.json')


def votes(c):
    i=c['i']
    stock,sector=c['stock_net'][i-1],c['sector_net'][i-1]
    aligned=(stock>0)&(sector>0)
    against=(stock<0)&(sector<0)
    if c['h']==1:
        support=(c['distance'][i]>=0)&(c['distance'][i]<.05)&(c['relturn'][i]<1)
        return aligned.astype(int)+support-against
    quality=(c['cash'][i]>0)&(c['growth'][i]>.2)&(c['multiple'][i]<35)
    return aligned.astype(int)+quality-against


def passes(base,trial,h):
    return (trial['netPct']>base['netPct'] and trial['winPct']>base['winPct']
            and trial['drawdownPct']>=base['drawdownPct'] and trial['entryDays']>=base['entryDays']
            and (h!=1 or trial['winPct']>=70))


class Paired(Publisher):
    def __init__(self,out):
        super().__init__(out)
        self.rank=Publisher(out)
        self.managed=Publisher(out)

    def step(self,c):
        super().step(c)
        h,i=c['h'],c['i']
        score=votes(c)
        if h==1:
            # Retain the reach priority; modify only the secondary liquidity rank.
            liquid=c['liquid'][i]*np.power(1.25,score)
            revised=dict(c,liquid={i:liquid})
        else:
            revised=dict(c,peer_score=c['peer_score']+.4*score)
        self.rank.step(revised)
        self.managed.step(revised)
        for w in replay.research_windows(c['day'],c['segment'],c['trailing_start']):
            a=self.managed.accounts.get(f'{w}-{h}-{MODELS[h]}')
            if a is None:
                continue
            if h==1:
                for code,(_,cost,_,mark,_,entry) in a.book.items():
                    if entry==c['day_str']:
                        j=c['codes'].get_loc(code)
                        a.exit_targets[code]=replay.exit_plan('dipExtend',mark/cost-1,
                            c['intraday'][i,j],c['location'][j],c['ratio'][i,j],c['stock_net'][i-1,j])[0]
            elif not c['risk'][c['day']] or c['stressed'][c['day']]:
                for code in a.orders:
                    if score[c['codes'].get_loc(code)]<0:
                        a.order_weights[code]*=.75

    def finish(self):
        stats={name:{k:a.stats() for k,a in model.accounts.items()}
               for name,model in [('control',self),('rank',self.rank),('managed',self.managed)]}
        original=original_control()
        if original['stats']!=json.loads(json.dumps(stats['control'])) or len(stats['control'])!=18:
            raise ValueError('Production control mismatch')
        passed={}
        for name in ('rank','managed'):
            passed[name]={}
            for h in (1,20,60):
                keys=[k for k in stats['control'] if k.split('-')[1]==str(h)]
                passed[name][h]=len(keys)==6 and all(passes(stats['control'][k],stats[name][k],h) for k in keys)
        result=dict(stats=stats,passed=passed,asof=max(self.recent))
        (self.output/'comparison.json').write_text(json.dumps(result,allow_nan=False,indent=2))
        print(passed)


if __name__=='__main__':
    if os.name=='nt':
        import ctypes
        ctypes.windll.kernel32.SetPriorityClass(ctypes.c_void_p(-1),0x4000)
    out=OUT/('fusion-'+datetime.now(timezone.utc).strftime('%Y%m%dT%H%M%S.%fZ'))
    out.mkdir(parents=True)
    index=read(ROOT/'index.json')
    for path in sorted(ROOT.glob('????-??-??/snapshot.json')):
        row=read(path)['index']
        if row[0]>index[-1][0]:
            index.append(row)
    files=[Path(__file__),Path(replay.__file__),*[Path('scripts')/f for f in
           ['publish_cycles.py','cycle_account.py','cycle_overlay.py','cycle_factors.py','dip_study.py']]]
    (out/'lock.json').write_text(json.dumps(dict(rule=RULE,asof=index[-1][0],scripts={p.name:sha(p) for p in files})))
    print(out,flush=True)
    study=Paired(out)
    replay.run(study,extension=Overlay(study,index))
    study.finish()
