import json
import sys
import unittest

import numpy as np
import pandas as pd

sys.path.insert(0, 'scripts')
from cycle_account import Account, fee
from auction_evidence import AuctionEvidence, setup_groups
from replay_cycles import (ROOT, events, choose, failures, research_windows, path_factors,
                           financial_momentum, session_factors, peer_mean, market_adjusted)


class TestCycles(unittest.TestCase):
    def test_peer_mean_excludes_self_unknown_and_missing(self):
        groups = np.array([1,1,1,1,2,0,0,0])
        vals = np.array([0.,1.,1.,np.nan,1.,0.,1.,1.])
        np.testing.assert_allclose(peer_mean(groups, vals, 2), [1,.5,.5]+[np.nan]*5)
        self.assertTrue(np.isnan(peer_mean(groups, vals, 3)).all())

    def test_beta_uses_prior_sessions_and_drift_skips_last_five(self):
        r = np.tile([.01,-.01],55)
        returns = pd.DataFrame({'a':r,'b':r,'c':2*r})
        returns.loc[100,'c'] += .03
        residual, drift = market_adjusted(returns)
        self.assertTrue(np.isnan(residual[59,2]))
        self.assertAlmostEqual(residual[100,2],.03)
        self.assertAlmostEqual(drift[104,2],0)
        self.assertAlmostEqual(drift[105,2],.03)

    def test_entry_days_count_fills_not_orders_or_positions(self):
        a = Account(1)
        bars = {code:(10,10,1,10,0) for code in ('000001','000002')}
        a.step('2025-02-10',bars,list(bars))
        self.assertEqual(a.stats()['entryDays'],0)
        a.step('2025-02-11',bars,[])
        self.assertEqual(a.stats()['entries'],2)
        self.assertEqual(a.stats()['entryDays'],1)
        a.step('2025-02-12',bars,[])
        self.assertEqual(a.stats()['entryDays'],1)

    def test_ridge_learns_only_from_completed_orders_and_original_features(self):
        model = AuctionEvidence()
        features = np.array([[1.,2.],[1.,np.nan],[1.,3.]])
        model.submit('2021-03-01',['000001','000002','000003'],[0,1,2],[True]*3,features)
        features[0,1] = -1
        model.settle('2021-03-02',{'000001':(9.8,10,1,10,0,10),
                                   '000002':(9.8,10,1,10,0,10),'000003':(10,10,1,10,0,10)})
        self.assertEqual(model.samples,0)
        model.settle('2021-03-03',{'000001':(10,10,1,10,0,10),'000002':(10,10,1,10,0,10)})
        self.assertEqual(model.samples,1)
        self.assertEqual(model.gram[0,1],2)
        self.assertTrue(np.isnan(model.predict(features)).all())

    def test_path_factor_timing(self):
        price = pd.DataFrame(np.arange(1.,81.).reshape(-1,1))
        turns = np.ones_like(price.values)
        turns[70] = 500
        distance, persistence, trend = path_factors(price, turns)
        self.assertAlmostEqual(distance[70,0],71/60.5-1)
        self.assertAlmostEqual(trend[70,0],66/6-1)
        self.assertAlmostEqual(persistence[70,0],1)
        price.iloc[66:] = 1000
        _, later_path, later_trend = path_factors(price,turns)
        self.assertEqual(later_path[70,0],persistence[70,0])
        self.assertEqual(later_trend[70,0],trend[70,0])
        self.assertTrue(np.isnan(path_factors(price,turns*0)[0]).all())

    def test_learning_requires_a_completed_exit(self):
        model = AuctionEvidence()
        model.submit('2022-04-01',['000001'],np.array([2]),[True])
        model.settle('2022-04-06',{'000001':(9.8,10,1,10,0,10,9.7)})
        self.assertEqual(model.count.sum(),0)
        model.settle('2022-04-07',{})
        self.assertEqual(model.count.sum(),0)
        model.settle('2022-04-08',{'000001':(10.3,10,1,10,0,10.4,9.9)})
        self.assertEqual(model.count[2],1)
        self.assertEqual(model.wins[2],0)
        self.assertFalse(model.score([2])[0][0])

    def test_setup_groups_unique_and_bounded(self):
        from itertools import product
        features = np.array(list(product([.05,.25,.7],[-.02,0,.02],[-.04,-.01,.02],
                                         [.5,2],[-.1,.2],[.02,.04],[3e8,7e8]))).T
        self.assertEqual(set(setup_groups(*features)),set(range(432)))

    def test_gap_accounts_for_split_and_turnover_excludes_today(self):
        op = np.full((21,1),10.)
        op[-1] = 5
        adj = np.ones_like(op)
        adj[-1] = 2
        turn = np.arange(1,22).reshape(-1,1)
        gap, inside, relative = session_factors(op,op,adj,turn)
        self.assertEqual(gap[-1,0],0)
        self.assertEqual(inside[-1,0],0)
        self.assertEqual(relative[-1,0],2)
        self.assertTrue(np.isnan(relative[:-1]).all())

    def test_financial_momentum_only_matches_visible_same_quarter(self):
        f = pd.DataFrame(dict(stock_code=['a']*4,
            stat_date=pd.to_datetime(['2022-03-31','2022-12-31','2023-03-31','2022-03-31']),
            pub_date=['2022-04-30','2023-04-01','2023-04-28','2023-05-01'],
            gross_margin=[.2,.9,.4,.8],yoy_pni=[.1,.6,.3,.7]))
        signals = financial_momentum(f)
        self.assertAlmostEqual(signals.margin_delta.iloc[2],.2)
        self.assertAlmostEqual(signals.acceleration.iloc[2],.2)
        self.assertTrue(pd.isna(financial_momentum(f.iloc[2:]).margin_delta.iloc[0]))

    def test_profit_protection_only_raises_the_target_for_existing_gains(self):
        def replay(mark, protect):
            a = Account(1,bid=.99,target=.01,protect=protect)
            a.step('2025-01-02', {}, ['000001'])
            a.step('2025-01-03', {'000001':(9.8,mark,1,10,0,10.3)}, [])
            a.step('2025-01-06', {'000001':(9.8,10,1,mark,0,10.5)}, [])
            return a.trades[0][-1]
        self.assertEqual(replay(9.9,True),replay(9.9,False))
        self.assertGreater(replay(10.3,True),replay(10.3,False))

    def test_day_order_requires_trade_through_and_free_slot(self):
        a = Account(1, bid=.96, target=.01, day_limit=True)
        codes = [f'{i:06}' for i in range(1, 6)]
        a.step('2025-01-02', {}, codes)
        bars = {c:(10,10,1,10,0,10.1,9.5) for c in codes}
        bars[codes[0]] = (10,10,1,10,0,10,9.6)
        a.step('2025-01-03', bars, codes)
        self.assertEqual(list(a.book), codes[1:4])
        self.assertEqual(a.orders, [codes[0]])
        self.assertEqual(len(a.trades), 0)

    def test_dynamic_target_uses_previous_mark_not_exit_close(self):
        def replay(entry_close, exit_close, high):
            a = Account(1, bid=1, target=.01, day_limit=True, adaptive=True)
            a.step('2025-01-02', {}, ['000001'])
            a.step('2025-01-03', {'000001':(10,entry_close,1,10,0,10.6,9.9)}, [])
            a.step('2025-01-06', {'000001':(10,exit_close,1,entry_close,0,high,9.8)}, [])
            return a.trades[0][-1]
        self.assertLess(replay(10.4,9.9,10.3),0)
        self.assertGreater(replay(10,9.9,10.3),0)
        self.assertAlmostEqual(replay(10.4,9.9,10.6),replay(10.4,10.5,10.6))

    def test_no_same_day_profit_from_low_then_high(self):
        a = Account(1,bid=.96,target=.01,day_limit=True,adaptive=True)
        a.step('2025-01-02',{},['000001'])
        a.step('2025-01-03',{'000001':(10,9.5,1,10,0,11,9.4)},[])
        self.assertEqual(a.trades,[])
        self.assertLess(a.nav,100000)
        a.step('2025-01-06',{'000001':(9.5,9.5,1,9.5,0,9.6,9.5)},[])
        self.assertLess(a.trades[0][-1],0)

    def test_staggered_entries_are_spaced_by_sessions(self):
        bars = {code:(10,10,1,10,0) for code in ['000001','000002','000003','000004']}
        for horizon in (20,60):
            a = Account(horizon, stagger=True)
            for i, date in enumerate(pd.bdate_range('2025-02-10',periods=horizon//4+2)):
                a.step(str(date.date()), bars, list(bars))
                self.assertEqual(len(a.book), 0 if not i else 1 if i <= horizon//4 else 2)

    def test_stress_rechecks_fill_instead_of_deducting_afterwards(self):
        normal, stress = Account(1,bid=.99), Account(1,bid=.99,slip=.002)
        for account in normal, stress:
            account.step('2025-01-02', {}, ['000001'])
            account.step('2025-01-03', {'000001':(9.89,10,1,10,0)}, [])
        self.assertEqual(len(normal.book),1)
        self.assertEqual(stress.stats()['entries'],0)

    def test_recent_data_cannot_choose_rule(self):
        stats = {f'{window}-1-{name}':dict(entries=60,overdue=[],winPct=75,
                                           netPct=net,drawdownPct=-10)
                 for name,net in [('a',55),('b',20)]
                 for window in ('trainstress','validationstress')}
        stats['teststress-1-b'] = dict(netPct=9999)
        self.assertEqual(choose(stats,1,['a','b']), 'a')
        stats['validationstress-1-a']['winPct'] = 69
        self.assertEqual(choose(stats,1,['a','b']), 'b')

    def test_roll_and_combined_stress_gate(self):
        start = pd.Timestamp('2024-12-18')
        self.assertNotIn('trailing',research_windows(start,'validation',start))
        periods = research_windows(start + pd.Timedelta(days=1),'test',start)
        stats = {f'{window}-1-v': dict(entries=20,timelyWins=14,netPct=50,overdue=[])
                 for window in periods}
        self.assertEqual(failures(stats,1,'v'), [])
        stats['trailingstress-1-v']['netPct'] = 49.99
        stats['teststress-1-v']['timelyWins'] = 13
        self.assertEqual(failures(stats,1,'v'), ['teststress:wins','trailingstress:net'])

    def test_shares_sized_at_limit_before_auction(self):
        a = Account(1, bid=.99)
        a.step('2025-01-02', {}, ['000001'])
        a.step('2025-01-03', {'000001':(9.2,10,1,10,0)}, [])
        self.assertEqual(a.book['000001'][2], 2000)

    def test_open_limit_includes_slippage(self):
        a = Account(1, bid=.99)
        a.step('2025-01-02', {}, ['000001','000002'])
        a.step('2025-01-03', {'000001':(9.9,9,1,10,0),'000002':(9.88,9,1,10,0)}, [])
        self.assertEqual(list(a.book), ['000002'])
        self.assertEqual(a.reject['above_bid'], 1)

    def test_target_must_trade_through_and_respect_lock(self):
        for high, close, wins, closed in [(10.17,9.8,0,1),(10.20,9.8,1,1),(10,9,0,0)]:
            a = Account(1, target=.015)
            a.step('2025-01-02', {}, ['000001'])
            a.step('2025-01-03', {'000001':(10,10,1,10,0,11)}, [])
            a.step('2025-01-06', {'000001':(10,close,1,10,0,high)}, [])
            self.assertEqual((a.stats()['timelyWins'], len(a.trades)), (wins, closed))

    def test_announcement_lag(self):
        dates = pd.to_datetime(['2020-01-03','2020-01-06','2020-01-07'])
        table = pd.DataFrame(dict(stock_code=['a','a','b'], date=['2020-01-03','2020-01-04','2020-01-06']))
        idx = events(table, 'date', dates, pd.Index(['a','b']), True)
        self.assertEqual(idx.tolist(), [[0,0],[2,0],[2,3]])

    def test_exit_deferred_is_not_timely_win(self):
        a = Account(1)
        c = '000001'
        a.step('2025-01-02', {}, [c])
        a.step('2025-01-03', {c:(10,10,1,10,0)}, [])
        self.assertEqual(a.stats()['entries'], 1)
        a.step('2025-01-06', {c:(9,9,1,10,0)}, [])
        self.assertEqual(a.stats()['overdue'], [c])
        a.step('2025-01-07', {c:(10.5,10,1,10,0)}, [])
        self.assertGreater(a.nav, 100000)
        self.assertEqual(a.stats()['timelyWins'], 0)

    def test_split_not_a_loss(self):
        a = Account(1)
        a.step('2025-01-02', {}, ['000001','000002'])
        a.step('2025-01-03', {'000001':(10,10,1,10,0),'000002':(11,11,1,10,0)}, [])
        a.step('2025-01-06', {'000001':(5,5,2,10,0)}, [])
        self.assertEqual(a.stats()['closed'], 1)
        self.assertTrue(99900 < a.nav < 100000)
        self.assertEqual(a.reject['blocked'], 1)

    def test_stamp_change(self):
        self.assertAlmostEqual(fee(10000,True,'2023-08-25') - fee(10000,True,'2023-08-28'), 5)

    @unittest.skipUnless((ROOT/'results.json').exists(), 'run historical replay first')
    def test_local_ledgers(self):
        report = json.loads((ROOT/'results.json').read_text())
        for key, stats in report['stats'].items():
            with self.subTest(key=key):
                horizon = int(key.split('-')[1])
                trades = pd.read_csv(ROOT/f'{key}.csv')
                nav = pd.read_csv(ROOT/f'{key}-nav.csv').set_index('day').nav
                self.assertTrue(nav.index.is_unique and nav.index.is_monotonic_increasing)
                self.assertEqual(nav.iloc[0], 100000)
                window = key.split('-')[0]
                if window.startswith('trailing'):
                    self.assertEqual(nav.index[0], '2024-12-19')
                if window.startswith('test'):
                    self.assertEqual(nav.index[0], '2025-01-02')
                self.assertEqual(len(trades), stats['closed'])
                if 'entryDays' in stats:
                    dates = trades.buy.nunique()
                    self.assertGreaterEqual(stats['entryDays'], dates)
                    self.assertLessEqual(stats['entryDays'], dates + stats['entries'] - len(trades))
                days = nav.index.get_indexer
                self.assertTrue((days(trades.signal) >= 0).all())
                self.assertTrue((days(trades.buy) == days(trades.signal)+1).all())
                self.assertTrue((days(trades.sell)-days(trades.buy) == trades.age).all())
                self.assertTrue((trades.age >= horizon).all())
                wins = (trades.age.eq(horizon) & trades.net.gt(0)).sum()
                self.assertEqual(wins, stats['timelyWins'])
                self.assertAlmostEqual(nav.iloc[-1]/1000-100, stats['netPct'], delta=.00051)
                self.assertAlmostEqual(100*(nav/nav.cummax()-1).min(), stats['drawdownPct'], delta=.00051)


if __name__ == '__main__':
    unittest.main()
