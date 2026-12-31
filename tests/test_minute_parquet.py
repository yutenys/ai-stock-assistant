import runpy
import unittest
from pathlib import Path

check=runpy.run_path(str(Path(__file__).resolve().parents[1]/'scripts/verify-minute-parquet.py'))['check']


class MinuteCheck(unittest.TestCase):
    def setUp(self):
        self.rows=[[t,100,100,100,100,1,100,0] for t in [*range(570,691),*range(781,901)]]
        self.daily=(1,1,1,1,241,241)

    def test_missing_amount_is_not_estimated(self):
        self.rows[2][6]=None
        bars=check(self.rows,self.daily)['bars']
        self.assertEqual(bars[1][-1],2)
        self.assertEqual(bars[-1],[900,1,241,None])

    def test_reclaim_requires_later_cross_and_full_amount(self):
        timing=runpy.run_path(str(Path(__file__).resolve().parents[1]/'scripts/audit_peer_minutes.py'))['timing']
        for bar in self.rows:
            bar[1:5]=[1000]*4
            bar[6]=1000
        self.rows[1][3]=995
        self.rows[4][3]=995
        self.rows[5][3]=998
        daily=(10,10,9.95,10,241,2410)
        normal=timing(self.rows,daily,1000,.001)
        self.assertEqual((normal['first'],normal['confirmed'],normal['after']),(571,573,575))
        self.assertIsNone(timing(self.rows,daily,1000,.002)['after'])
        self.rows[2][6]=None
        self.assertIsNone(timing(self.rows,daily,1000,.001)['confirmed'])

    def test_reject_invalid_sequence_and_volume(self):
        self.assertIn('error',check(self.rows[:-1],self.daily))
        self.assertIn('error',check(self.rows[:1]+self.rows[:-1],self.daily))
        self.rows[1][5]+=4
        self.assertEqual(check(self.rows,self.daily)['shareDelta'],4)
