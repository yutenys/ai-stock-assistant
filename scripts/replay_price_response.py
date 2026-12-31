"""Frozen, daily-only price response experiments. Never publish these accounts."""
from datetime import datetime, timezone
import sys
import short_frontier as sf
from publish_cycles import ProductionPublisher, Path, replay, json, np, WINDOWS
from cycle_overlay import ROOT, Overlay, read


def responses(c):
    i=c['i']
    adj=c['adj']
    def px(field,start,end):
        return c[field][start:end]*adj[start:end]
    lo=px('low',i-21,i-1).min(axis=0)
    hi=px('high',i-21,i-1).max(axis=0)
    l0,l=px('low',i-1,i+1)
    h0,h=px('high',i-1,i+1)
    p0,p=px('close',i-1,i+1)
    v0,v=c['shares'][i-1:i+1]
    loc=c['location']
    liquid=c['tradeable'] & (v>0) & (v0>0) & (p>c['vwap'][i]*adj[i])
    sweep=liquid & (l0<lo) & (p0>lo) & (l>l0) & (p>h0) & (loc>.6)
    retest=liquid & (p0>hi) & (l<=hi) & (p>hi) & (loc>.6) & (v<v0)
    fail=(h>np.maximum(hi,h0)) & (p<np.maximum(hi,h0)) & (loc<.5)
    return {'sweep':sweep,'retest':retest,'avoidFailure':~fail}


class CarryResponse(sf.Challenger):
    def step(self,c):
        super().step(c)
        if c['h']!=1 or self.choices or c['primary'].any():
            return
        i=c['i']
        low=c['low']
        prior=low[i-1]*c['adj'][i-1]
        current=low[i]*c['adj'][i]
        close=c['close'][i]*c['adj'][i]
        base=(c['tradeable'] & (c['liquid'][i]>=3e8) & (c['sector_net'][i-1]>0)
              & (c['stock_net'][i-1]>0) & (c['sector_up']>.5)
              & (c['location']>.65) & (c['close'][i]>c['vwap'][i]) & (c['vwap'][i]>0)
              & (c['share_ratio'][i]>0) & (c['share_ratio'][i]<1))
        if self.setup=='higherLow':
            test=(current>prior) & (current<c['close'][i-1]*c['adj'][i-1]) & (close>c['high'][i-1]*c['adj'][i-1])
        else:
            test=(current<prior) & (close>c['close'][i-1]*c['adj'][i-1])
        ids=np.flatnonzero(base & test)
        if len(ids):
            self.choices=[c['codes'][ids[np.argmax(c['liquid'][i,ids])]]]
            self.delayed=True


class Compare(ProductionPublisher):
    use_volume=True

    def __init__(self,out):
        super().__init__(out)
        self.arms={}
        if '--carry' not in sys.argv:
            self.arms={name:ProductionPublisher(out) for name in ('sweep','retest','avoidFailure')}
        for name in (('carry','higherLow','reclaim') if '--carry' in sys.argv else ('carry',)):
            carry=sf.Challenger(out) if name=='carry' else CarryResponse(out)
            carry.setup=name
            carry.name='washHold'
            carry.signal='holdCarryFlow'
            carry.events={}
            carry.decisions=[]
            carry.attributes={}
            self.arms[name]=carry
        self.cost={}

    def step(self,c):
        super().step(c)
        if c['h']!=1:
            return
        masks=responses(c) if 'sweep' in self.arms else {}
        for name,arm in self.arms.items():
            if name not in masks:
                arm.step(c)
                continue
            primary=c['primary']
            if name=='avoidFailure':
                primary=primary & masks[name]
            elif not primary.any():
                primary=masks[name]
            arm.step(dict(c,primary=primary))
        for name,arm in dict(self.arms,r19=self).items():
            for key,a in arm.accounts.items():
                if a.horizon==1:
                    for code,(_,cost,_,_,_,entry) in a.book.items():
                        if entry==c['day_str']:
                            self.cost[name,key,entry,code]=cost

    def results(self,ref):
        if json.loads(json.dumps({k:a.stats() for k,a in self.accounts.items()}))!=ref['stats']:
            raise ValueError('production mismatch')
        rows={}
        for w in WINDOWS:
            key=w+'-1-shallow'
            base={(t[0],t[2]) for t in self.accounts[key].trades}
            rows[w]={}
            for name,arm in dict(self.arms,r19=self).items():
                a=arm.accounts[key]
                added=[self.cost[name,key,t[2],t[0]]*t[-1] for t in a.trades if (t[0],t[2]) not in base]
                rows[w][name]=dict(a.stats(),added=len(added),exBest=sum(added)-max(0,max(added)) if len(added)>1 else None)
                (self.output/f'{w}-{name}.json').write_text(json.dumps(a.trades,default=float))
        (self.output/'results.json').write_text(json.dumps(rows,indent=2,default=float,allow_nan=False))


if __name__=='__main__':
    sf.TRIALS=sf.WALK
    ref=read(ROOT.parent/'cycle-signals.json')
    index=read(ROOT/'index.json')
    for f in sorted(ROOT.glob('????-??-??/snapshot.json')):
        row=read(f)['index']
        if index[-1][0]<row[0]<=ref['date']:
            index.append(row)
    out=Path('cache')/('response-'+datetime.now(timezone.utc).strftime('%Y%m%dT%H%M%SZ'))
    out.mkdir()
    print(out,flush=True)
    (out/'rules.py').write_bytes(Path(__file__).read_bytes())
    study=Compare(out)
    replay.run(study,extension=Overlay(study,index))
    study.results(ref)
