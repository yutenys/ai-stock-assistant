import sys
import unittest
from pathlib import Path
import json
import numpy as np
import pandas as pd

sys.path.insert(0,'scripts')
from cycle_account import Account, fee
from dip_study import WINDOWS, weights, compare, sha, SNAPSHOT, replay, Study, rest_allowed


class TestStudy(unittest.TestCase):
    def test_support_and_flow_use_submitted_bid(self):
        ctx = dict(i=0,distance=np.array([[0.,.02,.02,.08,np.nan]]),
                   buying=np.array([True,False,True,True,True]),leading=True,sustained=True)
        cost,flow = rest_allowed(ctx)
        self.assertEqual(cost.tolist(),[False,True,True,False,False])
        self.assertEqual(flow.tolist(),[False,False,True,False,False])

    def test_resting_mask_survives_other_accounts_filling(self):
        study = Study(None,'rest')
        dates = pd.to_datetime(['2025-01-02','2025-01-03','2025-01-06'])
        panel = np.ones((3,1))
        ctx = dict(h=1,codes=pd.Index(['600001']),segment='test',trailing_start=dates[0],
                   distance=panel*.02,buying=True,leading=True,sustained=True,liquid=panel,
                   primary=np.array([True]),location=panel[0],ratio=panel,intraday=panel*.01,
                   stock_net=panel,dates=dates,add_bars=lambda _: None,
                   bars={'600001':(10,10,1,10,0,10.2,9.8)})
        for i in (1,2):
            study.step(dict(ctx,i=i,day=dates[i],day_str=str(dates[i].date())))
        self.assertEqual(study.accounts['all-1-dipControlWide'].stats()['entries'],0)
        for name in ('costRest','costRestLift','flowRest','flowRestLift'):
            self.assertEqual(study.accounts['all-1-'+name].stats()['entries'],1)

    def test_fee_dates_and_market(self):
        self.assertAlmostEqual(fee(10000,False,'2015-07-31','600001',1000),5.30)
        self.assertAlmostEqual(fee(10000,False,'2015-07-31','000001',1000),5.255)
        self.assertAlmostEqual(fee(10000,False,'2015-08-03','600001',1000),5.20)
        self.assertAlmostEqual(fee(10000,False,'2022-04-29','600001',1000),5.10)
        self.assertAlmostEqual(fee(10000,True,'2023-08-28','600001',1000),10.10)

    def test_st_change_only_applies_to_held_stock(self):
        for day, sales in [('2026-07-03',0),('2026-07-06',1)]:
            a = Account(1,dated_rules=True)
            a.step('2026-07-01',{},['600001'])
            a.step('2026-07-02',{'600001':(10,10,1,10,0)},['000001'])
            a.step(day,{c:(9.5,9.5,1,10,1) for c in ('600001','000001')},[])
            self.assertEqual(len(a.trades),sales)
            self.assertNotIn('000001',a.book)

    def test_never_raise_weight(self):
        for weak in (False,True):
            for stress in (False,True):
                for d in (0,.001,.03,.049):
                    for name in ('jointCut','costBudget'):
                        self.assertLessEqual(weights(name,weak,stress,d),weights('supportBrake',weak,stress,d))

    def test_identical_account_not_improved(self):
        a,b = Account(1),Account(1)
        failures = compare(a,b,1)['failed']
        for key in ('net','sample','days','entries','payoff','closedMeanPct'):
            self.assertIn(key,failures)


def verify(directory):
    assert sha(replay.ROOT/'results.json') == SNAPSHOT
    report = json.loads((directory/'results.json').read_text())
    assert (directory/'lock.json').exists()
    assert sum(y['days'] for y in report['coverage'].values()) == 2907
    assert set(report['passed']) == {key for key,v in report['checks'].items() if not any(v.values())}
    for key,stats in report['stats'].items():
        window,h,name = key.split('-')
        assert window in WINDOWS
        trades = pd.read_csv(directory/f'{key}.csv')
        nav = pd.read_csv(directory/f'{key}-nav.csv',index_col='day').nav
        assert nav.iloc[0] == 100000 and nav.index.is_unique and nav.index.is_monotonic_increasing
        assert nav.index[-1]=='2026-12-18' and nav.index[0] == ('2025-01-02' if window.startswith('test')
            else '2024-12-19' if window.startswith('trailing') else '2015-01-05')
        assert (nav > 0).all() and abs(nav.iloc[-1]/1000 - 100 - stats['netPct']) < .00051
        assert abs(100*(nav/nav.cummax()-1).min()-stats['drawdownPct']) < .00051
        idx = nav.index.get_indexer
        assert (idx(trades.signal)>=0).all() and (idx(trades.buy)==idx(trades.signal)+1).all()
        assert (idx(trades.sell)-idx(trades.buy)==trades.age).all() and (trades.age >= int(h)).all()
        assert stats['timelyWins']==int(((trades.age==int(h)) & (trades.net>0)).sum())
        assert stats['closed']==len(trades) and stats['entries'] >= len(trades)
        assert trades.buy.nunique() <= stats['entryDays'] <= trades.buy.nunique()+stats['entries']-len(trades)
        if f'{h}-{name}' in report['checks']:
            assert stats['failed']==report['checks'][f'{h}-{name}'][window]
    print('Verified',directory,len(report['stats']),'accounts')


if __name__ == '__main__':
    if len(sys.argv)>1 and sys.argv[1]=='--verify':
        for folder in sys.argv[2:]:
            verify(Path(folder))
    else:
        unittest.main()
