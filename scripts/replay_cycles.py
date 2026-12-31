"""Run from project root; independent portfolios, no promotion to production."""
import json
import sys
from pathlib import Path

import numpy as np
import pandas as pd

from cycle_account import Account
from auction_evidence import AuctionEvidence, setup_groups

ROOT = Path('cache/multiyear')
sys.path.insert(0, 'cache/research-python')
import duckdb as db

VARIANTS = ('price', 'quality', 'flow', 'defensive')
SHORT = ('first', 'expansion', 'panic', 'washout', 'liquid', 'bid', 'flush', 'quiet')
TARGETS = {'take15': .015, 'take30': .03, 'broad15': .015, 'broad30': .03}
BIDS = {'bid': .99, 'flush': .98, 'quiet': .98, **dict.fromkeys(TARGETS, .99)}
HORIZONS = (1, 20, 60)
RESEARCH = {
    1: ('take15', 'discount', 'reset', 'absorb', 'drain', 'relative', 'capitulate', 'support', 'retest',
        'take10', 'recovery', 'shallow'),
    20: ('defensive', 'growth', 'participation', 'aligned', 'rotation', 'ladder', 'spread'),
    60: ('pullback', 'growth', 'participation', 'aligned', 'rotation', 'ladder', 'spread')
}
TARGETS.update(dict.fromkeys(RESEARCH[1][1:], .015))
BIDS.update(dict.fromkeys(RESEARCH[1][1:], .99))
BIDS['discount'] = .98
BIDS['support'] = .98
TARGETS['retest'] = .025
TARGETS['take10'] = .01
BIDS['shallow'] = .995
DAY_BIDS = {'resting': .96, 'flex': .96, 'liquidDip': .95, 'leaderDip': .94, 'fundedDip': .95}
ADAPTIVE = ('adaptive', 'flex', 'liquidDip', 'leaderDip', 'fundedDip')
RESEARCH[1] += ('adaptive', *DAY_BIDS)
for horizon in (20, 60):
    RESEARCH[horizon] += ('durable', 'breadth', 'steady')
BIDS.update(DAY_BIDS)
BIDS['adaptive'] = .99
TARGETS.update(dict.fromkeys(('resting', *ADAPTIVE), .01))
PROTECT = ('protect', 'second', 'local', 'activeBid', 'reserve')
RESEARCH[1] += PROTECT
BIDS.update(dict.fromkeys(PROTECT, .99))
TARGETS.update(dict.fromkeys(PROTECT, .01))
FIXED_CONTROLS = ('secondFixed','localFixed')
RESEARCH[1] += FIXED_CONTROLS
BIDS.update(dict.fromkeys(FIXED_CONTROLS, .99))
TARGETS.update(dict.fromkeys(FIXED_CONTROLS, .01))
SESSION_RULES = ('gapRepair', 'sellPressure', 'turnShock', 'panicGap', 'panicTurn', 'cashReversal',
                 'strictLearn', 'mixLearn', 'returnLearn', 'resilient', 'diffusion', 'nearPeak',
                 'costTest', 'recoverLow', 'smoothDip', 'capShock', 'reclaim', 'panicGuard',
                 'ridge', 'ridgeTail', 'ridgeMix', 'guardSize', 'guardIndustry',
                 'guardBeta', 'guardTail', 'guardAfter', 'guardRepair', 'guardQuiet', 'guardTurn',
                 'reversalConfirm', 'reversalSector', 'supportReclaim', 'quietLeader',
                 'reversalRank', 'quietRank',
                 'guardDay', 'guardDeep')
VOL_BIDS = ('quietVol', 'quietVolLock', 'quietVolRun', 'panicVol', 'panicVolLock')
SESSION_RULES += (*VOL_BIDS, 'quietOpenLock', 'quietOpenRun', 'quietDay', 'quietDayLock')
PROTECT += ('quietOpenLock', 'quietDayLock', 'quietVolLock', 'panicVolLock')
ADAPTIVE += ('quietOpenRun', 'quietVolRun')
REST_FILTERS = ('panicOnly','repairOnly','peerRepair','steadyRepair','cashRepair',
                'lowDown','noSpike','flowPair','qualityRest')
SESSION_RULES += ('dipBalance','dipFlow')
DIP_PATHS = ('dipControl', 'dipBreadth', 'dipDefensive', 'dipRotation', 'dipShock')
SESSION_RULES += tuple(name + suffix for name in DIP_PATHS for suffix in ('','Lock','Wide')
                       if name + suffix != 'dipControl')
FLOW_REST = ('dipStage','dipStageWide','dipStagePair','dipStagePairWide')
SESSION_RULES += FLOW_REST
PAIR_PATHS = ('pairQuiet','pairAbsorb','pairCalm','pairSupport')
PAIR_ORDERS = tuple(name + suffix for name in PAIR_PATHS for suffix in ('','High'))
SESSION_RULES += (*PAIR_ORDERS, 'dipHigh', 'stagePairHigh')
EXIT_RULES = tuple(path + mode for path in ('dip','stage','quiet','absorb')
                   for mode in ('Extend','Reduce','Both','Tier','Trail'))
SESSION_RULES += EXIT_RULES
PROTECT += tuple(name + 'Lock' for name in DIP_PATHS)
HYBRIDS = tuple(name + suffix for name in REST_FILTERS for suffix in ('','Lock','Run'))
SESSION_RULES += HYBRIDS
PROTECT += tuple(name for name in HYBRIDS if name.endswith('Lock'))
ADAPTIVE += tuple(name for name in HYBRIDS if name.endswith('Run'))
RESEARCH[1] += SESSION_RULES
BIDS.update(dict.fromkeys(SESSION_RULES, .99))
TARGETS.update(dict.fromkeys(SESSION_RULES, .01))
TARGETS.update({name+'Wide': .015 for name in DIP_PATHS})
TARGETS.update({name: .015 for name in FLOW_REST if name.endswith('Wide')})
DAY_BIDS.update(dict.fromkeys(FLOW_REST, .99))
TARGETS.update({name: .02 if name.endswith('High') else .015
                for name in (*PAIR_ORDERS,'dipHigh','stagePairHigh')})
DAY_BIDS.update(dict.fromkeys((*PAIR_ORDERS,'stagePairHigh'), .99))
TARGETS.update(dict.fromkeys(EXIT_RULES, .015))
DAY_BIDS.update({name:.99 for name in EXIT_RULES if not name.startswith('dip')})
DAY_BIDS.update(guardDay=.99, guardDeep=.96)
DAY_BIDS.update(dict.fromkeys(HYBRIDS, .99))
DAY_BIDS.update(dict.fromkeys((*VOL_BIDS, 'quietDay', 'quietDayLock'), .99))
BIDS.update(DAY_BIDS)
SIZED_RULES = ('light16','marketBrake','trendBrake','dualBrake','trendLight','supportLight','supportBrake')
PULLBACK_RULES = ('coolBreadth','coolSupport','coolSteady','coolLeader')
VOLUME_RULES = ('coolSequence','coolPause','coolRank')
for horizon in (20, 60):
    RESEARCH[horizon] += (*SIZED_RULES, *VOLUME_RULES, *PULLBACK_RULES, 'release', 'cashYield', 'marginTrend', 'quietTrend',
                          'highBase', 'highQuality', 'relativeTrend', 'smooth', 'costSupport',
                          'smoothCash', 'defensivePath', 'residual', 'peerLead', 'residualCash', 'cashDrift',
                          'peerLadder', 'driftLadder', 'peakPeer', 'peakCash', 'peakStable',
                          'continuousPeer', 'continuousCash', 'continuousPeak',
                          'balancedPeer','calmPeer','fundedPeer',
                          'peerLight','peerRisk','peerCooling','peerStableRank','coolingCash','coolingFlow')


def exit_plan(name, profit, move, location, volume, flow):
    if not np.isfinite([profit,move,location,volume,flow]).all() or volume <= 0 or flow == 0:
        return .015, 'missing'
    if name.endswith(('Tier','Trail')):
        # Prior flow is a vote, not a veto. Never raise a target on a losing close.
        score = int(move > 0) + int(location >= .6) + int(1 <= volume <= 4) + int(flow > 0)
        if profit > 0 and score >= 3:
            return min(.045, max(.02, profit + .005)), 'strength'
        if name.endswith('Tier') and score <= 1 and profit < .015:
            return .01, 'pressure'
        return .015, 'base'
    if name.endswith(('Extend','Both')) and profit > 0 and move > 0 and location >= .7 and 1 <= volume <= 4 and flow > 0:
        return min(.05, max(.02, profit + .005)), 'strength'
    if name.endswith(('Reduce','Both')) and move < 0 and location <= .35 and volume >= 1 and flow < 0:
        return .008, 'pressure'
    return .015, 'base'


def market_stress(index):
    sigma = index.pct_change(fill_method=None).rolling(20).std()
    threshold = sigma.shift().rolling(120).quantile(.8)
    return (sigma > threshold) | threshold.isna() | sigma.isna()


def risk_weight(sigma):
    # At most 0.5% of portfolio value in daily volatility per new position.
    return min(.2, round(.005 / sigma, 14)) if np.isfinite(sigma) and sigma > 0 else 0


def prior_tails(change):
    # Exclude the signal-day shock. Missing or flat windows give no confirmation.
    energy = change.pow(2).rolling(20).sum()
    losses = change.clip(upper=0).pow(2).rolling(20).sum()
    downside = losses / energy.replace(0, np.nan)
    return downside.shift().values, change.rolling(20).max().shift().values


def volatility_bid(sigma):
    return 1 - min(.04, max(.01, .75 * sigma))


def peer_mean(group, values, minimum=15):
    # Group zero means unknown. Exclude the candidate from its own benchmark.
    valid = (group > 0) & np.isfinite(values)
    result = np.full(len(group), np.nan)
    ids = group[valid]
    n = np.bincount(ids)[ids] - 1
    total = np.bincount(ids, weights=values[valid])[ids] - values[valid]
    result[valid] = total / np.where(n >= minimum, n, np.nan)
    return result


def market_adjusted(returns):
    market = returns.median(axis=1)
    expected = returns.rolling(60).mean()
    avg = market.rolling(60).mean()
    covariance = returns.mul(market, axis=0).rolling(60).mean() - expected.mul(avg, axis=0)
    beta = covariance.div(market.rolling(60).var(ddof=0).replace(0,np.nan), axis=0).shift()
    residual = returns - beta.mul(market, axis=0)
    return residual.values, residual.rolling(40).sum().shift(5).values


def path_factors(price, turnover):
    # Prior turnover-weighted closes approximate cost, not observed holder positions.
    weight = pd.DataFrame(turnover).where(turnover >= 0)
    cost = (price * weight).rolling(20).sum() / weight.rolling(20).sum().replace(0, np.nan)
    changes = price.pct_change(fill_method=None)
    # Exclude the latest five sessions from trend formation.
    persistence = np.sign(changes).rolling(60).mean().shift(5)
    trend = price.pct_change(60, fill_method=None).shift(5)
    return (price / cost.shift() - 1).values, persistence.values, trend.values


def session_factors(op, close, adj, turnover):
    prior = pd.DataFrame(close * adj).shift().values
    typical = pd.DataFrame(turnover).shift().rolling(20).median().values
    return op * adj / prior - 1, close / op - 1, turnover / np.where(typical > 0, typical, np.nan)


def financial_momentum(fin):
    # Compare the same fiscal quarter; never use a later restatement.
    out = fin.copy().reset_index(drop=True)
    out['quarter'] = out.stat_date.dt.to_period('Q').astype('int64')
    prior = out[['stock_code','quarter','pub_date','gross_margin','yoy_pni']].copy()
    prior['quarter'] += 4
    prior = prior.drop_duplicates(['stock_code','quarter'], keep='first')
    joined = out.merge(prior, on=['stock_code','quarter'], how='left', suffixes=('', '_old'),
                       sort=False, validate='many_to_one')
    visible = joined.pub_date_old < joined.pub_date
    out['margin_delta'] = (joined.gross_margin - joined.gross_margin_old).where(visible)
    out['acceleration'] = (joined.yoy_pni - joined.yoy_pni_old).where(visible)
    return out


def flow_matrices(year, dates, codes):
    files = [str(ROOT/f'aligned-{y}.parquet') for y in (year-1,year) if y >= 2015]
    table = db.read_parquet(files).filter(f"day >= '{dates[0].date()}'").df()
    rows = dates.get_indexer(pd.to_datetime(table.day))
    cols = codes.get_indexer(table.stock_code)
    assert min(rows) >= 0 and min(cols) >= 0
    stock = np.full((len(dates),len(codes)),np.nan,dtype='float32')
    sector = np.full_like(stock,np.nan)
    stock[rows,cols] = table.stock_net
    sector[rows,cols] = table.sector_net
    industry = np.zeros(stock.shape,dtype='int16')
    industry[rows,cols] = pd.factorize(table.inferred)[0] + 1
    return stock, sector, industry


def research_windows(day, segment, trailing_start):
    windows = ['all', segment, 'stress', segment+'stress']
    if day > trailing_start:
        windows += ['trailing','trailingstress']
    return windows


def choose(stats, h, pool):
    # Frozen before inspecting either recent window. Do not reward tiny samples.
    def merit(name):
        trials = [stats[f'{window}-{h}-{name}'] for window in ('trainstress','validationstress')]
        if any(s['entries'] < threshold or s['overdue'] for s,threshold in zip(trials,(40,12))):
            return -np.inf
        if h == 1 and min(s['winPct'] for s in trials) < 70:
            return -np.inf
        return min(s['netPct'] + s['drawdownPct'] for s in trials)
    eligible = [name for name in pool if np.isfinite(merit(name))]
    return max(eligible,key=merit) if eligible else None


def failures(stats, h, variant):
    failed = []
    for window in ('all','stress','test','teststress','trailing','trailingstress'):
        row = stats[f'{window}-{h}-{variant}']
        if row['netPct'] < 50:
            failed.append(window+':net')
        if h == 1 and row['timelyWins'] * 10 < 7 * row['entries']:
            failed.append(window+':wins')
        if row['overdue'] or row['entries'] < 12:
            failed.append(window+':sample')
    return failed


def comparison(report):
    for strategy,failed in report['failedChecks'].items():
        horizon, name = strategy.split('-')
        for window in ('train','trainstress','validation','validationstress','all','stress',
                       'test','teststress','trailing','trailingstress'):
            row = report['stats'][f'{window}-{strategy}']
            yield dict(horizon=int(horizon), rule=name, window=window,
                       selected=report['selected'][int(horizon)] == name,
                       entries=row['entries'], entryDays=row['entryDays'],
                       closed=row['closed'], timelyWins=row['timelyWins'],
                       winPct=row['winPct'], netPct=row['netPct'], drawdownPct=row['drawdownPct'],
                       aboveBid=row['skipped'].get('above_bid',0),
                       failedChecks=';'.join(failed))


def events(table, field, dates, codes, lag):
    # Row zero is unknown. On weekends keep the last visible announcement.
    i = dates.searchsorted(pd.to_datetime(table[field]), side='right' if lag else 'left')
    j = codes.get_indexer(table.stock_code)
    ok = (i < len(dates)) & (j >= 0)
    out = np.zeros((len(dates), len(codes)), dtype='int32')
    np.maximum.at(out, (i[ok], j[ok]), np.flatnonzero(ok) + 1)
    return np.maximum.accumulate(out, axis=0)


def field(table, name, idx):
    return np.r_[np.float32(np.nan), table[name].to_numpy('float32')][idx]


def candidates(scores, mask):
    ids = np.flatnonzero(mask & np.isfinite(scores))
    return ids[np.argsort(-scores[ids], kind='stable')[:4]]


def historical_flow(calendar):
    path = ROOT/'confirmed-flow.csv'
    if not path.exists():
        return {}
    df = pd.read_csv(path, dtype={'code': str}, parse_dates=['day'])
    sectors = df[df.source == 'sector']
    breadth = sectors.net.gt(0).groupby(sectors.day).agg(['size','mean'])
    stocks = df[(df.source == 'stock') & (df.net > 0)].groupby('day').code.agg(set)
    # One full session lag. Never infer membership from today's sector map.
    return {calendar[i+1]: (row['mean'], stocks.get(day, set()))
            for i, day in enumerate(calendar[:-1]) if day in breadth.index
            for row in [breadth.loc[day]] if row['size'] >= 400}


def run(study=None, extension=None):
    plans = []
    output = ROOT if study is None else study.output
    db.sql("set threads=3" if study is None else "set threads=1")
    db.sql("set memory_limit='1100MB'")
    db.sql(f"set temp_directory='{output}/tmp'")
    for name in ('daily', 'valuation', 'fundamentals', 'adj_factor', 'index_daily'):
        db.sql(f"create view {name} as from '{ROOT}/{name}.parquet'")
    if extension is not None:
        extension.attach(db)
    db.sql(f"""copy (select distinct stock_code from daily where date >= '2015-01-01'
           and volume > 0 order by stock_code) to '{output}/universe.txt' (header false)""")
    ix = db.sql("select date, close from index_daily where index_code='000001' order by date").df()
    ix = ix.set_index(pd.to_datetime(ix.date)).close
    trailing_start = ix.index[-1] - pd.DateOffset(years=2)
    with_sina = study is not None or '--sina' in sys.argv
    if with_sina:
        from prepare_cycle_flows import inventory
        if json.loads((ROOT/'flow-inventory.json').read_text()) != inventory():
            raise RuntimeError('Input snapshot changed; rerun prepare_cycle_flows.py')
        width = pd.read_csv(ROOT/'sector-breadth.csv',index_col=0,parse_dates=True).breadth.reindex(ix.index).shift()
        low_width = width.shift().rolling(120,min_periods=110).quantile(.2)
    observed = historical_flow(ix.index)
    min_observed = min(observed, default=None)
    margin = pd.read_csv(ROOT / 'margin.csv', parse_dates=['day']).pivot(index='day', columns='market', values='net')
    flow = margin.sum(axis=1, min_count=2).reindex(ix.index).shift().rolling(5).sum()
    risk = ix > ix.rolling(60).mean()
    stressed = market_stress(ix)
    fin = db.sql("""select stock_code,pub_date,stat_date,roe,yoy_pni,eps_ttm,ocf_ps,gross_margin from fundamentals
        where pub_date >= stat_date order by pub_date,stat_date""").df()
    fin['stat_date'] = pd.to_datetime(fin.stat_date)
    fin = fin[fin.stat_date.eq(fin.groupby('stock_code').stat_date.cummax())].reset_index(drop=True)
    fin = financial_momentum(fin)
    factors = db.sql("from adj_factor order by ex_date").df()
    lhb = db.sql(f"""select 代码 stock_code, 上榜日 dt, min(龙虎榜净买额) net
        from '{ROOT}/lhb-*-detail.parquet' group by 1,2 order by dt""").df()
    if extension is not None:
        lhb = pd.concat([lhb,extension.leaders],ignore_index=True).sort_values('dt').reset_index(drop=True)
    accounts = {}
    auction = AuctionEvidence()
    coverage = {}
    np.seterr(invalid='ignore', divide='ignore')
    for year in range(2015, ix.index[-1].year+1):
        dates = ix.index[ix.index.year <= year]
        dates = dates[dates.searchsorted(f'{year}-01-01') - 160:]
        volume_field = 'd.volume,' if getattr(study,'use_volume',False) else ''
        frame = db.sql(f"""select d.stock_code,d.date,d.open,d.close,d.high,d.low,d.amount,{volume_field}
            v.is_st::float st,v.pe_ttm,v.pb_mrq,v.turn,v.circ_mv from daily d left join valuation v using(stock_code,date)
            where d.date between '{dates[0].date()}' and '{dates[-1].date()}'
            and d.volume>0 and d.open>0 and d.close>0""").df()
        codes = pd.Index(sorted(frame.stock_code.unique()))
        rows = dates.get_indexer(pd.to_datetime(frame.date))
        cols = codes.get_indexer(frame.stock_code)
        assert min(rows) >= 0 and not frame.duplicated(['stock_code','date']).any()

        def matrix(key):
            out = np.full((len(dates),len(codes)), np.nan, dtype='float32')
            out[rows,cols] = frame[key]
            return out

        op, close, amt, st, pe, pb = map(matrix, ('open','close','amount','st','pe_ttm','pb_mrq'))
        high = matrix('high')
        low = matrix('low')
        turnover = matrix('turn')
        cap = matrix('circ_mv')
        if volume_field:
            shares = matrix('volume')
            vwap = amt/shares
            vwap[(vwap<low-.02)|(vwap>high+.02)] = np.nan
            share_ratio = shares/pd.DataFrame(shares).rolling(20).median().shift().values
        del frame
        if with_sina:
            if extension is not None and year>=extension.first_year:
                stock_net, sector_net, industry = extension.groups(year,dates,codes)
            else:
                stock_net, sector_net, industry = flow_matrices(year,dates,codes)
            stage = pd.DataFrame(stock_net).rolling(3).sum().values
        adj = field(factors, 'back_factor', events(factors, 'ex_date', dates, codes, False))
        adj = np.where(np.isnan(adj), 1, adj)
        if with_sina:
            gap, intraday, relturn = session_factors(op,close,adj,turnover)
            recent_turn = pd.DataFrame(relturn).rolling(5).mean().values
        price = pd.DataFrame(close * adj)
        if with_sina:
            peak = price.values / price.rolling(120).max().shift().values
            distance, persistence, trend = path_factors(price,turnover)
        prev = price.ffill().shift().values
        ma = price.rolling(60).mean().values
        liquid = pd.DataFrame(amt).rolling(20).median().values
        mom = price.pct_change(60, fill_method=None).values
        fast = price.pct_change(3, fill_method=None).values
        month = price.pct_change(20, fill_method=None).values
        change = price.pct_change(fill_method=None)
        vol = change.rolling(20).std().values
        surge = change.gt(.095).rolling(10).sum().shift().values
        strength = change.values
        if with_sina:
            residual, drift = market_adjusted(change)
            downside, max_gain = prior_tails(change)
        advance = np.sum(strength > 0, axis=1) / np.maximum(1,np.isfinite(strength).sum(axis=1))
        ratio = amt / liquid
        f = events(fin, 'pub_date', dates, codes, True)
        age = dates.values.astype('datetime64[D]').astype(int)[:,None] - np.r_[
            -99999, pd.to_datetime(fin.pub_date).values.astype('datetime64[D]').astype(int)][f]
        roe, growth, eps = (field(fin, k, f) for k in ('roe','yoy_pni','eps_ttm'))
        if with_sina:
            cash, delta, accel = (field(fin, k, f) for k in ('ocf_ps','margin_delta','acceleration'))
        early = (dates < '2021-05-17')[:,None]
        multiple = np.where(early, close / eps, pe)
        quality = ((age <= 180) & (roe > .015) & (growth > 0) & (multiple > 0)
                   & (multiple < 60) & (early | ((pb > 0) & (pb < 8))))
        event = events(lhb, 'dt', dates, codes, True)
        event_age = dates.values.astype('datetime64[D]').astype(int)[:,None] - np.r_[
            -99999,pd.to_datetime(lhb.dt).values.astype('datetime64[D]').astype(int)][event]
        outflow = (event_age <= 5) & (field(lhb, 'net', event) < 0)
        base = ((st == 0) & (liquid >= 1e8) & (close >= 3) & (price.values > ma)
                & (mom > 0) & (mom < .6) & (vol > 0) & (vol < .06))
        coverage[year] = dict(codes=int(np.isfinite(close[160:]).any(axis=0).sum()),
                              rows=int(np.isfinite(close[160:]).sum()), days=len(dates)-160,
                              reports=int(((age[160:] <= 180) & np.isfinite(close[160:])).sum()),
                              pe=int(np.isfinite(multiple[160:]).sum()),
                              flow=int(flow.loc[dates[160:]].count()), negativeEvents=int(outflow[160:].sum()),
                              index=round(100*(ix[dates[-1]]/ix[dates[159]]-1),2))
        print(year, coverage[year], flush=True)
        segment = 'train' if year <= 2022 else 'validation' if year <= 2024 else 'test'
        main_board = codes.str.startswith(('00', '60'))
        for i in range(160, len(dates)):
            day = dates[i]
            day_str = str(day.date())
            breadth = np.sum(price.values[i] > ma[i]) / max(1,np.isfinite(ma[i]).sum())
            funding = (flow[day] > 0) & ~outflow[i]
            q = base[i] & quality[i]
            masks = (base[i], q, q & funding, q & funding & risk[day] & (breadth > .5) & (vol[i] < .03))
            bars = {}
            def add_bars(symbols):
                for c in symbols:
                    if c in bars or c not in codes:
                        continue
                    j = codes.get_loc(c)
                    if np.isfinite(op[i,j]):
                        bars[c] = tuple(float(x[i,j]) for x in (op,close,adj,prev,st,high,low))

            if with_sina:
                # i-1 is always the immediately preceding exchange session.
                buying = stock_net[i-1] > 0
                leading = sector_net[i-1] > 0
                sustained = stage[i-1] > 0
                balanced = downside[i] < .4
                calm = max_gain[i] < .07
                paired_flow = buying & leading
                healthy = (width[day] >= .4) & risk[day]
                cohort = industry[i-1]
                peer_return = peer_mean(cohort,month[i])
                up = np.where(np.isfinite(strength[i]), strength[i] > 0, np.nan)
                sector_up = peer_mean(cohort,up)
                size = np.zeros(len(codes),dtype=int)
                known = cap[i-1] > 0
                if known.sum() >= .8 * np.isfinite(up).sum() and known.any():
                    breaks = np.quantile(cap[i-1,known],[.2,.4,.6,.8])
                    size[known] = 1 + np.searchsorted(breaks,cap[i-1,known])
                size_up = peer_mean(size,up)
            for h, score in ((1, -fast[i]/vol[i]), (20, mom[i]/vol[i]), (60, -vol[i])):
                rules = [(name, mask, score) for name, mask in zip(VARIANTS, masks)]
                if h == 1:
                    r = strength[i]
                    active = base[i] & ~outflow[i] & (ratio[i] >= 1.5) & (ratio[i] <= 4)
                    rising = advance[i]
                    oversold = ((st[i] == 0) & quality[i] & ~outflow[i]
                              & (liquid[i] >= 1e8) & (close[i] >= 3) & (r < -.04)
                              & (vol[i] > 0) & (vol[i] < .06) & np.isfinite(ma[i]))
                    stress = oversold & (rising < .15)
                    orderly = oversold & (ratio[i] < 1.5) & (mom[i] > -.2)
                    for name in ('take15', 'take30', 'broad15', 'broad30'):
                        threshold = .25 if name.startswith('broad') else .15
                        rules.append((name, orderly & (rising < threshold), liquid[i]))
                    if with_sina:
                        supported = q & leading & buying & ~outflow[i] & (ratio[i] < 1.5)
                        dip = (q & ~outflow[i] & (r < 0) & (ratio[i] < 1.5) &
                               (fast[i] < 0) & (liquid[i] >= 3e8) & (vol[i] < .04))
                        panic = orderly & (rising < .15)
                        tradeable = ((st[i] == 0) & quality[i] & ~outflow[i] & (liquid[i] >= 2e8)
                                     & (close[i] >= 3) & (mom[i] > -.2) & (vol[i] > 0) & (vol[i] < .05))
                        repaired = tradeable & (gap[i] < -.02) & (intraday[i] > .01) & (relturn[i] < 2)
                        pressure = tradeable & (intraday[i] < -.03) & (relturn[i] < 1)
                        shock = tradeable & (r < -.03) & (relturn[i] > 1.5) & (relturn[i] < 4)
                        session_score = (intraday[i] - gap[i]) / vol[i]
                        median = np.nanmedian(r)
                        excess = (r - median) / vol[i]
                        forced = (tradeable & (rising < .25) & (median < -.015) &
                                  (relturn[i] < 1.5) & (r < -.02))
                        resilient = forced & (excess > -.5) & (mom[i] > 0)
                        near_peak = (tradeable & (peak[i] >= .9) & (peak[i] < 1) &
                                     (relturn[i] < 1) & (r < -.02) & (mom[i] > 0))
                        learnable = tradeable & np.isfinite(gap[i]) & np.isfinite(relturn[i]) & (r < 0)
                        groups = setup_groups(rising, gap[i], intraday[i], relturn[i],
                                              mom[i], vol[i], liquid[i])
                        location = (close[i]-low[i]) / (high[i]-low[i])
                        features = np.column_stack((
                            np.ones_like(r), gap[i]/.02, intraday[i]/.03, location, relturn[i]-1,
                            mom[i]/.2, vol[i]/.03, np.log(liquid[i]/2e8), distance[i]/.05,
                            persistence[i]/.2, np.full_like(r,rising), np.full_like(r,median/.02),
                            np.full_like(r,rising < .15), r*(rising-.5)/.02,
                            (relturn[i]-1)*intraday[i]/.03, fast[i]/.05,
                        ))
                        features[~np.isfinite(features)] = np.nan
                        np.clip(features,-3,3,out=features)
                        if study is None and year <= 2022:
                            for _, trial, _ in auction.pending:
                                add_bars(trial.orders)
                                add_bars(trial.book)
                            auction.settle(day_str, bars)
                            auction.submit(day_str, codes, groups, learnable, features)
                        win_score, net_score = auction.predict(features)
                        ranked = learnable & (win_score >= .7) & (net_score > 0)
                        supported_group, odds, edge = auction.score(groups)
                        learned = learnable & supported_group
                        rebound = dip & (advance[i-1] < .15) & (rising > advance[i-1])
                        isolated = dip & (fast[i] < -.05) & (rising >= .4) & risk[day]
                        reserve = orderly & (rising < .25) & (ratio[i] < 1)
                        pressure_day = (rising < .25) & (median < -.01)
                        safe = tradeable & (r > -.09) & (relturn[i] < 1.5)
                        test_cost = safe & (r < -.02) & (abs(distance[i]) < .03) & (trend[i] > 0)
                        smooth_dip = safe & (persistence[i] > .1) & (trend[i] > 0) & (fast[i] < -.04)
                        recovery = safe & (r < -.03) & (location > .5) & pressure_day
                        guard = panic & (r > -.09) & (location > .1)
                        shock_ratio = np.sum(r <= -.095) / max(1,np.isfinite(r).sum())
                        core = guard if rising < .15 else rebound
                        extra = orderly & (r > -.09) & (location > .1)
                        stable = extra & (residual[i] > -vol[i])
                        # Never replace primary orders after observing a missed opening fill.
                        after = dip & (np.min(advance[i-3:i]) < .15) & (location > .5)
                        reversal = (q & ~outflow[i] & (r < -.005) & (r > -.06)
                                    & (gap[i] < -.01) & (intraday[i] > .012)
                                    & (relturn[i] < 1.3) & (vol[i] < .05)
                                    & (location > .6) & (rising > advance[i-1]))
                        reversal_sector = reversal & (sector_up > .5) & (month[i] > peer_return)
                        support_reclaim = (q & ~outflow[i] & (r < 0) & (r > -.045)
                                           & (location > .55) & (trend[i] > 0)
                                           & (fast[i] < 0) & (relturn[i] < 1.2)
                                           & (rising > advance[i-1]))
                        quiet_leader = (q & ~outflow[i] & (r < 0) & (r > -.04)
                                        & (peer_return > 0) & (month[i] > peer_return)
                                        & (sector_up > .5) & (relturn[i] < 1.2)
                                        & (vol[i] < .05) & (location > .5))
                        reversal_rank = (np.nan_to_num(intraday[i] / np.maximum(vol[i], .01), nan=-9)
                                         + 2 * np.nan_to_num(sector_up, nan=0)
                                         + np.nan_to_num(location, nan=0)
                                         - np.nan_to_num(relturn[i], nan=2))
                        quiet_rank = (2 * np.nan_to_num(month[i] - peer_return, nan=-1)
                                      + np.nan_to_num(sector_up, nan=0)
                                      + np.nan_to_num(location, nan=0)
                                      - np.nan_to_num(relturn[i], nan=2))
                        supplements = {
                            'guardSize': extra & (size_up < .15),
                            'guardIndustry': extra & (sector_up < .15) & (rising < .5),
                            'guardBeta': stable & (rising < .3) & (median < -.01),
                            'guardTail': stable & (shock_ratio >= .01),
                            'guardAfter': after,
                            'guardRepair': after & (rising > .5),
                            'guardQuiet': after & (ratio[i] < 1) & (residual[i] > -vol[i]),
                            'guardTurn': dip & (advance[i-1] < .3) & (rising > .5) & (location > .5),
                            'reversalConfirm': reversal,
                            'reversalSector': reversal_sector,
                            'supportReclaim': support_reclaim,
                            'quietLeader': quiet_leader,
                        }
                        rules.extend((name, core if core.any() else mask, liquid[i])
                                     for name, mask in supplements.items())
                        quiet_core = core if core.any() else supplements['guardQuiet']
                        fallback = dip & (location > .5) & (ratio[i] < 1) & (rising > .5) & balanced & calm
                        primary = quiet_core if quiet_core.any() else fallback
                        if study is not None:
                            study.step(locals())
                            continue
                        pull = dip & (location > .5) & (ratio[i] < 1) & calm
                        paths = {
                            'dipControl': primary,
                            'dipBreadth': pull & balanced & (rising > advance[i-1]),
                            'dipDefensive': pull & (vol[i] < .025) & (rising > .5),
                            'dipRotation': pull & (sector_up > .5) & (month[i] > peer_return),
                            'dipShock': extra & balanced & calm & (rising < .3) & (location > .4),
                        }
                        for name, supplement in paths.items():
                            mask = primary if primary.any() else supplement
                            rules.extend((name+suffix, mask, liquid[i]) for suffix in ('','Lock','Wide')
                                         if name+suffix != 'dipControl')
                        rules.extend((name, primary, liquid[i]) for name in FLOW_REST)
                        stage_buy = buying & sustained
                        pair = stage_buy & leading
                        extension = {
                            'stagePair': pair,
                            'pairQuiet': pair & (recent_turn[i] < 1),
                            'pairAbsorb': pair & (strength[i-1] < 0),
                            'pairCalm': pair & calm,
                            'pairSupport': pair & (location > .5),
                        }
                        rules.extend((name, primary, liquid[i]) for name in (*PAIR_ORDERS,'dipHigh','stagePairHigh'))
                        rules.extend((name, primary, liquid[i]) for name in EXIT_RULES)
                        if quiet_core.any():
                            rules.extend((name, quiet_core, liquid[i]) for name in ('dipBalance','dipFlow'))
                        else:
                            rules.extend([('dipBalance', fallback, liquid[i]),
                                          ('dipFlow', fallback & paired_flow, liquid[i])])
                        rest = {
                            'lowDown': balanced,
                            'noSpike': calm,
                            'flowPair': paired_flow,
                            'qualityRest': balanced & calm & (cash[i] > 0),
                            'panicOnly': guard,
                            'repairOnly': quiet_core & (rising >= .15),
                            'peerRepair': (sector_up > .5) & (month[i] > peer_return),
                            'steadyRepair': (trend[i] > 0) & (persistence[i] > 0),
                            'cashRepair': (cash[i] > 0) & (delta[i] > 0),
                        }
                        rules.extend((name, quiet_core, liquid[i]) for name in HYBRIDS)
                        rules.extend((name, core if name.startswith('panic') else quiet_core, liquid[i])
                                     for name in (*VOL_BIDS,'quietOpenLock','quietOpenRun','quietDay','quietDayLock'))
                        rules.extend([
                            ('reversalRank', reversal, reversal_rank),
                            ('quietRank', quiet_leader, quiet_rank),
                        ])
                        rules.extend([
                            ('ridge', ranked, net_score),
                            ('ridgeTail', ranked & (rising < .3), win_score),
                            ('ridgeMix', panic if rising < .15 else ranked, liquid[i]),
                            ('costTest', test_cost & pressure_day, liquid[i]),
                            ('recoverLow', recovery, liquid[i]),
                            ('smoothDip', panic if rising < .15 else smooth_dip & risk[day], liquid[i]),
                            ('capShock', safe & (shock_ratio >= .01) & (r < -.04), liquid[i]),
                            ('reclaim', panic if rising < .15 else test_cost & (location > .5), liquid[i]),
                            ('panicGuard', core, liquid[i]),
                            ('guardDay', core, liquid[i]),
                            ('guardDeep', core, liquid[i]),
                            ('strictLearn', learned & (odds >= .7), edge),
                            ('mixLearn', panic if rising < .15 else learned & (odds >= .7), liquid[i]),
                            ('returnLearn', learned, edge),
                            ('resilient', resilient, liquid[i]),
                            ('diffusion', panic if rising < .15 else forced, liquid[i]),
                            ('nearPeak', panic if rising < .15 else near_peak & (median < 0), liquid[i]),
                            ('gapRepair', repaired, session_score),
                            ('sellPressure', pressure, liquid[i]),
                            ('turnShock', shock & (rising < .4), liquid[i]),
                            ('panicGap', panic if rising < .15 else repaired & leading, liquid[i]),
                            ('panicTurn', panic if rising < .15 else pressure & (rising < .3), liquid[i]),
                            ('cashReversal', pressure & (cash[i] > 0) & (delta[i] > 0), -session_score),
                            ('protect', panic, liquid[i]),
                            ('second', panic if rising < .15 else rebound, liquid[i]),
                            ('local', panic | isolated, liquid[i]),
                            ('secondFixed', panic if rising < .15 else rebound, liquid[i]),
                            ('localFixed', panic | isolated, liquid[i]),
                            ('activeBid', panic if rising < .15 else dip & healthy & (r < -.02), liquid[i]),
                            ('reserve', panic if rising < .15 else reserve, liquid[i]),
                            ('adaptive', orderly & (rising < .15), liquid[i]),
                            ('resting', dip, liquid[i]),
                            ('flex', dip, liquid[i]),
                            ('liquidDip', dip & (rising < .4), liquid[i]),
                            ('leaderDip', dip & (month[i] > 0), mom[i]/vol[i]),
                            ('fundedDip', dip & (leading | sustained), liquid[i]),
                            ('discount', orderly & (rising < .25), liquid[i]),
                            ('take10', orderly & (rising < .15), liquid[i]),
                            ('shallow', orderly & (rising < .15), liquid[i]),
                            ('recovery', orderly & (rising < .2) & (mom[i] > 0), liquid[i]),
                            ('reset', orderly & (rising < .2) & (fast[i] < -.05), liquid[i]),
                            ('absorb', orderly & (rising < .3) & (buying | sustained), liquid[i]),
                            ('drain', orderly & (rising < .3) & (width[day] < .2), liquid[i]),
                            ('relative', orderly & (rising < .3) & (width[day] <= low_width[day]), liquid[i]),
                            ('capitulate', orderly & (rising < .25) & leading & buying, liquid[i]),
                            ('support', supported & (r < 0), liquid[i]),
                            ('retest', supported & sustained & (fast[i] < 0), liquid[i])])
                    rules.extend([
                        ('first', active & (surge[i] == 0) & (r >= .099) & (r < .101)
                         & (flow[day] > 0) & main_board, liquid[i]),
                        ('expansion', active & quality[i] & (r > .03) & (r < .07)
                         & funding & (rising > .6), r / vol[i]),
                        ('panic', q & (rising < .15) & (r < -.04) & ~outflow[i], score),
                        ('washout', stress & (fast[i] < -.1), score),
                        ('liquid', stress & (ratio[i] < 1.5) & (mom[i] > -.2), liquid[i]),
                        ('bid', stress & (ratio[i] < 1.5) & (mom[i] > -.2), liquid[i]),
                        ('flush', stress, liquid[i]),
                        ('quiet', q & (ratio[i] < 1) & (r < -.02) & ~outflow[i], liquid[i])])
                else:
                    rules.append(('pullback', masks[-1] & (fast[i] < 0) & (ratio[i] < 1), score))
                    if with_sina:
                        sound = q & ~outflow[i] & (vol[i] < .04) & (fast[i] < .03)
                        advancing = sound & (growth[i] > .2) & (roe[i] > .03)
                        persistent = advancing & (month[i] > 0) & (mom[i] > month[i])
                        stability = (mom[i] - month[i]) / vol[i]
                        confirmed = sound & (cash[i] > 0) & (delta[i] > 0) & risk[day]
                        consolidating = sound & (peak[i] >= .9) & (peak[i] < 1) & (relturn[i] < 1)
                        relative = month[i] - np.nanmedian(month[i])
                        gradual = sound & (trend[i] > .05) & (persistence[i] > 0)
                        path_score = persistence[i] * trend[i] / vol[i]
                        support = (distance[i] >= 0) & (distance[i] < .05)
                        near_high = sound & (peak[i] >= .9) & (peak[i] <= 1) & (relturn[i] < 1)
                        continuous = (trend[i] > 0) & (persistence[i] > 0)
                        peer = sound & continuous & (peer_return > 0) & (month[i] > peer_return)
                        peer_score = (month[i]-peer_return)/vol[i]
                        anchor = peer if h == 20 else peer & balanced
                        cooling = anchor & (relturn[i] < 1) & (fast[i] <= 0)
                        if study is not None:
                            study.step(locals())
                            continue
                        rules.extend([
                            ('coolBreadth', cooling & (sector_up > .5), peer_score),
                            ('coolSupport', cooling & support, peer_score),
                            ('coolSteady', cooling & (vol[i] < .03), peer_score),
                            ('coolLeader', cooling, peer_score * persistence[i])])
                        sized = anchor if h == 60 else cooling
                        rules.extend((name, cooling & support if name.startswith('support') else sized,
                                      peer_score) for name in SIZED_RULES)
                        rules.extend([
                            ('coolSequence', cooling & (recent_turn[i] < 1), peer_score),
                            ('coolPause', cooling & (recent_turn[i] >= 1), peer_score),
                            ('coolRank', cooling & (recent_turn[i] > 0), peer_score / recent_turn[i])])
                        rules.extend([
                            ('peerLight', anchor, peer_score),
                            ('peerRisk', anchor, peer_score),
                            ('peerCooling', cooling, peer_score),
                            ('coolingCash', cooling & (cash[i] > 0), peer_score),
                            ('coolingFlow', cooling & leading, peer_score),
                            ('peerStableRank', anchor & calm, persistence[i] * peer_score)])
                        rules.extend((name, peer & condition, peer_score) for name, condition in
                                     (('balancedPeer',balanced),('calmPeer',calm),('fundedPeer',paired_flow)))
                        rules.extend([
                            ('continuousPeer', peer, peer_score),
                            ('continuousCash', confirmed & continuous & (relturn[i] < 1), path_score),
                            ('continuousPeak', near_high & confirmed & continuous, peak[i]/vol[i]),
                            ('peakPeer', near_high & (peer_return > 0) & (month[i] > peer_return),
                             (month[i]-peer_return)/vol[i]),
                            ('peakCash', near_high & confirmed, peak[i]/vol[i]),
                            ('peakStable', near_high & (mom[i] > 0) & risk[day], stability)])
                        rules.extend((name, sound & (peer_return > 0) & (month[i] > peer_return),
                                      (month[i]-peer_return)/vol[i]) for name in ('peerLead','peerLadder'))
                        rules.extend((name, confirmed & (drift[i] > 0) & (trend[i] > 0), drift[i]/vol[i])
                                     for name in ('cashDrift','driftLadder'))
                        rules.extend([
                            ('residual', sound & risk[day] & (drift[i] > 0), drift[i]/vol[i]),
                            ('residualCash', confirmed & (drift[i] > 0) & (relturn[i] < 1), drift[i]/vol[i]),
                            ('smooth', gradual & risk[day], path_score),
                            ('costSupport', gradual & support & (relturn[i] < 1), path_score),
                            ('smoothCash', gradual & confirmed, path_score),
                            ('defensivePath', gradual & (breadth > .4) & (vol[i] < .03) &
                             (multiple[i] < 35) & (cash[i] > 0), persistence[i]/vol[i]),
                            ('highBase', consolidating & risk[day], stability),
                            ('highQuality', consolidating & confirmed, peak[i]/vol[i]),
                            ('relativeTrend', confirmed & (relative > 0) & (mom[i] > month[i]), relative/vol[i]),
                            ('release', confirmed & (age[i] <= 15) & (accel[i] > 0), accel[i].clip(0,2)/vol[i]),
                            ('cashYield', confirmed & (roe[i] > .03), cash[i]/close[i]),
                            ('marginTrend', confirmed & (accel[i] > 0) & (month[i] > 0), stability),
                            ('quietTrend', confirmed & (relturn[i] < 1) & (month[i] > 0), -vol[i]),
                            ('durable', persistent & risk[day] & (multiple[i] < 35), stability),
                            ('breadth', persistent & (breadth > .5) & healthy, stability),
                            ('steady', sound & (breadth > .4) & (roe[i] > .05) &
                             (multiple[i] < 30) & (month[i] > 0), -vol[i]),
                            ('growth', advancing & risk[day], mom[i]/vol[i]),
                            ('ladder', advancing & risk[day], mom[i]/vol[i]),
                            ('spread', sound & healthy & sustained, score),
                            ('participation', sound & healthy & sustained, score),
                            ('aligned', sound & leading & buying & risk[day], score),
                            ('rotation', advancing & leading & sustained, mom[i]/vol[i])])
                if observed and day >= min_observed:
                    fraction, inflows = observed.get(day, (np.nan, set()))
                    compare = q & ~outflow[i]
                    rules.extend([('recent', compare, score),
                                  ('recent_sector', compare & (fraction >= .5), score),
                                  ('recent_stock', compare & codes.isin(inflows), score)])
                for variant, mask, ranking in rules:
                    picks = codes[candidates(ranking,mask)].tolist()
                    windows = ('paired',) if variant.startswith('recent') else ('all',segment)
                    if variant in ('take15', 'defensive', 'pullback'):
                        windows += ('stress',)
                    if with_sina and variant in RESEARCH[h]:
                        windows = research_windows(day,segment,trailing_start)
                    for window in windows:
                        key = f'{window}-{h}-{variant}'
                        if key not in accounts:
                            accounts[key] = Account(h, BIDS.get(variant), TARGETS.get(variant),
                                                    .002 if window.endswith('stress') else .001,
                                                    stagger=variant in (*SIZED_RULES,*VOLUME_RULES,*PULLBACK_RULES,'ladder','spread','peerLadder','driftLadder',
                                                                        'peakPeer','peakCash','peakStable',
                                                                        'continuousPeer','continuousCash','continuousPeak',
                                                                        'balancedPeer','calmPeer','fundedPeer',
                                                                        'peerLight','peerRisk','peerCooling','peerStableRank',
                                                                        'coolingCash','coolingFlow'),
                                                    day_limit=variant in DAY_BIDS,
                                                    adaptive=variant in ADAPTIVE,
                                                    protect=variant in PROTECT)
                        a = accounts[key]
                        add_bars(a.book)
                        add_bars(a.orders)
                        a.step(day_str, bars, picks)
                        if variant in EXIT_RULES:
                            if a.day_limit:
                                allowed = (extension['pairQuiet'] if variant.startswith('quiet') else
                                           extension['pairAbsorb'] if variant.startswith('absorb') else pair)
                                a.resting = {c for c in a.orders if allowed[codes.get_loc(c)]}
                            # Freeze after marking the entry close, before seeing the exit session.
                            for code, (_,cost,units,mark,_,entry) in a.book.items():
                                if entry != day_str:
                                    continue
                                j = codes.get_loc(code)
                                inputs = (mark/cost-1, intraday[i,j],location[j],ratio[i,j],stock_net[i-1,j])
                                gain, reason = exit_plan(variant,*inputs)
                                a.exit_targets[code] = gain
                                plans.append((key,code,entry,dates[i-1],*inputs,gain,reason))
                        if variant in PAIR_ORDERS or variant == 'stagePairHigh':
                            allowed = extension[variant.removesuffix('High')]
                            a.resting = {c for c in a.orders if allowed[codes.get_loc(c)]}
                        if variant in SIZED_RULES:
                            brake = stressed[day] if variant == 'marketBrake' else not risk[day]
                            weight = .16 if variant == 'light16' else (.125 if brake else .175)
                            if variant == 'dualBrake' and stressed[day]:
                                weight = .10
                            elif variant == 'trendLight':
                                weight = .10 if brake else .175
                            elif variant == 'supportLight':
                                weight = .15
                            elif variant == 'supportBrake':
                                weight = .10 if brake or stressed[day] else .175
                            a.order_weights = dict.fromkeys(a.orders,weight)
                        if variant in FLOW_REST:
                            allowed = stage_buy & leading if 'Pair' in variant else stage_buy
                            a.resting = {c for c in a.orders if allowed[codes.get_loc(c)]}
                        if variant in ('peerLight','peerRisk'):
                            a.order_weights = {c: .175 if variant == 'peerLight' else risk_weight(vol[i,codes.get_loc(c)])
                                               for c in a.orders}
                        if variant in HYBRIDS:
                            allowed = rest[variant.removesuffix('Lock').removesuffix('Run')]
                            a.resting = {c for c in a.orders if allowed[codes.get_loc(c)]}
                        if variant in VOL_BIDS:
                            a.order_bids = {c:volatility_bid(vol[i,codes.get_loc(c)]) for c in a.orders}
    if study is not None:
        return coverage
    stats = {k:a.stats() for k,a in accounts.items()}
    selected = {}
    for h in HORIZONS:
        if with_sina:
            selected[h] = choose(stats, h, RESEARCH[h])
            continue
        def objective(v):
            s = stats[f'train-{h}-{v}']
            return s['netPct'] + 2*s['drawdownPct'] if s['entries'] >= 40 and not s['overdue'] else -np.inf
        pool = VARIANTS + (SHORT + ('take15','take30','broad15','broad30') if h == 1 else ('pullback',))
        selected[h] = max(pool,key=objective) if any(np.isfinite(objective(v)) for v in pool) else None
    report = dict(coverage=coverage, stats=stats, selected=selected)
    if with_sina:
        report['auctionTraining'] = dict(exits=int(auction.count.sum()), pending=len(auction.pending),
                                         ridgeSamples=auction.samples,
                                         cutoff='2022-12-31')
        report['failedChecks'] = {f'{h}-{v}':failures(stats,h,v)
                                  for h,pool in RESEARCH.items() for v in pool}
        pd.DataFrame(comparison(report)).to_csv(ROOT/'comparison.csv',index=False)
        pd.DataFrame(plans,columns=['account','code','entry','flowDay','profit','intraday','location',
                                    'amountRatio','stockNet','targetReturn','reason']).to_csv(ROOT/'exit-plans.csv',index=False)
    for k,a in accounts.items():
        pd.DataFrame(a.trades,columns=['code','signal','buy','sell','age','net']).to_csv(ROOT/f'{k}.csv',index=False)
        pd.DataFrame(a.daily,columns=['day','nav']).to_csv(ROOT/f'{k}-nav.csv',index=False)
    (ROOT/'results.json').write_text(json.dumps(report,indent=2,allow_nan=False),encoding='utf8')


if __name__ == '__main__':
    run()
