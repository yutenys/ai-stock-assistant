"""Independent per-horizon tests against the frozen R19/R24 publication. Never publishes."""
from datetime import datetime, timezone
import sys
from publish_cycles import Publisher, MODELS, OUT, Path, replay, np, json, os
from cycle_overlay import Overlay, ROOT, read
from cycle_fusion import passes, sha, original_control

TRIALS={
    1:['extend','protect','pairedExit','flow','flowExit'],
    20:['flow','support','stability','supportFlow','supportBrake'],
    60:['flow','persistence','stability','persistenceFlow','persistenceBrake'],
}
WINDOWS=['all','stress','test','teststress','trailing','trailingstress']
SHORT='--short' in sys.argv
REFINE='--refine' in sys.argv or SHORT
RISK='--risk' in sys.argv or REFINE
EXECUTION='--execution' in sys.argv or RISK
if EXECUTION:
    TRIALS={1:['repair','lockGain','defend','guarded','reachRepair'],
            20:['gap','range','weakGap','guardedGap','costLimit'],
            60:['gap','range','weakGap','guardedGap','costLimit']}
if RISK:
    TRIALS={1:['selective','balanced','balancedBrake','balancedFlow'],
            20:['reserve','reserve10','equity','stressCut'],
            60:['reserve','reserve10','equity','stressCut']}
if REFINE:
    TRIALS={1:['softExit','lossOnly','trendExit','relief','momentumExit'],
            20:['lotReserve','lotEquity','fullRiskReserve'],
            60:['reserve','equity']}
if SHORT:
    TRIALS={1:['shallow','deeper','lightVolume','weakClose','distribution','volBudget'],
            20:['lotReserve'],60:['reserve']}


def signals(c):
    h,i=c['h'],c['i']
    if EXECUTION:
        for name in TRIALS[h]:
            if name=='balancedFlow' or (REFINE and h==1):
                s,b=c['stock_net'][i-1],c['sector_net'][i-1]
                vote=((s>0)&(b>0)).astype(int)-((s<0)&(b<0))
                yield name,dict(c,liquid={i:c['liquid'][i]*np.power(1.25,vote)})
            else:
                yield name,c
        return
    # Require two observed directions. Do not rank a missing value as an outflow.
    s,b=c['stock_net'][i-1],c['sector_net'][i-1]
    flow=((s>0)&(b>0)).astype(int)-((s<0)&(b<0))
    if h==1:
        boosted=dict(c,liquid={i:c['liquid'][i]*np.power(1.25,flow)})
        for name in TRIALS[h]:
            yield name,boosted if name.startswith('flow') else c
        return
    stability=np.nan_to_num((c['vol'][i]-.02)/.02,nan=0).clip(-1,1)
    setup=(1-c['distance'][i]/.05) if h==20 else c['persistence'][i]
    for name in TRIALS[h]:
        vote=flow if name=='flow' else -stability if name=='stability' else setup
        if name.endswith('Flow'):
            vote=vote+flow
        yield name,dict(c,peer_score=c['peer_score']+.4*vote)


def manage(c,name,a):
    h,i=c['h'],c['i']
    if EXECUTION:
        execution(c,name,a)
        return
    if h!=1:
        if name.endswith('Brake') and (c['stressed'][c['day']] or not c['risk'][c['day']]):
            for code in a.orders:
                j=c['codes'].get_loc(code)
                if c['stock_net'][i-1,j]<0 and c['sector_net'][i-1,j]<0:
                    a.order_weights[code]*=.75
        return
    if name=='flow':
        return
    for code,(_,cost,_,mark,_,entry) in a.book.items():
        if entry!=c['day_str']:
            continue
        j=c['codes'].get_loc(code)
        profit=mark/cost-1
        loc=c['location'][j]
        target=.015
        if name!='protect':
            target,_=replay.exit_plan('dipExtend',profit,c['intraday'][i,j],loc,
                                      c['ratio'][i,j],c['stock_net'][i-1,j])
        if name!='extend' and profit<.015 and loc<.5:
            target=.01
        a.exit_targets[code]=target


def execution(c,name,a):
    h,i=c['h'],c['i']
    weak=not c['risk'][c['day']] or c['stressed'][c['day']]
    for code in a.orders:
        j=c['codes'].get_loc(code)
        if RISK and h!=1:
            a.order_bids[code]=1.05/(1+c['distance'][i,j]) if h==20 else 1.02
            if name.startswith('lot'):
                # Don't drop a tradable lot merely to reserve the final 5-10% of the budget.
                minimum=200 if code.startswith('688') else 100
                cap=c['close'][i,j]*a.order_bids[code]
                weight=a.order_weights[code]
                fraction=.95 if name=='lotReserve' else (.90 if a.nav<.97*a.peak else 1.)
                if weight*fraction*a.nav>=minimum*cap:
                    a.order_weights[code]*=fraction
                continue
            if name=='fullRiskReserve' and not weak:
                a.order_weights[code]*=.95
            if name=='reserve':
                a.order_weights[code]*=.95
            elif name=='reserve10' or (name=='equity' and a.nav<.97*a.peak) or (name=='stressCut' and weak):
                a.order_weights[code]*=.90
            continue
        if h==1:
            if name=='volBudget' and c['vol'][i,j]>.03:
                a.order_weights[code]=.18
            if name=='balancedBrake' and a.nav<.98*a.peak:
                a.order_weights[code]=.18
            if name=='reachRepair' and c['location'][j]>.7 and c['relturn'][i,j]<1:
                a.order_bids[code]=.9925
            if name in ('guarded','defend') and weak and c['stock_net'][i-1,j]<0:
                a.order_weights[code]=.15
        else:
            # Cap the next opening auction using information already known at S close.
            if name=='range':
                a.order_bids[code]=1+min(.03,c['vol'][i,j])
            elif name=='costLimit':
                a.order_bids[code]=1.05/(1+c['distance'][i,j])
            elif name=='gap' or weak:
                a.order_bids[code]=1.02
            if name=='guardedGap' and weak and c['sector_net'][i-1,j]<0:
                a.order_weights[code]*=.75
    if h!=1:
        return
    for code,(_,cost,_,mark,_,entry) in a.book.items():
        if entry!=c['day_str']:
            continue
        j=c['codes'].get_loc(code)
        profit=mark/cost-1
        loc=c['location'][j]
        target,_=replay.exit_plan('dipExtend',profit,c['intraday'][i,j],loc,
                                  c['ratio'][i,j],c['stock_net'][i-1,j])
        if SHORT:
            loss=-.02<profit<=0 and loc<.5
            pressure={'shallow':profit>-.01,'deeper':profit<=-.01,
                      'lightVolume':c['ratio'][i,j]<1,'weakClose':loc<=.25,
                      'distribution':c['stock_net'][i-1,j]<0,'volBudget':True}
            if loss and pressure[name]:
                target=.01
        elif REFINE:
            pressure=loc<.5 and (-.02<profit<=0 or (0<profit<.015 and c['stock_net'][i-1,j]<0))
            if name=='trendExit':
                pressure=pressure and c['trend'][i,j]<=0
            if name=='lossOnly':
                pressure=pressure and profit<=0
            if name=='relief':
                pressure=pressure and not weak
            if pressure:
                target=.0125 if name=='softExit' else .01
            elif name=='momentumExit' and profit>=.015 and loc>=.7 and 1<=c['ratio'][i,j]<=4:
                target=min(.045,max(.02,profit+.005))
        elif RISK:
            if -.02<profit<=0 and loc<.5 and (name!='selective' or c['intraday'][i,j]<0):
                target=.01
            elif name!='selective' and 0<profit<.015 and loc<.5 and c['stock_net'][i-1,j]<0:
                target=.01
        elif name=='lockGain':
            if 0<profit<.015 and loc<.5:
                target=.01
        elif name!='defend' and -.02<profit<=0 and loc<.5:
            target=.01
        a.exit_targets[code]=target


class Experiment(Publisher):
    def __init__(self,out):
        super().__init__(out)
        self.variants={n:Publisher(out) for n in set(sum(TRIALS.values(),[]))}

    def step(self,c):
        super().step(c)
        h=c['h']
        for name,context in signals(c):
            model=self.variants[name]
            model.step(context)
            for w in replay.research_windows(c['day'],c['segment'],c['trailing_start']):
                if w in WINDOWS:
                    manage(c,name,model.accounts[f'{w}-{h}-{MODELS[h]}'])

    def finish(self):
        control={k:a.stats() for k,a in self.accounts.items()}
        original=original_control()
        if json.loads(json.dumps(control))!=original['stats'] or max(self.recent)!=original['date']:
            raise ValueError('Published baseline differs')
        results={}
        for h,names in TRIALS.items():
            keys=[f'{w}-{h}-{MODELS[h]}' for w in WINDOWS]
            result={'control':{w:control[k] for w,k in zip(WINDOWS,keys)}}
            for name in names:
                accounts=self.variants[name].accounts
                stats={w:accounts[k].stats() for w,k in zip(WINDOWS,keys)}
                stats['passed']=[w for w in WINDOWS if passes(result['control'][w],stats[w],h)]
                print(h,name,stats['passed'])
                result[name]=stats
            results[h]=result
        (self.output/'stats.json').write_text(json.dumps(results,allow_nan=False,indent=2))
        if '--publish-control' in sys.argv:
            if any([r['code'] for r in group]!=[r['code'] for r in original['sessions'][d][h]]
                   for d,session in self.recent.items() for h,group in session.items()):
                raise ValueError('Production list differs')
            self.publish()


if __name__=='__main__':
    if os.name=='nt':
        import ctypes
        ctypes.windll.kernel32.SetPriorityClass(ctypes.c_void_p(-1),0x4000)
    out=OUT/('ablation-'+datetime.now(timezone.utc).strftime('%Y%m%dT%H%M%S.%fZ'))
    out.mkdir(parents=True)
    index=read(ROOT/'index.json')
    for p in sorted(ROOT.glob('????-??-??/snapshot.json')):
        row=read(p)['index']
        if row[0]>index[-1][0]:
            index.append(row)
    files=[Path(__file__),Path(replay.__file__),*[Path('scripts')/f for f in
           ['cycle_fusion.py','publish_cycles.py','cycle_account.py','cycle_overlay.py','cycle_factors.py','dip_study.py']]]
    lock=dict(trials=TRIALS,windows=WINDOWS,asof=index[-1][0],scripts={p.name:sha(p) for p in files},
              gate='Strictly higher win and net, nonworse drawdown and entry days, short >=70%; all six windows.')
    (out/'lock.json').write_text(json.dumps(lock,indent=2))
    print(out,flush=True)
    study=Experiment(out)
    overlay=Overlay(study,index)
    replay.run(study,extension=overlay)
    study.coverage=overlay.coverage
    study.finish()
