"""Predefined daily subset of the composite model; never writes production state."""
from dip_study import Study, BASE, OUT, replay, np, datetime, timezone, os, json, Path, sha

WEIGHTS = {1:[10,10,12,3,2,18,12,10,15,8],20:[10,12,12,12,6,15,15,8,3,7],
           60:[5,10,15,25,15,10,10,5,0,5]}


class Composite(Study):
    def signals(self, c):
        i,h = c['i'],c['h']
        short = h == 1
        pool = c['primary'] if short else c['cooling'] & c['support']
        rank = c['liquid'][i] if short else c['peer_score']
        yield BASE[h],pool,rank
        # Unknown observations contribute neutral points, not affirmative evidence.
        flow = c['stock_net'][i-1]
        sector = c['sector_net'][i-1]
        earnings = c['growth'][i]
        pe = c['multiple'][i]
        ratio = c['ratio'][i]
        mark = c['price'].values[i]
        ma = c['ma'][i]
        flags = [float(c['risk'][c['day']]),np.sign(sector)*.5+.5,.5,
                 np.sign(earnings)*.5+.5,np.where(np.isfinite(pe),(pe>0)&(pe<35),.5),
                 np.sign(flow)*.5+.5,np.sign(mark-ma)*.5+.5,
                 np.where(np.isfinite(ratio),(ratio>=.5)&(ratio<=4),.5),.5,.5]
        score = sum(w*np.nan_to_num(x,nan=.5) for w,x in zip(WEIGHTS[h],flags))
        # Stable baseline rank breaks ties without changing score bands.
        yield 'compositeLift' if short else 'composite', pool & (score>=60), score + np.arctan(rank)*.01


if __name__ == '__main__':
    if os.name == 'nt':
        import ctypes
        if not ctypes.windll.kernel32.SetPriorityClass(ctypes.c_void_p(-1),0x4000):
            raise OSError('priority')
    out = OUT / ('composite-'+datetime.now(timezone.utc).strftime('%Y%m%dT%H%M%S.%fZ'))
    out.mkdir(parents=True)
    files = [Path(__file__),Path(replay.__file__),Path('scripts/dip_study.py'),
             Path('scripts/cycle_account.py'),replay.ROOT/'results.json']
    (out/'lock.json').write_text(json.dumps({p.name:sha(p) for p in files},indent=2))
    print(out,flush=True)
    study = Composite(out,'composite')
    study.finish(replay.run(study))
