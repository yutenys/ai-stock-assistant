"""Publish dated research signals, never orders. Run from the project root."""
import tempfile
from dip_study import Account, WINDOWS, OUT, replay, weights, np, pd, os, Path, json

MODELS = {1:'openingReachRank',20:'heldShock',60:'heldShock'}


def opening_rank(liquid, primary, gaps):
    orig = replay.candidates(liquid, primary)
    ids = np.flatnonzero(primary & np.isfinite(liquid))
    if len(ids)<=4 or len(gaps)<20:
        return orig, False
    valid = np.isfinite(gaps).all(axis=0)
    if not valid[orig].all():
        return orig, False
    reach = ((1+gaps)*1.002<=.99).sum(axis=0)
    z = ids[valid[ids]]
    return z[np.lexsort((z,-liquid[z],-reach[z]))][:4], True


def budget(h, weak, stress, drawdown, impaired):
    if h==1:
        return .2
    weight = weights('jointCut',weak,stress,0)
    if h==60 and (weak or stress) and drawdown:
        weight *= .75
    return weight*.75 if impaired>=2 else weight


class Publisher:
    models = MODELS

    def __init__(self,output):
        self.output = output
        self.accounts = {}
        self.recent = {}
        self.names = dict(replay.db.sql("select stock_code,stock_name from 'cache/multiyear/stock_basic.parquet'").fetchall())

    def short_rank(self,c,gaps):
        return opening_rank(c['liquid'][c['i']],c['primary'],gaps)

    def step(self,c):
        h,i,day,ds,codes = (c[k] for k in ('h','i','day','day_str','codes'))
        short = h==1
        gaps = c['gap'][i-19:i+1]
        if short:
            ids, ranked = self.short_rank(c,gaps)
        else:
            ids = replay.candidates(c['peer_score'],c['cooling'] & c['support'])
        picks = codes[ids].tolist()
        for w in replay.research_windows(day,c['segment'],c['trailing_start']):
            if w not in WINDOWS:
                continue
            key = f'{w}-{h}-{self.models[h]}'
            if key not in self.accounts:
                self.accounts[key] = Account(h,.99 if short else None,.015 if short else None,
                    .002 if w.endswith('stress') else .001,stagger=not short,dated_rules=True)
            a = self.accounts[key]
            c['add_bars'](a.book)
            c['add_bars'](a.orders)
            a.step(ds,c['bars'],picks)
            impaired = 0
            for code,pos in a.book.items():
                if pos[5]>=ds or code not in codes:
                    continue
                j = codes.get_loc(code)
                if c['amt'][i,j]>0 and c['amt'][i-1,j]>0 and c['strength'][i,j]<=-.02:
                    impaired += 1
            weight = budget(h,not c['risk'][day],c['stressed'][day],a.nav<=.95*a.peak,impaired)
            if not short:
                a.order_weights = dict.fromkeys(a.orders,weight)
            if self.models is not MODELS:
                self.configure(c,a,w)
            if w!='trailingstress':
                continue
            rows = []
            for j in ids:
                code = codes[j]
                p = float(c['close'][i,j])
                row = dict(code=code,name=self.names.get(code) or code,price=p,horizon=h,
                           changePct=round(float(c['strength'][i,j])*100,2),weight=round(a.order_weights.get(code,weight)*100,5))
                row.update(getattr(self,'metadata',{}).get(ds,{}).get(code,{}))
                if short:
                    row.update(bid=int(p*99+.0001)/100,ranked=ranked,
                               reach=int(((1+gaps[:,j])*1.002<=.99).sum()) if np.isfinite(gaps[:,j]).all() else None)
                else:
                    row.update(distance=round(float(c['distance'][i,j])*100,2),
                               relative=round(float(c['peer_score'][j]),3),shock=bool(impaired>=2))
                if self.models is not MODELS:
                    row.update(model=self.models[h],baseWeight=round(weight*100,5))
                    if short:
                        row['flowVote']=int(self.vote[j])
                    else:
                        row['bid']=int(p*a.order_bids[code]*100+.0001)/100
                        row['lotProtected']=bool(h==20 and a.order_weights[code]==weight)
                rows.append(row)
            self.recent.setdefault(ds,{})[str(h)] = rows
            if len(self.recent)>20:
                del self.recent[next(iter(self.recent))]

    def publish(self):
        stats = {k:a.stats() for k,a in self.accounts.items()}
        date = max(self.recent)
        if len(stats)!=18 or len(self.recent[date])!=3:
            raise ValueError('Incomplete replay')
        if date=='2026-12-18' and self.models is MODELS:
            for folder in ('dot-v24-opening-rank-r19','dot-v24-held-shock-r24'):
                evidence = OUT/folder/'evidence'
                expected = json.loads((evidence/'results.json').read_text())['stats']
                for key,a in self.accounts.items():
                    if key not in expected:
                        continue
                    if any(v!=expected[key][k] for k,v in stats[key].items()):
                        raise ValueError('Account mismatch '+key)
                    original = pd.read_csv(evidence/(key+'.csv'),dtype={'code':str})
                    pd.testing.assert_frame_equal(original,pd.DataFrame(a.trades,columns=original.columns),check_dtype=False)
        dest = Path('cache/cycle-signals.json')
        tmp = self.output/'signals.json'
        if dest.exists():
            previous=json.loads(dest.read_text(encoding='utf8'))
            if previous['date']>date or (previous.get('models') and self.models is MODELS):
                raise ValueError('Refusing to downgrade published signals')
        tmp.write_text(json.dumps(dict(date=date,sessions=self.recent,stats=stats,
            models=self.models if self.models is not MODELS else None,
            diagnostics=getattr(self,'diagnostics',{}),
            coverage=getattr(self,'coverage',{})),allow_nan=False),encoding='utf8')
        os.replace(tmp,dest)
        print('Published',date,len(stats),self.recent[date])


FUSED={1:'shallow',20:'lotReserve',60:'reserve'}


def shallow_exit(profit,move,location,volume,flow):
    if -.01<profit<=0 and location<.5:
        return .01
    return replay.exit_plan('dipExtend',profit,move,location,volume,flow)[0]


def reserve_order(h,code,price,distance,weight,nav):
    bid=1.05/(1+distance) if h==20 else 1.02
    lot=200 if code.startswith('688') else 100
    protect=h==20 and weight*.95*nav<lot*(price*bid)
    return bid,weight if protect else weight*.95


class ProductionPublisher(Publisher):
    models=FUSED

    def __init__(self,output):
        super().__init__(output)
        self.diagnostics={}

    def short_rank(self,c,gaps):
        i=c['i']
        s,b=c['stock_net'][i-1],c['sector_net'][i-1]
        self.vote=((s>0)&(b>0)).astype(int)-((s<0)&(b<0))
        return opening_rank(c['liquid'][i]*np.power(1.25,self.vote),c['primary'],gaps)

    def configure(self,c,a,w):
        h,i,ds,codes=c['h'],c['i'],c['day_str'],c['codes']
        if w=='trailingstress':
            info=self.diagnostics.setdefault(ds,{'exits':{}})
            mask=c['primary'] if h==1 else c['cooling'] & c['support']
            info[str(h)]=codes[mask].tolist()
            if len(self.diagnostics)>20:
                del self.diagnostics[next(iter(self.diagnostics))]
        if h!=1:
            for code in a.orders:
                j=codes.get_loc(code)
                a.order_bids[code],a.order_weights[code]=reserve_order(h,code,c['close'][i,j],
                    c['distance'][i,j],a.order_weights[code],a.nav)
            return
        for code,(_,cost,units,mark,signal,entry) in a.book.items():
            if entry!=ds:
                continue
            j=codes.get_loc(code)
            target=shallow_exit(mark/cost-1,c['intraday'][i,j],c['location'][j],
                                c['ratio'][i,j],c['stock_net'][i-1,j])
            a.exit_targets[code]=target
            if w=='trailingstress':
                info['exits'][code]=dict(signal=signal,targetPct=round(target*100,4))

    def publish(self):
        if max(self.recent)=='2026-12-24':
            ref=OUT/'ablation-20261225T015700.374186Z'/'stats.json'
            if ref.exists():
                expected=json.loads(ref.read_text())
                for key,a in self.accounts.items():
                    w,h,rule=key.split('-')
                    if json.loads(json.dumps(a.stats()))!=expected[h][rule][w]:
                        raise ValueError('Fusion account mismatch '+key)
        super().publish()


if __name__=='__main__':
    if os.name=='nt':
        import ctypes
        ctypes.windll.kernel32.SetPriorityClass(ctypes.c_void_p(-1),0x4000)
    with tempfile.TemporaryDirectory(dir='cache') as tmp:
        study = ProductionPublisher(Path(tmp))
        replay.run(study)
        study.publish()
