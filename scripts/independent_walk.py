"""Standalone T+1 signal audit, without the incumbent's queue or drawdown lock."""
import json
import sys
from datetime import datetime, timezone
from pathlib import Path

from cycle_account import Account
from short_frontier import WALK, WINDOWS, OUT, ROOT, Overlay, read, replay, sha, walk_score, walk_signal
from publish_cycles import ProductionPublisher, shallow_exit


ARMS=WALK[5:-1]+('relativeLoser','gapReclaim')


def reversal(c, name):
    i=c['i']
    move=c['strength'][i]
    diff=move-replay.peer_mean(c['industry'][i-1],move)
    mask=c['tradeable'] & (c['location']>=.5) & (c['share_ratio'][i]<4)
    if name=='relativeLoser':
        mask &= (diff<=-.03) & (diff>-.07) & (c['advance'][i]>=.4)
        score=-diff
    else:
        gap=c['gap'][i]
        mask &= (gap<=-.02) & (gap>-.05) & (move<0) & (c['close'][i]>c['vwap'][i]) & (c['intraday'][i]>0)
        score=c['intraday'][i]
    return c['codes'][replay.candidates(score,mask)[:1]].tolist()


class Independent(ProductionPublisher):
    use_volume=True

    def __init__(self,out,auction=False):
        super().__init__(out)
        self.auction=auction
        self.books={name:{} for name in (*ARMS,'annualWalk')}
        self.year=None
        self.news={}
        for row in read(out/'news.json')['rows']:
            known=datetime.fromtimestamp(max(row['east'],row['cninfo'])/1000,timezone.utc)
            if known.strftime('%Y-%m-%d %H:%M:%S')<row['date']+' 01:25:00':
                self.news.setdefault(row['date'],set()).add(row['code'])

    def freeze(self,year):
        scores={name:{w:walk_score([],self.books[name][w].trades,year) for w in ('all','stress')}
                for name in ARMS} if self.year else {}
        ranks={name:min(x['score'] for x in pair.values()) for name,pair in scores.items()}
        self.selected=max(ranks,key=ranks.get) if max(ranks.values(),default=0)>0 else None
        self.year=year
        with (self.output/'walk.jsonl').open('a') as f:
            print(json.dumps(dict(year=year,selected=self.selected,scores=scores),allow_nan=False),file=f)

    def step(self,c):
        if c['h']!=1:
            return
        i,day=c['i'],c['day_str']
        if self.year!=int(day[:4]):
            self.freeze(int(day[:4]))
        c['announced']=self.news.get(day)
        picks={k:walk_signal(c,k)[:1] if k in WALK else reversal(c,k) for k in ARMS}
        picks['annualWalk']=picks.get(self.selected,[])
        for w in replay.research_windows(c['day'],c['segment'],c['trailing_start']):
            if w not in WINDOWS:
                continue
            for name,books in self.books.items():
                if w not in books:
                    books[w]=Account(1,None if self.auction else .99,.015,.002 if w.endswith('stress') else .001,
                                     day_limit=not self.auction,dated_rules=True)
                a=books[w]
                c['add_bars'](a.book)
                c['add_bars'](a.orders)
                # A standing bid requires an opening price strictly above the bid.
                if not self.auction:
                    a.orders=[s for s in a.orders if s in c['codes'] and -.01<c['gap'][i,c['codes'].get_loc(s)]<.02]
                a.step(day,c['bars'],picks[name])
                for code,(_,cost,_,mark,_,entry) in a.book.items():
                    if entry==day:
                        j=c['codes'].get_loc(code)
                        a.exit_targets[code]=shallow_exit(
                            mark/cost-1,c['intraday'][i,j],c['location'][j],c['ratio'][i,j],c['stock_net'][i-1,j])


if __name__=='__main__':
    src=Path(sys.argv[1])
    lock=read(src/'lock.json')
    out=OUT/('independent-'+datetime.now(timezone.utc).strftime('%Y%m%dT%H%M%S.%fZ'))
    out.mkdir()
    (out/'news.json').write_bytes((src/'news.json').read_bytes())
    for file in [Path('scripts/short_frontier.py'),out/'news.json',Path('scripts/cycle_account.py'),Path(replay.__file__)]:
        if sha(file)!=lock['scripts'][file.name]:
            raise ValueError(file)
    auction='--open' in sys.argv
    lock.update(trials=[*ARMS,'annualWalk'],standalone=sha(Path(__file__)),parent=str(src),auction=auction)
    (out/'lock.json').write_text(json.dumps(lock,indent=2))
    print(out,flush=True)
    index=read(ROOT/'index.json')
    for path in sorted(ROOT.glob('????-??-??/snapshot.json')):
        row=read(path)['index']
        if index[-1][0]<row[0]<=lock['asof']:
            index.append(row)
    if index[-1][0]!=lock['asof']:
        raise ValueError('index mismatch')
    study=Independent(out,auction)
    replay.run(study,extension=Overlay(study,index))
    for key in ('stats','trades'):
        rows={n:{w:a.stats() if key=='stats' else a.trades for w,a in books.items()} for n,books in study.books.items()}
        (out/(key+'.json')).write_text(json.dumps(rows,allow_nan=False))
