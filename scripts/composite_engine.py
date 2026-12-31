"""Replay the app scorer, using yesterday's flows and no inferred news or minute data."""
from dip_study import Study, BASE, OUT, replay, np, pd, datetime, timezone, os, json, Path, sha
import subprocess


class Engine(Study):
    def signals(self,c):
        i,h = c['i'],c['h']
        short = h==1
        pool = c['primary'] if short else c['cooling'] & c['support']
        rank = c['liquid'][i] if short else c['peer_score']
        yield BASE[h],pool,rank
        ids = np.flatnonzero(pool & np.isfinite(rank))
        scores = np.full(len(pool),np.nan)
        if len(ids):
            dates = c['dates']
            if getattr(self,'year',None)!=c['year']:
                self.year = c['year']
                data = replay.db.sql(f"""select date,stock_code,volume from daily
                  where date between '{dates[0].date()}' and '{dates[-1].date()}'
                  and volume>0 and open>0 and close>0""").df()
                volume = np.full(c['price'].shape,np.nan,dtype='float32')
                volume[dates.get_indexer(pd.to_datetime(data.date)),c['codes'].get_indexer(data.stock_code)] = data.volume
                self.ratio = volume/pd.DataFrame(volume).rolling(20).mean().shift().values
            series = c['price'].values
            factors = [series[i,ids],c['strength'][i,ids],c['multiple'][i,ids],c['growth'][i,ids],
                       c['stock_net'][i-1,ids],c['sector_net'][i-1,ids],self.ratio[i,ids]]
            factors.extend(series[i-d+1:i+1,ids].mean(axis=0) for d in (5,10,20,30,60,120))
            rows = np.column_stack(factors)
            payload = [c['day_str'],h,float(c['advance'][i]),np.where(np.isfinite(rows),rows,None).tolist()]
            self.node.stdin.write(json.dumps(payload,allow_nan=False)+'\n')
            self.node.stdin.flush()
            scores[ids] = json.loads(self.node.stdout.readline())
        yield 'engineLift' if short else 'engine',pool & (scores>=60),scores+np.arctan(rank)*.01


if __name__=='__main__':
    if os.name=='nt':
        import ctypes
        if not ctypes.windll.kernel32.SetPriorityClass(ctypes.c_void_p(-1),0x4000):
            raise OSError('priority')
    out = OUT / ('engine-'+datetime.now(timezone.utc).strftime('%Y%m%dT%H%M%S.%fZ'))
    out.mkdir(parents=True)
    files = [Path(__file__),Path(replay.__file__),Path('scripts/dip_study.py'),Path('lib/composite-analysis.js'),
             Path('scripts/composite_batch.cjs'),Path('scripts/cycle_account.py'),replay.ROOT/'results.json']
    hashes = {p.name:sha(p) for p in files}
    (out/'lock.json').write_text(json.dumps(hashes,indent=2))
    print(out,flush=True)
    study = Engine(out,'engine')
    with subprocess.Popen(['node','scripts/composite_batch.cjs'],stdin=subprocess.PIPE,
                          stdout=subprocess.PIPE,text=True) as node:
        study.node = node
        try:
            coverage = replay.run(study)
        finally:
            node.stdin.close()
    if node.returncode or hashes!={p.name:sha(p) for p in files}:
        raise RuntimeError('scorer failed or inputs changed')
    study.finish(coverage)
