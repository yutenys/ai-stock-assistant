import sys
import unittest
from types import SimpleNamespace
from unittest.mock import patch
import numpy as np
import pandas as pd
sys.path.insert(0,'scripts')
import cycle_ablation as study


class IndependentTrials(unittest.TestCase):
    def test_gate_requires_both_improvements_and_no_worse_downside(self):
        base=dict(winPct=71,netPct=40,drawdownPct=-12,entryDays=120)
        better=dict(base,winPct=72,netPct=41)
        self.assertTrue(study.passes(base,better,1))
        for key,value in [('winPct',71),('netPct',40),('drawdownPct',-12.001),('entryDays',119)]:
            self.assertFalse(study.passes(base,{**better,key:value},1))

    @patch.object(study,'RISK',True)
    def test_reserve_cannot_eliminate_one_lot_or_increase_budget(self):
        codes=pd.Index(['600001','688001','600002'])
        a=SimpleNamespace(orders=codes,order_bids={},order_weights=dict.fromkeys(codes,.1),nav=100000,peak=100000)
        context=dict(h=20,i=0,day='D',codes=codes,risk={'D':True},stressed={'D':False},
                     close=np.array([[94,47,20]]),distance=np.zeros((1,3)))
        study.execution(context,'lotReserve',a)
        self.assertEqual(a.order_weights['600001'],.1)
        self.assertEqual(a.order_weights['688001'],.1)
        self.assertAlmostEqual(a.order_weights['600002'],.095)
        self.assertEqual(set(a.order_bids.values()),{1.05})

    @patch.object(study,'RISK',True)
    def test_long_price_limit_and_reserve(self):
        a=SimpleNamespace(orders=['600001'],order_bids={},order_weights={'600001':.175},nav=100000,peak=100000)
        context=dict(h=60,i=0,day='D',codes=pd.Index(a.orders),risk={'D':True},stressed={'D':False})
        study.execution(context,'reserve',a)
        self.assertEqual(a.order_bids['600001'],1.02)
        self.assertAlmostEqual(a.order_weights['600001'],.175*.95)
