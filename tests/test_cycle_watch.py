import unittest
from datetime import datetime
from scripts.audit_watch import CHINA, evidence


class WatchEvidence(unittest.TestCase):
    def test_after_review_only_with_incremental_volume(self):
        row = dict(tradeDate='2026-12-25',price=10,upperLimit=11,lowerLimit=9)
        stamp = '2026-12-25T02:42:54.531Z'
        now = datetime(2026,12,25,10,48,tzinfo=CHINA)
        ticks = ['1042 9.7 20','1043 9.8 20','1044 10 21','1045 10 22','1046 10 23','1047 9.98 24']
        self.assertEqual(evidence(row,stamp,ticks,now),'not_observed')
        ticks[-1] = '1047 9.97 24'
        self.assertEqual(evidence(row,stamp,ticks,now),'price_through')
        self.assertEqual(evidence(row,stamp,ticks[1:],now),'missing_ticks')
        self.assertEqual(evidence(row,stamp,ticks,now.replace(minute=47)),'pending')
        self.assertEqual(evidence(row,stamp,ticks+ticks[-1:],now),'invalid_ticks')
        self.assertEqual(evidence(dict(row,price=11),stamp,ticks,now),'sealed_at_review')
        self.assertEqual(evidence(row,'2026-12-25T03:28:00Z',ticks,now),'session_boundary')
