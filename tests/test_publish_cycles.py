import sys
import unittest
from types import SimpleNamespace
import pandas as pd
import numpy as np
sys.path.insert(0, 'scripts')
from publish_cycles import opening_rank, budget, shallow_exit, reserve_order
from short_frontier import (failures, launch_orders, LAUNCH, OPEN_RISK, PAIR, TURN, HARVEST,
                            harvest_target, TAIL, tail_plan, CLUSTER, cluster_plan,
                            QUALITY, RETENTION, STABILITY, REENTRY, DEFENSE, SUPPORT, resting_exit,
                            stable_order, support_order, capacity_plan, CAPACITY, RETEST_COST, additional_bid, RELATIVE,
                            BASE_BUILD, REBOUND_EXIT, rebound_exit, gap_support, peer_bid, shock_book)
from audit_resting_fills import stability, overnight, concentration
from short_frontier import spread_orders, spread_bid, signal_entry, queue_order, flow_queue, recovered_queue
from short_frontier import event_entry, edge_exit, edge_order, wash_bid
from cycle_account import Account, fee


class CycleRules(unittest.TestCase):
    def test_independent_selection_needs_both_cost_scenarios(self):
        from independent_walk import Independent, ARMS
        from tempfile import TemporaryDirectory
        from pathlib import Path
        study=Independent.__new__(Independent)
        study.year=2024
        study.books={name:{k:SimpleNamespace(trades=[]) for k in ('all','stress')} for name in ARMS}
        rows=[(str(j),'',str(2022+j%2)+'-01-04',str(2022+j%2)+'-01-05',1,.02) for j in range(8)]
        with TemporaryDirectory() as folder:
            study.output=Path(folder)
            study.books['gapReclaim']['all'].trades=rows
            study.freeze(2025)
            self.assertIsNone(study.selected)
            study.books['gapReclaim']['stress'].trades=rows
            study.freeze(2025)
            self.assertEqual(study.selected,'gapReclaim')
            study.freeze(2027)
            self.assertIsNone(study.selected)

    def test_annual_selection_excludes_overlap_open_positions_and_outliers(self):
        from short_frontier import walk_score
        rows=[(str(j),'',str(2022+j%2)+'-02-01',str(2022+j%2)+'-02-02',1,.01) for j in range(8)]
        expected=walk_score([],rows,2025)
        self.assertGreater(expected['score'],0)
        excluded=[('x','','2024-12-31','2025-01-02',1,.4),('y','','2021-12-30','2022-01-04',1,.3)]
        self.assertEqual(walk_score([],rows+excluded,2025),expected)
        self.assertEqual(walk_score(rows[:1],rows,2025)['score'],0)
        self.assertEqual(walk_score([],[(a,b,c,d,e,.5 if a=='0' else -.01)
                                         for a,b,c,d,e,_ in rows],2025)['score'],0)

    def test_reversal_needs_volume_decay_reclaim_and_market_stabilization(self):
        from short_frontier import walk_signal
        x=np.ones((3,16))
        c=dict(i=2,codes=pd.Index(range(16)),advance=np.array([.3,.4,.5]),
               tradeable=x[0]>0,industry=x.astype(int),strength=x*.001,vol=x*.02,
               share_ratio=x.copy(),location=x[0],close=x*11,vwap=x*10)
        c['strength'][1:,0]=[-.04,.02]
        c['share_ratio'][1:,0]=[2,.8]
        self.assertEqual(walk_signal(c,'liquidityReversal'),[0])
        for field,value in [('share_ratio',1.2),('close',9)]:
            changed=c[field].copy()
            changed[2,0]=value
            self.assertEqual(walk_signal({**c,field:changed},'liquidityReversal'),[])
        c['advance'][2]=.25
        self.assertEqual(walk_signal(c,'liquidityReversal'),[])

    def test_release_trade_costs_and_locked_exit(self):
        from release_edge import simulate
        dates=['2026-04-21','2026-04-22','2026-04-23','2026-04-24']
        code='600001'
        bars={(d,code):(p,p,p,p,0,None) for d,p in zip(dates,[10,10,9,9.5])}
        self.assertEqual(simulate(code,dates[:3],bars,set(),.001)['state'],'pending')
        normal=simulate(code,dates,bars,set(),.001)
        self.assertEqual(normal['age'],2)
        self.assertLess(normal['net'],-.05)
        self.assertLess(simulate(code,dates,bars,set(),.002)['net'],normal['net'])
        self.assertEqual(simulate(code,dates,bars,{(dates[1],code)},.001)['state'],'corporate_action')

    def test_dislocation_requires_both_breadth_and_severe_declines(self):
        from short_frontier import pressure_exit
        a=SimpleNamespace(book={'A':(1,100,1,98,'prior','today')},exit_targets={'A':.015})
        c=dict(day_str='today',i=1,codes=pd.Index(['A']),rising=.2,advance=[.4,.2],
               sector_up=[.6],sector_net=np.ones((2,1)),strength=np.zeros((2,10)),
               close=np.full((2,1),10.),vwap=np.full((2,1),9.),location=[.6])
        c['strength'][1,0]=-.06
        pressure_exit('wideCrash',c,a)
        self.assertEqual(a.exit_targets['A'],.015)
        pressure_exit('wideRepair',c,a)
        self.assertEqual(a.exit_targets['A'],.005)
        c['strength'][1,1]=-.06
        pressure_exit('wideRepair',c,a)
        self.assertIsNone(a.exit_targets['A'])
        c['day_str']='tomorrow'
        a.exit_targets['A']=.015
        pressure_exit('wideCrash',c,a)
        self.assertEqual(a.exit_targets['A'],.015)

    def test_locked_limit_losses_remain_in_equity_until_exit(self):
        a=Account(1,dated_rules=True)
        a.step('2026-04-21',{},['600001'])
        a.step('2026-04-22',{'600001':(10,10,1,10,0,10,10)},[])
        a.step('2026-04-23',{'600001':(9,9,1,10,0,9,9)},[])
        self.assertFalse(a.trades)
        self.assertLess(a.nav,99000)
        a.step('2026-04-24',{'600001':(8.5,8.6,1,9,0,8.7,8.4)},[])
        self.assertEqual(a.trades[0][4],2)
        self.assertLess(a.trades[0][5],-.15)

    def test_bid_floor_tail_uses_completed_returns_only(self):
        from short_frontier import peer_signal
        c=dict(i=20,codes=pd.Index(range(16)),tradeable=np.arange(16)==0,
               sector_up=np.full(16,.6),location=np.full(16,.8))
        for key,v in dict(low=9.8,close=10.,adj=1.,stock_net=1.,sector_net=1.,liquid=4e8,
                          intraday=.01,strength=.01,share_ratio=.8,vwap=9.9,industry=1,downside=.4).items():
            c[key]=np.full((22,16),v)
        c['share_ratio'][19]=.9
        c['vol']=np.full((22,16),.02)
        c['max_gain']=np.full((22,16),.06)
        self.assertFalse(peer_signal(c,'holdBidNear'))
        c['low'][20]=9.85
        self.assertEqual(peer_signal(c,'holdBidBoth'),[0])
        c['vol'][20]=.04
        self.assertFalse(peer_signal(c,'holdBidBoth'))
        self.assertEqual(peer_signal(c,'holdBidNear'),[0])
        c['strength'][21]=-.1
        self.assertEqual(peer_signal(c,'holdBidTail'),[0])
        c['strength'][2]=-.06
        self.assertFalse(peer_signal(c,'holdBidTail'))
        self.assertEqual(peer_signal(c,'holdBidFloor'),[0])
        c['low'][20]=9.7
        self.assertFalse(peer_signal(c,'holdBidFloor'))

    def test_peer_support_excludes_own_flow_and_requires_five_valid_peers(self):
        from short_frontier import peer_support
        groups=np.array([1]*6+[0,2])
        flows=np.array([100.,1,1,1,-2,-2,100,100])
        self.assertFalse(peer_support(groups,flows)[0])
        flows[1]=5
        self.assertTrue(peer_support(groups,flows)[0])
        flows[0]=.01
        self.assertTrue(peer_support(groups,flows)[0])
        flows[2]=np.nan
        self.assertFalse(peer_support(groups,flows).any())

    def test_repair_uses_prior_breadth_and_completed_gap_window(self):
        from short_frontier import peer_signal
        c=dict(i=20,codes=pd.Index(range(16)),tradeable=np.arange(16)==0,
               sector_up=np.full(16,.6),location=np.full(16,.7),rising=.6,advance=np.full(21,.4))
        for key,v in dict(low=9.8,close=10.,adj=1.,stock_net=1.,sector_net=1.,liquid=4e8,
                          intraday=.01,strength=.01,share_ratio=.8,vwap=9.9,industry=1,gap=0.).items():
            c[key]=np.full((21,16),v)
        c['strength'][19,1:]=-.02
        self.assertFalse(peer_signal(c,'holdRepairLead'))
        c['advance'][18]=.2
        c['industry'][19,-1]=0
        self.assertFalse(peer_signal(c,'holdRepairLead'))
        c['industry'][19,-1]=1
        c['gap'][18:20,0]=-.011
        self.assertEqual(peer_signal(c,'holdRepairGap'),[0])
        c['gap'][20,0]=-.011
        self.assertFalse(peer_signal(c,'holdRepairGap'))
        self.assertEqual(peer_signal(c,'holdRepairLead'),[0])
        c['stock_net'][19,0]=-1
        self.assertFalse(peer_signal(c,'holdRepairLead'))

    def test_diffusion_uses_same_peers_and_lagged_flows(self):
        from short_frontier import peer_signal
        c=dict(i=3,codes=pd.Index(range(6)),tradeable=np.arange(6)==0,
               sector_up=np.full(6,.6),location=np.full(6,.7))
        for key,v in dict(low=9.8,close=10.,adj=1.,stock_net=1.,sector_net=1.,liquid=4e8,
                          intraday=.01,strength=0.,share_ratio=.8,vwap=9.9,industry=1).items():
            c[key]=np.full((4,6),v)
        c['stock_net'][3]=-100.
        self.assertEqual(peer_signal(c,'holdSpreadStay'),[0])
        self.assertFalse(peer_signal(c,'holdSpreadTurn'))
        c['stock_net'][1]=-1.
        self.assertEqual(peer_signal(c,'holdSpreadTurn'),[0])
        self.assertFalse(peer_signal(c,'holdSpreadRetest'))
        c['low'][2]=9.7
        c['share_ratio'][2]=.9
        self.assertEqual(peer_signal(c,'holdSpreadRetest'),[0])
        c['industry'][1,1]=2
        self.assertFalse(peer_signal(c,'holdSpreadTurn'))
        c['industry'][1,1]=1
        c['stock_net'][1,1]=np.nan
        self.assertFalse(peer_signal(c,'holdSpreadTurn'))

    def test_peer_signal_requires_prior_money_not_same_day_money(self):
        from short_frontier import peer_signal
        c=dict(i=3,codes=pd.Index(list('ABCDEF')),tradeable=np.ones(6,dtype=bool),
               sector_up=np.full(6,.6),location=np.full(6,.7))
        for key,v in dict(low=9.8,close=10.,adj=1.,stock_net=1.,sector_net=1.,liquid=4e8,
                          strength=0.,share_ratio=.8,vwap=9.9).items():
            c[key]=np.full((4,6),v)
        c['industry']=np.ones((4,6),dtype=int)
        c['stock_net'][3]=-1
        self.assertEqual(peer_signal(c,'holdPeers'),list('ABC'))
        self.assertFalse(peer_signal(c,'holdRotation'))
        c['sector_net'][1]=-1
        self.assertEqual(peer_signal(c,'holdRotation'),list('ABC'))
        c['intraday']=np.full((4,6),.01)
        c['share_ratio'][2]=1
        self.assertEqual(peer_signal(c,'holdFloor'),list('ABC'))
        self.assertFalse(peer_signal(c,'holdPersist'))
        c['low'][3]=9.7
        self.assertFalse(peer_signal(c,'holdFloor'))
        c['stock_net'][2]=-1
        self.assertFalse(peer_signal(c,'holdPeers'))

    def test_resilience_requires_lagged_peer_support_not_future_prices(self):
        from short_frontier import peer_signal
        c=dict(i=3,codes=pd.Index(range(16)),tradeable=np.ones(16,dtype=bool),
               sector_up=np.full(16,.6),location=np.full(16,.7),industry=np.ones((5,16),dtype=int))
        for key,v in dict(low=9.9,close=10.,adj=1.,stock_net=1.,sector_net=1.,liquid=4e8,
                          strength=0.,share_ratio=.8,vwap=9.9).items():
            c[key]=np.full((5,16),v)
        c['strength'][2]=-.02
        c['strength'][2,0]=-.005
        c['stock_net'][3:]=-100
        c['strength'][4]=np.nan
        self.assertEqual(peer_signal(c,'holdResistWide'),[0])
        self.assertEqual(peer_signal(c,'holdFund3'),[0])
        c['stock_net'][0,0]=np.nan
        self.assertFalse(peer_signal(c,'holdFund3'))
        c['stock_net'][0,0]=1
        c['industry'][0,0]=2
        self.assertFalse(peer_signal(c,'holdRelative3'))
        c['industry'][0,0]=1
        self.assertFalse(peer_signal(c,'holdResistLow'))
        c['stock_net'][2,1:10]=-1
        self.assertFalse(peer_signal(c,'holdResistWide'))
        self.assertEqual(peer_signal(c,'holdResist'),[0])
        c['low'][2]=9.8
        c['share_ratio'][2]=1
        self.assertEqual(peer_signal(c,'holdResistLow'),[0])
        c['industry'][2,1]=0
        self.assertFalse(peer_signal(c,'holdResist'))

    def test_trend_reset_uses_only_first_sector_pullback_and_continuous_membership(self):
        from short_frontier import peer_signal
        c=dict(i=8,codes=pd.Index(range(16)),tradeable=np.ones(16,dtype=bool),
               sector_up=np.full(16,.6),location=np.full(16,.7),industry=np.ones((9,16),dtype=int),
               peer_return=np.full(16,.03))
        for key,v in dict(low=9.9,close=10.,adj=1.,stock_net=1.,sector_net=1.,liquid=4e8,
                          strength=.005,share_ratio=.8,vwap=9.9,intraday=.01,month=.04).items():
            c[key]=np.full((9,16),v)
        c['strength'][7]=-.02
        c['strength'][7,0]=-.01
        self.assertEqual(peer_signal(c,'holdTrendLead'),[0])
        c['industry'][0,0]=2
        self.assertFalse(peer_signal(c,'holdTrendReset'))
        c['industry'][0,0]=1
        c['strength'][3]=-.03
        self.assertFalse(peer_signal(c,'holdTrendReset'))

    def test_peer_gap_history_stops_at_signal_and_requires_complete_window(self):
        from short_frontier import peer_signal
        c=dict(i=20,codes=pd.Index(list('ABCDEF')),tradeable=np.ones(6,dtype=bool),
               sector_up=np.full(6,.6),location=np.full(6,.7),industry=np.ones((22,6),dtype=int))
        for key,v in dict(low=9.8,close=10.,adj=1.,stock_net=1.,sector_net=1.,liquid=4e8,
                          strength=0.,share_ratio=.8,vwap=9.9,gap=.005).items():
            c[key]=np.full((22,6),v)
        c['gap'][21]=np.nan
        c['gap'][1,0]=np.nan
        c['gap'][1:4,1]=-.01
        c['gap'][1:12,2]=0
        c['gap'][1:3,3]=-.01
        self.assertEqual(peer_signal(c,'holdGapBoth'),list('DEF'))
        self.assertEqual(peer_signal(c,'holdGapTail'),list('CDE'))
        self.assertEqual(peer_signal(c,'holdGapDrift'),list('BDE'))

    def test_probe_budget_uses_prior_session_only(self):
        from short_frontier import probe_weight
        c=dict(i=1)
        for key,v in dict(low=[1,1],high=[3,3],close=[2.5,1],residual=[.1,-.1],
                          downside=[.4,.9]).items():
            c[key]=np.array(v)[:,None]
        for name in ('holdRelativeProbe','holdCloseProbe','holdRiskProbe'):
            self.assertEqual(probe_weight(c,0,name),.15)
        c.update(close=np.array([[1],[3]]),residual=np.array([[-1],[1]]),
                 downside=np.array([[.6],[.1]]))
        for name in ('holdRelativeProbe','holdCloseProbe','holdRiskProbe'):
            self.assertEqual(probe_weight(c,0,name),.05)

    def test_scaled_position_charges_two_fees_and_counts_one_entry(self):
        from unittest.mock import patch
        from short_frontier import scale_position
        a=Account(1,.99,.015,dated_rules=True)
        a.daily=[('2026-12-28',a.nav)]
        a.orders=['600001']
        c=dict(day_str='2026-12-29',add_bars=lambda _:None,
               bars={'600001':(10,10,1,10,0,10.2,9.7)})
        with patch('pathlib.Path.exists',return_value=True), patch('subprocess.check_output') as tape:
            tape.return_value=b'{"limit":10,"price":9.95,"shares":90000}'
            self.assertEqual(scale_position(a,c,'600001',dict(bid=.99)),'size')
            self.assertEqual(a.cash,100000)
            tape.return_value=b'{"limit":10,"price":9.95,"shares":100000}'
            self.assertEqual(scale_position(a,c,'600001',dict(bid=.99)),'scaled')
        a.step(c['day_str'],c['bars'],[])
        self.assertAlmostEqual(a.cash,100000-19900-10-.199)
        self.assertEqual(a.book['600001'][2],2000)
        self.assertFalse(a.trades)

    def test_recovered_queue_requires_adjusted_touch_and_lagged_flow(self):
        c=dict(i=1,codes=pd.Index(['A']),tradeable=np.array([True]),location=np.array([.7]))
        for k,v in dict(low=[10,4.8],adj=[1,2],close=[10,5],vwap=[10,4.9],
                        share_ratio=[1,.8],stock_net=[1,np.nan],sector_net=[1,np.nan]).items():
            c[k]=np.array(v,dtype=float)[:,None]
        self.assertEqual(recovered_queue(c,['missing','A']),['A'])
        c['stock_net'][0]=-1
        c['stock_net'][1]=1
        self.assertEqual(recovered_queue(c,['A'],True),['A'])
        self.assertEqual(recovered_queue(c,['A'],True,True),[])
        c['stock_net'][0]=1
        for k,v in [('low',4.9),('vwap',5),('share_ratio',1)]:
            changed=dict(c)
            changed[k]=np.array([[0],[v]])
            self.assertEqual(recovered_queue(changed,['A']),[])

    def test_wait_bid_never_uses_opening_print_after_observing_gap(self):
        c=dict(i=1,codes=pd.Index(['A']),gap=np.array([[0.],[-.012]]))
        a=Account(1,.99,.015)
        self.assertEqual(queue_order(a,c,['A'],'holdRest','washHold'),'gap')
        self.assertFalse(a.orders)
        self.assertEqual(queue_order(a,c,['A'],'holdRestDeep','washHold'),'A')
        self.assertEqual(a.order_bids['A'],.985)
        self.assertTrue(a.day_limit)

    def test_flow_queue_requires_both_prior_flows(self):
        c=dict(i=1,codes=pd.Index(['A']),tradeable=np.array([True]),
               sector_up=np.array([.6]),location=np.array([.7]))
        for key,value in [('industry',1),('liquid',4e8),('strength',-.01),('share_ratio',.8),
                          ('close',10.),('vwap',9.9),('sector_net',1.),('stock_net',1.)]:
            c[key]=np.full((2,1),value)
        c['stock_net'][1]=c['sector_net'][1]=np.nan
        self.assertEqual(flow_queue(c),['A'])
        wide={k:np.repeat(v,5,axis=-1) for k,v in c.items() if isinstance(v,np.ndarray)}
        wide.update(i=1,codes=pd.Index(list('ABCDE')))
        wide['liquid'][1]=np.arange(4,9)*1e8
        self.assertEqual(flow_queue(wide),list('EDC'))
        self.assertEqual(flow_queue(wide,10),list('EDCBA'))
        for key in ('sector_net','stock_net'):
            c[key][1]=1
            for prior in (np.nan,0,-1):
                c[key][0]=prior
                self.assertEqual(flow_queue(c),[])
            c[key][0]=1

    def test_separate_open_and_resting_cash(self):
        c=dict(i=0,codes=pd.Index(['A','B']),gap=np.zeros((1,2)))
        for variant,weight in [('holdHalf',.1),('holdFull',.2)]:
            a=Account(1,.99,.015)
            a.daily=[('2026-11-09',a.nav)]
            a.orders=['A']
            self.assertEqual(queue_order(a,c,['B'],variant,'washHold'),'B')
            self.assertEqual(a.resting,{'B'})
            bars=dict.fromkeys(['A','B'],(10,10,1,10,0,10,9.5))
            a.step('2026-11-10',bars,[])
            self.assertEqual(list(a.book),['B'])
            self.assertEqual(a.book['B'][2],1000 if weight==.1 else 2000)
            self.assertLessEqual(a.book['B'][1],100000*weight)

    def test_no_recycling_or_duplicate_position(self):
        a=Account(1,.99,.015)
        a.book={'A':None}
        a.cash=10009
        c=dict(i=0,codes=pd.Index(['A','B']),gap=np.zeros((1,2)))
        self.assertEqual(queue_order(a,c,['A','B'],'holdSpare','washHold'),'cash')
        self.assertFalse(a.orders)
        a.cash=10010
        self.assertEqual(queue_order(a,c,['A','B'],'holdSpare','washHold'),'B')
        self.assertEqual(a.order_weights,{'B':.1})

    def test_queue_preserves_orders_and_uses_only_open_and_previous_flow(self):
        c=dict(i=1,codes=pd.Index(['A','B']),gap=np.array([[0,0],[0,.01]]),
               stock_net=np.array([[1,1],[-1,-1]]))
        a=SimpleNamespace(book={},nav=100000,peak=100000,cash=100000,orders=['A'],
                          day_limit=True,resting={'A'},order_bids={'A':.99})
        self.assertEqual(queue_order(a,c,['A','B'],'holdFirm','washHold'),'B')
        self.assertEqual(a.orders,['A','B'])
        self.assertEqual(a.order_bids,{'A':.99,'B':.97})
        self.assertEqual(a.resting,{'A','B'})
        self.assertEqual(queue_order(a,c,['A','B'],'holdFirm','washHold'),'duplicate')

    def test_queue_rejects_without_changing_existing_order(self):
        a=SimpleNamespace(book={},nav=100000,peak=100000,cash=30000,orders=['A'],day_limit=False)
        self.assertEqual(queue_order(a,{},['B'],'fixedTest','washFixed'),'occupied')
        a.day_limit=True
        self.assertEqual(queue_order(a,{},['B'],'fixedTest','washFixed'),'cash')
        self.assertEqual(a.orders,['A'])

    def test_new_signals_ignore_today_flow_and_compare_adjusted_lows(self):
        c=dict(i=3,codes=pd.Index(['A']),tradeable=np.array([True]),location=np.array([.7]),
               sector_up=np.array([.7]),peer_return=np.array([0.]))
        for key,value in [('industry',1),('liquid',4e8),('strength',-.01),('share_ratio',.8),
                          ('close',10.),('vwap',9.9),('low',19.),('adj',1.),('sector_net',1.),
                          ('stock_net',1.),('intraday',.01),('fast',-.04),('month',.1)]:
            c[key]=np.full((4,1),value)
        c['stock_net'][3]=c['sector_net'][3]=np.nan
        c['low'][3]=9.4
        c['adj'][3]=2
        for kind in ['holdStage','fixedSpring','holdLeader']:
            self.assertEqual(signal_entry(c,kind),['A'])
        c['low'][3]=9.6
        self.assertEqual(signal_entry(c,'fixedSpring'),[])
        c.update(advance=[.1,.3,.2,.9],rising=.3,residual=np.ones((4,1)))
        c['strength'][2]=-.03
        for kind in ('holdReset','fixedShelter','holdShelf'):
            self.assertEqual(signal_entry(c,kind),['A'])
        c['share_ratio'][3]=1
        self.assertEqual(signal_entry(c,'fixedReset'),[])
        c['stock_net'][1]=np.nan
        self.assertEqual(signal_entry(c,'holdStage'),[])

    def test_added_concentration_counts_displaced_and_resized_positions(self):
        def trade(cost):
            return dict(cost=cost,net=.1)
        a,b,c,d=[(k,'signal',y) for k,y in zip('abcd',['2025','2026','2025','2026'])]
        result=concentration({a:trade(200),c:trade(100),d:trade(300)},{a:trade(100),b:trade(250)})
        self.assertEqual(result['addedExBest'],10)
        self.assertEqual(result['addedPositiveYears'],2)
        loss=dict(cost=100,net=-.1)
        self.assertEqual(concentration({a:loss,b:loss}, {})['addedExBest'],-20)
        self.assertEqual(concentration({a:trade(200),c:trade(100)}, {})['addedPositiveYears'],1)
        self.assertEqual(result['deltaExBest'],-5)
        self.assertEqual(result['beforeLastYear'],20)
        self.assertEqual(result['bestShare'],.75)
        self.assertIsNone(concentration({a:trade(1)}, {})['addedExBest'])

    def test_spread_uses_distinct_lagged_industries(self):
        c=dict(i=1,codes=pd.Index(list('ABC')),industry=np.array([[1,1,2],[1,2,2]]),
               liquid=np.array([[0,0,0],[6,5,4]]),stock_net=np.array([[1,1,1],[-1,-1,-1]]),
               low=np.array([[1,1,1],[1,1,.9]]),sector_up=[.7,.4,.6],rising=.5)
        self.assertEqual(spread_orders(c,'spreadGuard',np.ones(3,bool)),['A','C'])
        self.assertEqual(spread_bid(c,'spreadGuard',0),.98)
        self.assertEqual(spread_bid(c,'spreadGuard',2),.97)
        self.assertEqual(spread_bid(c,'spreadFlow',2),.98)

    def test_wash_limit_is_frozen_and_bounded(self):
        self.assertEqual(wash_bid('washFixed',9,10),.98)
        self.assertEqual(wash_bid('washCost',9,10),.965)
        self.assertEqual(wash_bid('washJoint',10,10),.985)
        self.assertEqual(wash_bid('washJoint',np.nan,10),.97)
        self.assertAlmostEqual(wash_bid('washCost',9.9,10),.9801)

    def test_edge_uses_lagged_flows_and_only_raises_fresh_supported_targets(self):
        c=dict(i=3,codes=pd.Index(['A']),tradeable=np.array([True]),location=np.array([.8]),
               sector_up=np.array([.8]),day_str='today',advance=np.array([.1,.3,.4,.6]),rising=.6)
        for key,value in [('industry',1),('liquid',4e8),('strength',.01),('share_ratio',.8),
                          ('close',10),('vwap',9.9),('low',9),('residual',.01),('sector_net',1.),
                          ('stock_net',1.),('intraday',.01)]:
            c[key]=np.full((4,1),value)
        c['strength'][2]=-.03
        c['stock_net'][3]=c['sector_net'][3]=np.nan
        self.assertEqual(edge_order(c,'edgeWash'),['A'])
        a=SimpleNamespace(book={'A':(1,100,1,102,None,'today')},exit_targets={'A':.015})
        edge_exit('edgeHold',c,a)
        self.assertAlmostEqual(a.exit_targets['A'],.03)
        c['vol']=np.full((4,1),.06)
        edge_exit('washRange',c,a)
        self.assertAlmostEqual(a.exit_targets['A'],.04)
        c['location'][0]=.2
        c['close'][3]=9
        edge_exit('washJoint',c,a)
        self.assertAlmostEqual(a.exit_targets['A'],.04)
        c['location'][0]=.8
        c['close'][3]=10
        c['sector_net'][2]=-1
        self.assertEqual(edge_order(c,'edgeWash'),[])
        a.exit_targets['A']=.015
        edge_exit('edgeHold',c,a)
        self.assertEqual(a.exit_targets['A'],.015)

    def test_event_fill_is_after_confirmation_and_exit_is_t_plus_one(self):
        a=Account(1,target=.015,dated_rules=True)
        a.step('2026-12-24',{},[])
        bar=(10.4,10.1,1,10,0,10.8,9.8)
        c=dict(day_str='2026-12-25',bars={'600001':bar},add_bars=lambda codes:None)
        e=dict(code='600001',price=9.95,limit=10,shares=300000,date=c['day_str'])
        self.assertEqual(event_entry(a,c,e),'filled')
        self.assertAlmostEqual(a.cash,80000-fee(20000,False,c['day_str'],'600001',2000))
        self.assertEqual(event_entry(a,c,e),'occupied_or_guarded')
        a.step(c['day_str'],c['bars'],[])
        self.assertFalse(a.trades)
        a.step('2026-12-28',c['bars'],[])
        self.assertEqual(a.trades[0][1:5],('2026-12-25','2026-12-25','2026-12-28',1))
        self.assertEqual(a.stats()['entries'],1)

    def test_event_rechecks_price_volume_and_capacity(self):
        a=Account(1,slip=.002)
        a.step('2026-12-24',{},[])
        c=dict(day_str='2026-12-25',bars={'600001':(10,10,1,10,0,10.8,9.8)},add_bars=lambda codes:None)
        e=dict(code='600001',price=9.98,limit=10,shares=300000,date=c['day_str'])
        self.assertEqual(event_entry(a,c,e),'not_crossed')
        self.assertEqual(event_entry(a,c,dict(e,price=9.9,shares=1000)),'size')
        a.orders=['600003']
        self.assertEqual(event_entry(a,c,e),'occupied_or_guarded')
        self.assertEqual(a.cash,100000)

    def test_persistence_and_retouch_freeze_before_later_cross(self):
        from short_frontier import reconfirm,overnight_safe
        path=[dict(end=581+i,price=p,net=n,avg=9.95,shares=v) for i,(p,n,v) in enumerate([
            (10,12,500),(9.94,9,240),(9.96,11,300),(10,13,500),(9.96,14,250),(9.95,15,300)])]
        hit=dict(code='600001',prev=10.1,signal=dict(price=9.98,net=10,finalNet=10,end=580,bid=9.9,avg=9.96),path=path)
        self.assertIsNone(reconfirm(hit,False))
        frozen=reconfirm(dict(hit,path=path[:4]),True)
        self.assertEqual(frozen['signal'],dict(end=584,price=9.98))
        self.assertEqual(frozen['limits'],[])
        confirmed=reconfirm(hit,True)
        self.assertEqual(confirmed['signal'],frozen['signal'])
        self.assertEqual([x['end'] for x in confirmed['limits']],[586])
        path[1]['shares']=600
        self.assertIsNone(reconfirm(hit,True))
        path[1].update(price=10,net=13)
        self.assertEqual(reconfirm(hit,False)['signal']['end'],582)
        path[0]['net']=-1
        self.assertIsNone(reconfirm(hit,False))
        c=dict(i=20,codes=pd.Index(['600001']),gap=np.zeros((21,1)))
        c['gap'][18:]=-.02
        self.assertTrue(overnight_safe(c,'600001'))
        c['gap'][17]=-.02
        self.assertFalse(overnight_safe(c,'600001'))
        c['gap'][17]=np.nan
        self.assertFalse(overnight_safe(c,'600001'))

    def test_partial_reserves_and_charges_each_slice(self):
        from short_frontier import sliced_entry
        a=Account(1)
        a.daily=[('2026-11-04',100000)]
        c=dict(day_str='2026-11-05',bars={'600001':(10,10,1,10,0,11,9)},add_bars=lambda codes:None)
        bar=dict(end=590,price=9.98,shares=65000,net=12,prior=10,above=True)
        hit=dict(code='600001',signal=dict(price=10,end=588),limits=[bar,dict(bar,end=591,net=-1)])
        state,fills=sliced_entry(a,c,hit,False)
        self.assertEqual((state,[r['qty'] for r in fills]),('partial',[600,600]))
        self.assertAlmostEqual(a.cash,100000-2*(6000+fee(6000,False,c['day_str'],'600001',600)))
        self.assertEqual(a.book['600001'][2],1200)
        b=Account(1)
        b.daily=a.daily
        self.assertEqual(len(sliced_entry(b,c,hit,True)[1]),1)
        for limits in ([bar,bar],[dict(bar,end=589)],[dict(bar,end=594)]):
            d=Account(1)
            d.daily=a.daily
            self.assertFalse(sliced_entry(d,c,dict(hit,limits=limits),False)[1])
            self.assertEqual(d.cash,100000)
        d.slip=.002
        self.assertFalse(sliced_entry(d,c,hit,False)[1])

    def test_peer_bid_requires_prior_flow_and_three_known_openings(self):
        c=dict(i=1,codes=pd.Index(list('ABC')),gap=np.full((2,3),.02),
               industry=np.ones((2,3),int),st=np.zeros((2,3)),quality=np.ones((2,3),bool))
        for key,value in [('stock_net',1),('sector_net',1),('share_ratio',.8),
                          ('liquid',4e8),('strength',-.03)]:
            c[key]=np.array([[value]*3,[np.nan]*3])
        self.assertEqual(peer_bid(c,True),{'A':1.02*.98})
        c['share_ratio'][0]=1
        self.assertFalse(peer_bid(c,True))
        self.assertTrue(peer_bid(c,False))
        c['gap'][1,2]=np.nan
        self.assertFalse(peer_bid(c,False))
        c['gap'][1,2]=.02
        c['sector_net'][0]=np.nan
        self.assertFalse(peer_bid(c,False))

    def test_shock_cap_never_increases_weights_and_only_exits_fresh_losses(self):
        c=dict(i=0,codes=pd.Index(list('ABC')),rising=.15,day_str='today',
               close=np.array([[9,9,9]]),vwap=np.array([[10,10,10]]),
               location=[.1]*3,sector_up=[.1]*3)
        a=SimpleNamespace(orders=list('ABC'),order_weights={'A':.04},exit_targets={},
                          book={'A':(1,100,1,90,None,'today'),'B':(1,100,1,90,None,'prior'),
                                'C':(1,100,1,101,None,'today')})
        shock_book('shockPeer',c,a)
        self.assertEqual(a.order_weights['A'],.04)
        self.assertLessEqual(sum(a.order_weights.values()),.3)
        self.assertEqual(a.exit_targets,{'A':None})

    def test_overnight_uses_mark_and_excludes_delayed_sales(self):
        s=overnight([dict(age=1,intraday=-.1,gap=-.019),dict(age=2,gap=-.2)])
        self.assertAlmostEqual(s['gapMean'],-.019/.9)
        self.assertEqual((s['belowMinus2'],s['delayed']),(1,1))
        self.assertIsNone(overnight([])['gapWorst'])

    def test_gap_history_excludes_signal_and_future(self):
        c=dict(i=20,gap=np.zeros((22,4)),intraday=np.ones((22,4)))
        c['gap'][0]=-.03
        c['gap'][1,1]=-.03
        c['gap'][2,2]=np.nan
        c['gap'][20:]=-.03
        mask=np.array([True,True,True,False])
        self.assertEqual(gap_support(c,'gapQuiet',mask).tolist(),[True,False,False,False])
        c['i']=19
        self.assertFalse(gap_support(c,'gapQuiet',mask).any())

    def test_opening_orders_do_not_use_later_bars(self):
        c=dict(i=3,codes=['000001','000002'],advance=[.1,.3,.5,.9])
        for key,value in dict(gap=.03,industry=1,liquid=5e8,strength=-.02,st=0,quality=True,
                              stock_net=1,sector_net=1,share_ratio=.8,downside=.3,vol=.02).items():
            c[key]=np.full((4,2),value)
        variants=HARVEST+TAIL+CLUSTER+QUALITY+RETENTION+STABILITY+REENTRY+DEFENSE+SUPPORT+CAPACITY+RETEST_COST+RELATIVE+BASE_BUILD+REBOUND_EXIT
        orders={name:launch_orders(c,name) for name in LAUNCH+OPEN_RISK+PAIR+variants}
        self.assertTrue(all(orders[k]==orders['pairDeep'] for k in variants))
        self.assertTrue(all(len(bids)==2 and max(bids.values())<1.03 for bids in orders.values()))
        for key in ('liquid','strength','stock_net','sector_net','share_ratio','vol','quality'):
            c[key][3]=0
        self.assertEqual(orders,{name:launch_orders(c,name) for name in orders})
        self.assertAlmostEqual(orders['pairDeep']['000001'],1.03*.98)
        self.assertFalse(launch_orders(c,'flipDeep'))
        c['stock_net'][2]=c['sector_net'][2]=-1
        self.assertFalse(launch_orders(c,'pairDeep'))
        self.assertTrue(launch_orders(c,'flipDeep'))
        self.assertFalse(launch_orders(c,'flipCrowd'))
        c['advance'][0]=.2
        self.assertTrue(all(not launch_orders(c,name) for name in PAIR+TURN))
        c['gap'][3,1]=0
        self.assertEqual(launch_orders(c,'openPair'),{})

    def test_tail_decisions_are_fixed_at_close(self):
        c=dict(i=1,codes=pd.Index(['A','B']),day_str='2026-11-16',location=[.2,.7],
               intraday=np.array([[0,0],[-.04,.01]]),share_ratio=np.full((2,2),.8),
               stock_net=np.array([[1,1],[-1,-1]]),sector_net=np.ones((2,2)))
        def run(name):
            a=SimpleNamespace(orders=['A','B'],book={'A':(1,100,1,97,'2026-11-13',c['day_str'])},
                              order_weights={},order_bids={},exit_targets={'A':.015})
            tail_plan(name,c,a)
            return a
        self.assertEqual(run('pairDeep').exit_targets['A'],.015)
        self.assertFalse(run('brokenOpen').order_weights)
        self.assertEqual(run('fadeSize').order_weights,{'A':.1})
        self.assertIsNone(run('fadeOpen').exit_targets['A'])
        self.assertEqual(run('flowBid').order_bids,{'B':.995})
        c['stock_net'][0,1]=-1
        self.assertFalse(run('flowBid').order_bids)
        self.assertEqual(run('stableBid').order_bids,{'B':.995})

    def test_concentration_and_limited_resting_orders(self):
        c=dict(i=1,codes=pd.Index(list('ABCDEF')),location=[.2,.2,.2,.7,.7,.7],
               industry=np.array([[1,1,1,2,0,0],[0]*6]),
               sector_net=np.array([[-1,-1,-1,1,np.nan,np.nan],[1]*6]),
               stock_net=np.ones((2,6)),share_ratio=np.ones((2,6)))
        def run(name):
            a=SimpleNamespace(orders=list('ABCDEF'),order_weights={},order_bids={},resting=None,day_limit=False)
            cluster_plan(name,c,a)
            return a
        self.assertFalse(run('pairDeep').order_weights)
        self.assertAlmostEqual(sum(run('clusterWeak').order_weights.values()),.2)
        self.assertEqual(run('clusterRest').resting,{'D'})
        self.assertEqual(run('clusterBid').order_bids,{'D':.995})
        self.assertFalse(run('clusterDry').order_bids)
        for volume in (1,0,np.nan):
            c['share_ratio'][1,3]=volume
            self.assertFalse(run('restThin').day_limit)
        c['share_ratio'][1,3]=.95
        for name in RETENTION:
            self.assertEqual(run(name).resting,{'D'})
        c.update(vwap=np.full((2,6),9.7),close=np.full((2,6),10))
        self.assertAlmostEqual(run('restAnchor').order_bids['D'],.97)
        c['sector_net'][0,:]=np.nan
        self.assertFalse(run('clusterWeak').order_weights)
        self.assertFalse(run('clusterRest').day_limit)

    def test_stability_only_uses_completed_data(self):
        c=dict(i=3,stock_net=np.ones((4,1)),sector_net=np.ones((4,1)),
               share_ratio=np.array([[1],[1],[1],[.8]]),low=np.ones((4,1)),
               close=np.ones((4,1)),vwap=np.ones((4,1)),vol=np.full((4,1),.03),
               sector_up=[.4],rising=.4)
        a=SimpleNamespace(nav=95,peak=100)
        c['stock_net'][3,0]=np.nan
        self.assertTrue(all(stable_order(k,c,a,0) for k in STABILITY[2:]))
        c['stock_net'][1,0]=np.nan
        c['share_ratio'][3,0]=1
        c['low'][3,0]=.9
        c['vol'][3,0]=np.nan
        c['sector_up'][0]=np.nan
        a.nav=94
        self.assertFalse(any(stable_order(k,c,a,0) for k in STABILITY[2:]))

    def test_drawdown_reentry_requires_confirmation(self):
        c=dict(i=3,codes=pd.Index(['A']),industry=np.ones((4,1),int),
               location=[.7],share_ratio=np.full((4,1),.8),stock_net=np.ones((4,1)),
               sector_net=np.ones((4,1)),close=np.ones((4,1)),vwap=np.ones((4,1)),
               low=np.ones((4,1)),downside=np.full((4,1),.4),vol=np.full((4,1),.02),
               day='day',risk={'day':True},rising=.6)
        def rests(name,nav=94):
            a=SimpleNamespace(nav=nav,peak=100,orders=['A'],resting=None,day_limit=False)
            cluster_plan(name,c,a)
            return a.day_limit
        self.assertTrue(all(rests(k) for k in REENTRY if k.startswith('resume')))
        self.assertFalse(rests('steadyBrake'))
        c['vwap'][3,0]=np.nan
        self.assertFalse(any(rests(k) for k in REENTRY))
        c['vwap'][3,0]=1
        c['sector_net'][2,0]=-.5
        self.assertFalse(rests('extendFlow'))
        self.assertTrue(rests('extendFlow',95))
        c['sector_net'][2,0]=np.nan
        self.assertFalse(rests('extendFlow',95))
        c['sector_net'][2,0]=1
        c['location'][0]=.55
        self.assertTrue(rests('extendCost',95))
        self.assertFalse(rests('steadyBrake',95))

    def test_peer_orders_limit_each_group_and_respect_drawdown(self):
        c=dict(i=1,codes=pd.Index(list('ABC')),day_str='2026-12-25',
               industry=np.ones((2,3),int),share_ratio=np.array([[1,1,1],[.8,.8,1.2]]),
               stock_net=np.ones((2,3)),sector_net=np.ones((2,3)),location=[.7,.8,.2],
               close=np.array([[1,1,1],[1,1,.9]]),vwap=np.ones((2,3)))
        def run(nav):
            a=SimpleNamespace(orders=list('ABC'),nav=nav,peak=100,order_weights={},day_limit=False,
                              resting=None,book={'D':(1,100,1,101,'old',c['day_str'])},exit_targets={'D':.015})
            cluster_plan('peerExit',c,a)
            return a
        a=run(95)
        self.assertEqual(a.resting,{'A'})
        self.assertEqual(a.order_weights,{'C':.1})
        self.assertAlmostEqual(a.exit_targets['D'],.01)
        self.assertIsNone(run(94).resting)
        c['stock_net'][0,0]=np.nan
        self.assertEqual(run(95).resting,{'B'})

    def test_support_is_frozen_before_open_without_replacing_primary(self):
        c=dict(i=3,codes=pd.Index(['A','B']),advance=[.1,.4,.5,.5,.9],
               primary=np.array([False,False]),location=np.array([.65,.7]),sector_up=np.ones(2))
        for name in ('tradeable','support_reclaim','reversal'):
            c[name]=np.ones(2,dtype=bool)
        for key,value in dict(strength=-.02,liquid=4e8,share_ratio=.8,stock_net=1.,sector_net=1.,
                              close=10.,vwap=9.9,residual=.01,low=9.).items():
            c[key]=np.full((5,2),value)
            c[key][4]=np.nan
        c['share_ratio'][2]=2
        c['liquid'][3,1]=5e8
        c['stock_net'][3]=np.nan
        for name in SUPPORT[3:]:
            self.assertEqual(support_order(c,name),['B'])
        c['stock_net'][2]=-1
        self.assertFalse(support_order(c,'addCost'))
        for name in RELATIVE[2:]+BASE_BUILD[2:]:
            self.assertEqual(support_order(c,name),['B'])
        c['residual'][3]=0
        self.assertFalse(support_order(c,'relFloor'))
        c.update(industry=np.ones((5,2)),trend=np.ones((5,2)),month=np.ones((5,2)),
                 peer_return=np.zeros(2),gap=np.full((5,2),-.03),intraday=np.full((5,2),.01),rising=.2)
        c['location'][:]=.8
        c['stock_net'][2,0]=1
        for name in BASE_BUILD[2:]+REBOUND_EXIT[3:]:
            self.assertEqual(support_order(c,name),['A'])
        c['sector_net'][2,0]=np.nan
        self.assertFalse(support_order(c,'baseFlow'))
        c['sector_net'][2,0]=1
        c['residual'][3]=.01
        c['stock_net'][2]=1
        c['primary'][0]=True
        self.assertFalse(support_order(c,'addCost'))
        self.assertFalse(support_order(c,'relCost'))
        c['primary'][0]=False
        c['sector_net'][2]=np.nan
        self.assertFalse(support_order(c,'addCost'))
        self.assertFalse(support_order(c,'relCost'))

    def test_capacity_does_not_raise_capped_weights(self):
        a=SimpleNamespace(orders=list('ABCD'),order_weights={'B':.05},resting={'B','C'})
        c=dict(i=3,rising=.4)
        capacity_plan('basketHalf',c,a)
        self.assertEqual(a.order_weights,{'A':.125,'B':.05,'C':.125,'D':.125})
        capacity_plan('slotRisk',c,a)
        self.assertEqual(len(a.orders),4)
        c['rising']=.2
        capacity_plan('slotRisk',c,a)
        self.assertEqual(a.orders,['A','B'])
        self.assertEqual(a.resting,{'B'})

    def test_extra_retest_never_replaces_an_existing_bid(self):
        c=dict(i=3,codes=pd.Index(list('ABCD')),location=[.55]*4,sector_up=np.ones(4),rising=.4)
        for k in ('stock_net','sector_net','close','vwap','share_ratio','residual','low'):
            c[k]=np.ones((4,4))
        c['share_ratio'][3]=.8
        c['stock_net'][3]=np.nan
        c['sector_net'][3]=np.nan
        def run(name,nav=95):
            a=SimpleNamespace(orders=list('ABCD'),resting={'A'},book={'B':1},nav=nav,peak=100)
            additional_bid(name,c,a)
            self.assertEqual(a.orders,list('ABCD'))
            return a.resting
        for name in RETEST_COST[2:]:
            self.assertEqual(run(name),{'A','C'})
            self.assertEqual(run(name,94),{'A'})
        c['sector_net'][2]=np.nan
        self.assertEqual(run('bidBidirectional'),{'A'})

    def test_stability_excludes_last_year_and_does_not_drop_losses(self):
        book={1:dict(exit='2024-01-02',net=-.1),2:dict(exit='2026-01-02',net=.4)}
        s=stability(dict(annual={'2024':-10,'2026':50,'2025':10}),book)
        self.assertAlmostEqual(s['earlierNetPct'],-1)
        self.assertEqual(s['earlierMean'],-.1)
        self.assertAlmostEqual(s['withoutBest'],-.1)
        self.assertIsNone(stability(dict(annual={'2026':1}),{})['earlierNetPct'])

    def test_rebound_exit_uses_entry_close_and_lagged_sector(self):
        c=dict(i=1,codes=pd.Index(['A']),day_str='today',location=[.7],
               close=np.array([[9.],[10.]]),vwap=np.array([[9.],[9.9]]),
               share_ratio=np.full((2,1),.8),sector_net=np.array([[1.],[-1.]]))
        def run(name,mark,day='today'):
            a=SimpleNamespace(book={'A':(1,100,1,mark,'prior',day)},exit_targets={'A':.015})
            rebound_exit(name,c,a)
            return a.exit_targets['A']
        self.assertEqual(run('turnRecover',99),.02)
        self.assertAlmostEqual(run('turnFirm',102),.025)
        self.assertIsNone(run('turnCarry',102))
        self.assertEqual(run('turnCarry',102,'yesterday'),.015)
        c['sector_net'][0,0]=np.nan
        self.assertEqual(run('turnCarry',102),.015)
        c['location'][0]=.1
        c['close'][1,0]=9.
        self.assertEqual(run('turnSoft',98),.008)
        self.assertEqual(run('turnFloor',95),.006)

    def test_tiny_gain_below_cost_locks_only_after_entry_close(self):
        c=dict(i=0,day_str='today',codes=pd.Index(['A']),vwap=np.array([[10.]]),close=np.array([[9.9]]))
        a=SimpleNamespace(book={'A':(1,100,1,101,'prior','today')},exit_targets={'A':.01})
        capacity_plan('lockCost',c,a)
        self.assertEqual(a.exit_targets['A'],.006)
        a.exit_targets['A']=.01
        c['vwap'][0,0]=np.nan
        capacity_plan('lockCost',c,a)
        self.assertEqual(a.exit_targets['A'],.01)

    def test_resting_exit_uses_entry_close_only(self):
        self.assertEqual(resting_exit('restThin',.015,.01,.4,False),.015)
        self.assertIsNone(resting_exit('thinProtect',.015,.01,.4,False))
        for gain in [-.01,0,.015,.02]:
            self.assertEqual(resting_exit('thinProtect',.015,gain,.4,False),.015)
        self.assertEqual(resting_exit('thinAverage',.015,.01,.4,None),.015)
        self.assertEqual(resting_exit('thinLift',.015,.002,.4,True),.006)
        self.assertEqual(resting_exit('thinSmall',.015,.01,.4,True),.008)

    def test_close_targets(self):
        def target(volume):
            return harvest_target('twoSided',.015,.03,.8,volume,1,1)
        for volume in (1.5,4):
            self.assertEqual(target(volume),.04)
        for volume in (1.49,4.01,np.nan):
            self.assertEqual(target(volume),.015)
        self.assertEqual(harvest_target('twoSided',.015,-.02,.2,2,1,1),.008)
        self.assertEqual(harvest_target('flowRun',.015,.03,.8,2,1,-1),.015)

    def test_shallow_exit_boundaries(self):
        self.assertEqual(shallow_exit(0, -.01, .49, 1, 0), .01)
        self.assertEqual(shallow_exit(-.01, -.01, .49, 1, 1), .015)
        self.assertEqual(shallow_exit(-.005, -.01, .5, 1, 1), .015)
        self.assertEqual(shallow_exit(.06, .01, .8, 2, 1), .05)
        self.assertEqual(shallow_exit(.06, .01, .8, 2, np.nan), .015)

    def test_reserve_lot_and_cap(self):
        self.assertEqual(reserve_order(20,'688001',50,.05,.1,100000), (1,.1))
        self.assertEqual(reserve_order(20,'600001',50,.05,.1,100000), (1,.095))
        self.assertEqual(reserve_order(60,'688001',50,.05,.1,100000), (1.02,.095))

    def test_short_gate_rejects_each_regression(self):
        base = dict(entryDays=35, entries=60, winPct=80, drawdownPct=-4, netPct=50)
        self.assertEqual(failures(base, base), [])
        for key in base:
            self.assertEqual(failures(base, {**base,key:base[key]-.01}), [key])

    def test_reach_reorders_only_complete_crowded_days(self):
        liquid = np.array([6,5,4,3,2,1], dtype=float)
        mask = np.ones(6,dtype=bool)
        gaps = np.zeros((20,6))
        gaps[-1,4] = -.012
        gaps[-1,5] = -.01
        ids,ranked = opening_rank(liquid,mask,gaps)
        self.assertTrue(ranked)
        self.assertEqual(ids.tolist(),[4,0,1,2])
        gaps[0,0] = np.nan
        ids,ranked = opening_rank(liquid,mask,gaps)
        self.assertFalse(ranked)
        self.assertEqual(ids.tolist(),[0,1,2,3])
        gaps[0,0] = 0
        self.assertFalse(opening_rank(liquid,mask,gaps[:19])[1])
        mask[4:] = False
        self.assertFalse(opening_rank(liquid,mask,gaps)[1])

    def test_brakes_are_independent(self):
        self.assertAlmostEqual(budget(1,True,True,True,2),.2)
        self.assertAlmostEqual(budget(20,True,True,True,2),.05625)
        self.assertAlmostEqual(budget(60,True,True,True,2),.0421875)
        self.assertAlmostEqual(budget(60,False,False,True,1),.175)
        self.assertAlmostEqual(budget(60,False,False,True,2),.13125)
        self.assertAlmostEqual(budget(60,False,True,True,1),.075)

