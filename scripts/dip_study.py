"""Low-priority offline research. Each invocation creates one independent round."""
import os
import argparse
for key in ('OPENBLAS_NUM_THREADS','MKL_NUM_THREADS','OMP_NUM_THREADS','NUMEXPR_NUM_THREADS'):
    os.environ[key] = '1'

import hashlib
import json
from datetime import datetime, timezone
from pathlib import Path

import numpy as np
import pandas as pd
import replay_cycles as replay
from cycle_account import Account
from audit_cycle_frequency import describe, matched, improvements, frequency_checks

BASE = {1:'dipControlWide', 20:'supportBrake', 60:'supportBrake'}
WINDOWS = ('all','stress','test','teststress','trailing','trailingstress')
SNAPSHOT = '4b61d85bc8fe68652351407f767f939c5437e98fe06a8b73379e256be40ed2fc'
OUT = Path('cache/dip-studies')
LOCK = Path('docs/dip-bridge-lock.md')


def sha(path):
    with path.open('rb') as stream:
        return hashlib.file_digest(stream, 'sha256').hexdigest()


def bridge(c):
    i = c['i']
    return (c['dip'] & (c['location'] > .5) & (c['relturn'][i] < 1) &
            (c['trend'][i] > 0) & (c['persistence'][i] > 0) & (c['peer_return'] > 0) &
            (c['month'][i] > c['peer_return']) & (c['distance'][i] >= 0) & (c['distance'][i] < .05))


def weights(rule, weak, stressed, distance):
    base = .10 if weak or stressed else .175
    if rule == 'jointCut' and weak and stressed:
        return .075
    if rule == 'costBudget' and distance > 0:
        return min(base, .005 / distance)
    return base


def rest_allowed(c):
    i = c['i']
    premium = .99 * (1 + c['distance'][i]) - 1
    cost = (premium >= 0) & (premium < .05)
    return cost, cost & c['buying'] & c['sustained'] & c['leading']


def compare(account, reference, horizon):
    stats = account.stats()
    base = reference.stats()
    failed = []
    if account.nav < 150000:
        failed.append('net')
    if stats['entries'] < 12 or stats['overdue']:
        failed.append('sample')
    extras = {}
    if horizon == 1:
        def records(a):
            return [dict(code=t[0], buy=t[2], net=t[5]) for t in a.trades]
        old = records(reference)
        days = {t['buy'] for t in old}
        def measures(a):
            trades = records(a)
            return dict(days=len({p[2] for p in a.trades} | {p[5] for p in a.book.values()}),
                        openCount=len(a.book), **describe(trades, days), **matched(trades, old))
        extras = measures(account)
        if account is not reference:
            extras['notImproved'] = improvements(extras, measures(reference))
            checks = frequency_checks(extras,stats)
            if checks:
                failed.extend(checks.split(';'))
            if stats['entries'] <= base['entries']:
                failed.append('entries')
        elif stats['timelyWins'] * 10 < stats['entries'] * 7:
            failed.append('winRate')
    elif account is not reference and account.dd <= reference.dd:
        failed.append('drawdown')
    return dict(**stats, **extras, failed=failed)


class Study:
    def __init__(self, output, phase):
        self.phase = phase
        self.output = output
        self.accounts = {}
        self.plans = []

    def signals(self, c):
        i,h = c['i'],c['h']
        if h == 1:
            primary = c['primary']
            rank = c['liquid'][i]
            yield BASE[h], primary, rank
            if self.phase == 'rest':
                for name in ('costRest','flowRest','costRestLift','flowRestLift'):
                    yield name, primary, rank
                return
            if self.phase == 'independent':
                from dip_independent import supplements
                # Expose only prefixes through the signal session, never the annual panel.
                ctx = {key:c[key][:i+1] for key in ('residual','vol','gap','strength')}
                ctx.update(i=i,dip=c['dip'],primary=primary)
                for name,mask in supplements(ctx).items():
                    yield name, primary if primary.any() else mask, rank
                return
            yield 'dipLift', primary, rank
            extra = primary if primary.any() else bridge(c)
            for name in ('bridgeFixed','bridgeLift'):
                yield name, extra, rank
        else:
            mask = c['cooling'] & c['support']
            variant = {'bridge':'costBudget','independent':'equityBrake','rest':'conditionalCut'}[self.phase]
            for name in (BASE[h],'jointCut',variant):
                yield name,mask,c['peer_score']

    def step(self, c):
        i,h,day,codes = c['i'],c['h'],c['day'],c['codes']
        windows = [w for w in replay.research_windows(day,c['segment'],c['trailing_start']) if w in WINDOWS]
        if h == 1 and self.phase == 'rest':
            cost_mask, flow_mask = rest_allowed(c)
        for name,mask,rank in self.signals(c):
            picks = codes[replay.candidates(rank,mask)].tolist()
            for window in windows:
                key = f'{window}-{h}-{name}'
                if key not in self.accounts:
                    self.accounts[key] = Account(h, .99 if h == 1 else None, .015 if h == 1 else None,
                                                 .002 if window.endswith('stress') else .001,
                                                 stagger=h != 1, dated_rules=True, day_limit='Rest' in name)
                a = self.accounts[key]
                c['add_bars'](a.book)
                c['add_bars'](a.orders)
                a.step(c['day_str'], c['bars'], picks)
                if a.day_limit:
                    allowed = flow_mask if name.startswith('flow') else cost_mask
                    a.resting = {code for code in a.orders if allowed[codes.get_loc(code)]}
                if h != 1:
                    rule = 'jointCut' if name in ('equityBrake','conditionalCut') else name
                    cut = name == 'equityBrake' or (name == 'conditionalCut' and (not c['risk'][day] or c['stressed'][day]))
                    scale = .75 if cut and a.nav <= .95*a.peak else 1.
                    a.order_weights = {code: scale * weights(rule,not c['risk'][day],c['stressed'][day],
                                                             c['distance'][i,codes.get_loc(code)]) for code in a.orders}
                elif name.endswith('Lift'):
                    for code, (_,cost,_,mark,_,entry) in a.book.items():
                        if entry != c['day_str']:
                            continue
                        j = codes.get_loc(code)
                        args = (mark/cost-1, c['intraday'][i,j], c['location'][j],
                                c['ratio'][i,j], c['stock_net'][i-1,j])
                        gain,reason = replay.exit_plan('dipExtend',*args)
                        a.exit_targets[code] = gain
                        self.plans.append((key,code,entry,c['dates'][i-1],*args,gain,reason))

    def finish(self, coverage):
        original = json.loads((replay.ROOT/'results.json').read_text())
        if json.loads(json.dumps(coverage)) != original['coverage']:
            raise RuntimeError('Input coverage differs from baseline')
        rows, checks = {}, {}
        for key,a in self.accounts.items():
            w,h,name = key.split('-')
            ref = self.accounts[f'{w}-{h}-{BASE[int(h)]}']
            if len(a.daily) != len(ref.daily) or a.daily[0][1] != 100000:
                raise ValueError(key)
            row = compare(a,ref,int(h))
            rows[key] = row
            if a is ref and w not in ('all','stress'):
                if any(row[k] != v for k,v in original['stats'][key].items()):
                    raise ValueError(f'Control mismatch: {key}')
            if a is not ref:
                checks.setdefault(h+'-'+name,{})[w] = row['failed']
            pd.DataFrame(a.trades,columns=['code','signal','buy','sell','age','net']).to_csv(self.output/f'{key}.csv',index=False)
            pd.DataFrame(a.daily,columns=['day','nav']).to_csv(self.output/f'{key}-nav.csv',index=False)
        if any(set(v) != set(WINDOWS) for v in checks.values()):
            raise ValueError('Incomplete windows')
        pd.DataFrame(self.plans,columns=['account','code','entry','flowDay','profit','intraday','location',
                                        'amountRatio','stockNet','targetReturn','reason']).to_csv(self.output/'plans.csv',index=False)
        pd.DataFrame.from_dict(rows, orient='index').to_csv(self.output/'comparison.csv')
        passed = [k for k,v in checks.items() if not any(v.values())]
        result = dict(coverage=coverage, stats=rows, checks=checks, passed=passed)
        tmp = self.output/'results.tmp'
        tmp.write_text(json.dumps(result,indent=2,allow_nan=False),encoding='utf8')
        tmp.replace(self.output/'results.json')
        print('Completed',self.output,len(rows),'accounts; passed:',passed)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('phase',choices=['bridge','independent','rest'],nargs='?',default='bridge')
    phase = parser.parse_args().phase
    if os.name == 'nt':
        import ctypes
        if not ctypes.windll.kernel32.SetPriorityClass(ctypes.c_void_p(-1),0x4000):
            raise OSError('Cannot lower process priority')
    snapshot = replay.ROOT/'results.json'
    if sha(snapshot) != SNAPSHOT:
        raise ValueError('Unrecognized source snapshot')
    stamp = datetime.now(timezone.utc).strftime('%Y%m%dT%H%M%S.%fZ')
    output = OUT / (phase+'-'+stamp)
    output.mkdir(parents=True,exist_ok=False)
    paths = [LOCK,Path(__file__),Path(replay.__file__),Path('scripts/cycle_account.py'),
             Path('scripts/audit_cycle_frequency.py'),snapshot]
    if phase == 'independent':
        paths.extend([Path('scripts/dip_independent.py'),Path('docs/dip-independent-lock.md'),
                      Path('docs/dip-sizing-lock.md')])
    if phase == 'rest':
        paths.append(Path('docs/dip-rest-lock.md'))
    hashes = {p.name:sha(p) for p in paths}
    (output/'lock.json').write_text(json.dumps(hashes,indent=2),encoding='utf8')
    print(output,flush=True)
    study = Study(output,phase)
    coverage = replay.run(study)
    if hashes != {p.name:sha(p) for p in paths}:
        raise ValueError('Inputs changed during replay')
    study.finish(coverage)


if __name__ == '__main__':
    main()
