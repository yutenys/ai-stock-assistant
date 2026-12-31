"""Capture the rolling production publisher without replacing published signals."""
import json
from datetime import datetime, timezone
from pathlib import Path
from cycle_overlay import ROOT, Overlay, read
from publish_cycles import ProductionPublisher, replay


class Capture(ProductionPublisher):
    def step(self,c):
        super().step(c)
        day=c['day_str']
        if c['h']==60 and day in self.recent:
            sessions[day]=self.recent[day]


if __name__=='__main__':
    reference=read(ROOT.parent/'cycle-signals.json')
    out=Path('cache')/('morning-replay-'+datetime.now(timezone.utc).strftime('%Y%m%dT%H%M%SZ'))
    out.mkdir()
    print(out,flush=True)
    index=read(ROOT/'index.json')
    for file in sorted(ROOT.glob('????-??-??/snapshot.json')):
        row=read(file)['index']
        if index[-1][0]<row[0]<=reference['date']:
            index.append(row)
    sessions={}
    study=Capture(out)
    replay.run(study,extension=Overlay(study,index))
    if json.loads(json.dumps(study.recent))!=reference['sessions']:
        raise ValueError('published sessions mismatch')
    (out/'sessions.json').write_text(json.dumps(sessions,allow_nan=False))
    print(len(sessions),min(sessions),max(sessions),flush=True)
    for year in sorted({d[:4] for d in sessions}):
        file=Path('cache/multiyear')/f'aligned-{year}.parquet'
        if file.exists():
            replay.db.sql(f"""copy (select day,stock_code,inferred,stock_net,sector_net
              from '{file}' where day >= '{min(sessions)}' order by day,stock_code)
              to '{out.as_posix()}/{year}.csv' (header false)""")
