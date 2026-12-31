"""Dated source records only. No ratios from yesterday's shares or earnings."""
import time
import math
from pathlib import Path
import threading
from datetime import datetime, timedelta, timezone
from concurrent.futures import ThreadPoolExecutor
from collect_closes import ROOT, save
from backfill_closes import read
import requests

local=threading.local()


def request(url,params):
    if not hasattr(local,'client'):
        local.client=requests.Session()
    r=local.client.get(url,params=params,timeout=12)
    r.raise_for_status()
    return r.json()


def east(report,condition,sort):
    rows=[]
    for page in range(1,101):
        obj=request('https://datacenter-web.eastmoney.com/api/data/v1/get',
                    dict(reportName=report,columns='ALL',pageSize=500,pageNumber=page,
                         sortColumns=sort,sortTypes=','.join(['1']*len(sort.split(','))),filter=condition))
        result=obj.get('result')
        if not result:
            if page==1 and obj.get('message')=='返回数据为空':
                return []
            raise ValueError(str(obj)[:120])
        rows.extend(result['data'])
        if page==result['pages']:
            if len(rows)!=result['count']:
                raise ValueError('Incomplete '+report)
            return rows
    raise ValueError('Too many pages')


def disclosures(day,previous):
    folder=ROOT/day
    if not (folder/'valuation.json').exists():
        rows=east('RPT_VALUEANALYSIS_DET',f"(TRADE_DATE='{day}')",'SECURITY_CODE')
        data={r['SECURITY_CODE']:r for r in rows if r['TRADE_DATE'][:10]==day}
        if len(data)<5000 or len(data)!=len(rows):
            raise ValueError('Incomplete valuation '+day)
        save(folder/'valuation.json',data)
    financial=east('RPT_LICO_FN_CPD',f"(NOTICE_DATE>'{previous}')(NOTICE_DATE<='{day}')",
                   'SECURITY_CODE,REPORTDATE')
    if any(not previous<r['NOTICE_DATE'][:10]<=day for r in financial):
        raise ValueError('Disclosure date mismatch')
    save(folder/'reports.json',financial)
    print(day,'financial',len(financial),flush=True)


def sync(index):
    base=ROOT/'base-industry.json'
    if not base.exists():
        rows=east('RPT_VALUEANALYSIS_DET',"(TRADE_DATE='2026-12-18')",'SECURITY_CODE')
        if len(rows)<5000 or any(r['TRADE_DATE'][:10]!='2026-12-18' for r in rows):
            raise ValueError('Missing base industries')
        save(base,{r['SECURITY_CODE']:r['BOARD_NAME'] for r in rows})
    previous='2026-12-18'
    missing=[]
    today=datetime.now(timezone(timedelta(hours=8))).date().isoformat()
    for ix in index:
        day=ix[0]
        folder=ROOT/day
        if day==today:
            closing_flows(day)
        elif not (folder/'stocks-east.json').exists() and not (folder/'flows.json').exists():
            missing.append(day)
        if day>=index[-2][0] or not (folder/'reports.json').exists() or not (folder/'valuation.json').exists():
            disclosures(day,previous)
        previous=day
    if missing:
        flows(missing)
        import subprocess
        subprocess.run(['node','scripts/cycle-flow-history.cjs',*missing],check=True)


def at_close(record,day):
    stamp=datetime.fromtimestamp(record['f124'],timezone(timedelta(hours=8)))
    return stamp.date().isoformat()==day and stamp.hour>=15


def report_sectors(day):
    reports=Path('data/reports')/day
    result={}
    for path in sorted(reports.glob('report-r*.json'),reverse=True):
        for r in read(path).get('sectors',[]):
            amount=r.get('mainNetInflow')
            if (r.get('boardType')!='industry' or r.get('capitalTradeDate')!=day
                    or r.get('capitalStale') is not False or r.get('capitalEstimated') is not False
                    or not str(r.get('capitalSource','')).startswith('东方财富')
                    or not isinstance(amount,(float,int)) or not math.isfinite(amount)
                    or not r.get('capitalObservedAt')):
                continue
            stamp=datetime.fromisoformat(r['capitalObservedAt'].replace('Z','+00:00')).timestamp()
            record=dict(f124=stamp,f14=r['name'],f62=amount,source=path.name)
            if at_close(record,day):
                result.setdefault(r['code'],record)
    return result


def same_day_turn(row,v):
    # Share counts (not lots); use only the security's own unadjusted session.
    shares=v.get('FREE_SHARES_A')
    volume=row[7]
    if (row[0]!=v['SECURITY_CODE'] or str(row[1])[:10]!=v['TRADE_DATE'][:10]
            or abs(v['CLOSE_PRICE']-row[5])>=.005 or not isinstance(shares,(float,int))
            or not (shares>0 and volume>0 and math.isfinite(shares) and math.isfinite(volume))
            or not isinstance(v.get('NOTLIMITED_MARKETCAP_A'),(int,float))
            or abs(v['NOTLIMITED_MARKETCAP_A']-shares*row[5])>1):
        return None
    return dict(volume=volume,freeSharesA=shares,turn=volume*100/shares)


def daily_factors(day,rows):
    folder=ROOT/day
    def optional(name):
        p=folder/(name+'.json')
        return read(p) if p.exists() else {}
    valuation=read(folder/'valuation.json')
    live=optional('stocks-east')
    sectors=optional('sectors-east')
    archive=ROOT.parent/('sector-close-'+day+'.json')
    if archive.exists():
        sectors={**read(archive)['data'],**sectors}
    boards={'BK'+str(v['ORIG_BOARD_CODE']).zfill(4) for v in valuation.values() if v.get('ORIG_BOARD_CODE')}
    if boards-sectors.keys():
        reports=optional('sectors-report') or report_sectors(day)
        if reports and not (folder/'sectors-report.json').exists():
            save(folder/'sectors-report.json',reports)
        sectors={**reports,**sectors}
    history=optional('flows')
    rounded=optional('rounded')
    result={}
    calculated={}
    for row in rows:
        code=row[0]
        v=valuation[code]
        if (v['TRADE_DATE'][:10]!=day or v['SECURITY_CODE']!=code or
                abs(v['CLOSE_PRICE']-row[5])>=.005):
            raise ValueError('Valuation mismatch '+day+' '+code)
        row[10:12]=[v['PE_TTM'],v['PB_MRQ']]
        row.append(v['NOTLIMITED_MARKETCAP_A'])
        industry=v['BOARD_NAME']
        info=dict(industry=industry,pe=v['PE_TTM'],pb=v['PB_MRQ'],circMv=row[-1])
        if row[9] is None or not math.isfinite(row[9]):
            evidence=same_day_turn(row,v)
            if evidence:
                calculated[code]=evidence
                row[9]=evidence['turn']
                info['turnSource']='同日成交股数 / 同日流通A股'
        if row[9] is not None and math.isfinite(row[9]):
            info['turn']=row[9]
        board='BK'+str(v.get('ORIG_BOARD_CODE') or '').zfill(4)
        sector=sectors.get(board)
        # Archived reports normalized level suffixes, but preserved the original ID.
        if (sector and sector.get('code',board)==board and at_close(sector,day) and isinstance(sector['f62'],(int,float))
                and (sector['f14']==industry or (sector.get('source') and industry and sector['f14']==industry.rstrip('ⅠⅡⅢⅣⅤ')))):
            info['sectorFlow']=sector['f62']
            info['sectorCode']=board
        if code in live:
            stock=live[code]
            if not at_close(stock,day) or stock['f12']!=code or abs(stock['f2']-row[5])>=.005:
                raise ValueError('Flow mismatch '+day+' '+code)
            if isinstance(stock['f62'],(int,float)):
                info.update(stockFlow=stock['f62'],flowSource='东方财富')
        else:
            h=history.get(('sh.' if code.startswith('6') else 'sz.')+code)
            if h and h['opendate']==day and abs(float(h['trade'])-row[5])<.005:
                info.update(stockFlow=float(h['r0_net']),flowSource='新浪大单')
            elif code in rounded:
                info.update(stockFlow=rounded[code],flowSource='大波浪（公开取整）')
        result[code]=info
    if calculated and optional('same-day-turn').get('rows')!=calculated:
        save(folder/'same-day-turn.json',dict(day=day,volumeSource='新浪日线 / 腾讯收盘分时核对',
              sharesSource='东方财富 RPT_VALUEANALYSIS_DET.FREE_SHARES_A',rows=calculated))
    return result


def closing_flows(day):
    folder=ROOT/day
    for key,markets in [('stocks','m:0+t:6,m:0+t:80,m:1+t:2,m:1+t:23,m:0+t:81+s:2048'),
                        ('sectors','m:90+t:2')]:
        path=folder/(key+'-east.json')
        if path.exists():
            continue
        result={}
        for page in range(1,101):
            params=dict(pn=page,pz=100,fs=markets,fltt=2,fields='f2,f8,f12,f13,f14,f62,f100,f124,f184',fid='f12')
            data=request('https://push2.eastmoney.com/webguest/api/qt/clist/get',params)['data']
            for r in data['diff'].values():
                stamp=datetime.fromtimestamp(r['f124'],timezone(timedelta(hours=8)))
                if stamp.date().isoformat()==day and stamp.hour>=15:
                    result[r['f12']]=r
            if page*100>=data['total']:
                break
        print(day,key,len(result),flush=True)
        if len(result)<(5000 if key=='stocks' else 100):
            raise ValueError('Closing flow coverage insufficient '+day)
        save(path,result)


def sina(job):
    code,days=job
    stock=code[2:3]=='.'
    method='ssl_qsfx_zjlrqs' if stock else 'ssl_bkzj_zjlrqs'
    params=dict(page=1,num=20,sort='opendate',asc=0)
    params['daima' if stock else 'bankuai']=code.replace('.','')
    try:
        rows=request('https://money.finance.sina.com.cn/quotes_service/api/json_v2.php/MoneyFlow.'+method,params)
        time.sleep(.1)
        return code,{r['opendate']:r for r in rows if r['opendate'] in days and r.get('r0_net') not in ('',None)}
    except requests.HTTPError as exc:
        if exc.response.status_code in (403,429):
            raise
    except (requests.RequestException,ValueError,KeyError,TypeError):
        pass
    return code,{}


def flows(days):
    catalog=read(ROOT.parent/'multiyear'/'sina-industries'/'names.json')
    jobs={}
    data={}
    for day in days:
        folder=ROOT/day
        listing=read(folder/'universe.json') if (folder/'universe.json').exists() else read(folder/'snapshot.json')['listing']
        data[day]=read(folder/'flows.json') if (folder/'flows.json').exists() else {}
        for code in [*catalog,*[c for c,v in listing.items() if v[0]=='1' and not c.startswith('sz.399')]]:
            if code not in data[day]:
                jobs.setdefault(code,set()).add(day)
    with ThreadPoolExecutor(4) as pool:
        for i,(code,rows) in enumerate(pool.map(sina,jobs.items()),1):
            for day,row in rows.items():
                data[day][code]=row
            if i%250==0 or i==len(jobs):
                for day,items in data.items():
                    save(ROOT/day/'flows.json',items)
                print(i,len(jobs),[len(items) for items in data.values()],flush=True)


if __name__=='__main__':
    import sys
    flows(sys.argv[1:])
