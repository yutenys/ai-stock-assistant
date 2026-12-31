import sys
import unittest
from unittest.mock import patch
from tempfile import TemporaryDirectory
from pathlib import Path
sys.path.insert(0,'scripts')
from cycle_overlay import session
from cycle_factors import daily_factors, same_day_turn, save


class CloseValidation(unittest.TestCase):
    def test_archive_accepts_normalized_name_only_with_original_board_id(self):
        day='2026-12-24'
        with TemporaryDirectory() as tmp, patch('cycle_factors.ROOT',Path(tmp)):
            folder=Path(tmp)/day
            v=dict(TRADE_DATE=day,SECURITY_CODE='600000',CLOSE_PRICE=10,BOARD_NAME='银行Ⅱ',
                   ORIG_BOARD_CODE='475',PE_TTM=4,PB_MRQ=1,NOTLIMITED_MARKETCAP_A=100)
            save(folder/'valuation.json',{'600000':v})
            r=dict(f124=1798097643,f14='银行',f62=20,source='report-r001.json')
            for board,expected in [('BK1283',None),('BK0475',20)]:
                save(folder/'sectors-report.json',{board:r})
                row=['600000',day,10,10,10,10,9,1,10,1,30,2,False]
                result=daily_factors(day,[row])['600000']
                self.assertEqual(result.get('sectorFlow'),expected)

    def test_turn_requires_matching_session_and_actual_float(self):
        row=['300750','2026-12-21',0,0,0,10,0,200]
        v=dict(SECURITY_CODE='300750',TRADE_DATE='2026-12-21',CLOSE_PRICE=10,
               FREE_SHARES_A=10000,NOTLIMITED_MARKETCAP_A=100000)
        self.assertEqual(same_day_turn(row,v)['turn'],2)
        for key,bad in [('SECURITY_CODE','300749'),('TRADE_DATE','2026-12-22'),
                        ('FREE_SHARES_A',None),('FREE_SHARES_A',100),('CLOSE_PRICE',11)]:
            self.assertIsNone(same_day_turn(row,{**v,key:bad}))

    def test_no_inferred_valuation_or_cross_date_flow(self):
        day='2026-12-24'
        code='600000'
        with TemporaryDirectory() as tmp, patch('cycle_factors.ROOT',Path(tmp)), patch('cycle_factors.report_sectors',return_value={}):
            folder=Path(tmp)/day
            v=dict(TRADE_DATE=day,SECURITY_CODE=code,CLOSE_PRICE=10,BOARD_NAME='银行',
                   PE_TTM=None,PB_MRQ=1,NOTLIMITED_MARKETCAP_A=100)
            save(folder/'valuation.json',{code:v})
            save(folder/'flows.json',{'sh.'+code:dict(opendate='2026-12-23',trade='10',r0_net='900')})
            row=[code,day,10,10,10,10,9,1,10,None,30,2,False]
            info=daily_factors(day,[row])[code]
            self.assertIsNone(row[9])
            self.assertIsNone(row[10])
            self.assertNotIn('stockFlow',info)
            self.assertEqual(info['industry'],'银行')
            row[5]=9.99
            with self.assertRaisesRegex(ValueError,'Valuation mismatch'):
                daily_factors(day,[row])

    def test_active_only_and_bad_bars(self):
        day='2026-12-24'
        listing={f'sh.{i}':['1','股票'] for i in range(600000,605000)}
        bar=[day,10,11,9,10,10,1000,10000]
        bars=dict.fromkeys(listing,bar)
        listing.update({'sz.399001':['1','指数'],'sz.000002':['0','停牌'],'bj.920001':['1','北交所']})
        self.assertEqual(len(list(session(day,listing,bars))),5000)
        for bad in [['2026-12-23',*bar[1:]],[day,10,9,8,10,10,1000,10000],bar[:-1]+[0]]:
            bars['sh.600000']=bad
            with self.assertRaises(ValueError):
                list(session(day,listing,bars))
        del bars['sh.600000']
        with self.assertRaisesRegex(ValueError,'missing 1'):
            list(session(day,listing,bars))
