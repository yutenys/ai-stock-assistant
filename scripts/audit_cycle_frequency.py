"""Compare short-term fills with guardQuiet and dipBalance."""
import csv
import json
from pathlib import Path
from statistics import mean

ROOT = Path(__file__).resolve().parents[1] / 'cache' / 'multiyear'


def describe(trades, base_days):
    days = {r['buy'] for r in trades}
    extra = [r for r in trades if r['buy'] not in base_days]

    def average(rows):
        return round(100 * mean(float(r['net']) for r in rows), 5) if rows else None

    return dict(closedMeanPct=average(trades), addedClosedDays=len(days - base_days),
                lostClosedDays=len(base_days - days), extraClosed=len(extra), extraMeanPct=average(extra))


def payoff(trades):
    returns = [float(r['net']) for r in trades]
    wins = [v for v in returns if v > 0]
    losses = [-v for v in returns if v < 0]
    return round(mean(wins) / mean(losses), 5) if wins and losses else None


def matched(trades, baseline):
    # Each account can enter a code only once per session.
    old = {(r['code'],r['buy']) for r in baseline}
    added = [r for r in trades if (r['code'],r['buy']) not in old]
    removed = old - {(r['code'],r['buy']) for r in trades}
    return dict(payoff=payoff(trades), addedTrades=len(added), removedTrades=len(removed),
                addedMeanPct=round(100 * mean(float(r['net']) for r in added),5) if added else None,
                addedPayoff=payoff(added))


def improvements(row, base):
    failed = []
    for key in ('days','closedMeanPct','payoff'):
        if row[key] is None or base[key] is None or row[key] <= base[key]:
            failed.append(key)
    if row['openCount'] or base['openCount']:
        failed.append('open')
    return ';'.join(failed)


def frequency_checks(row, stats):
    failed = [row['notImproved']] if row['notImproved'] else []
    if stats['timelyWins'] * 10 < stats['entries'] * 7:
        failed.append('winRate')
    if row['addedMeanPct'] is None or row['addedMeanPct'] <= 0:
        failed.append('addedTrades')
    if row['extraMeanPct'] is None or row['extraMeanPct'] <= 0:
        failed.append('addedDays')
    return ';'.join(failed)


def audit(report, benchmark='guardQuiet'):
    def read(key):
        with (ROOT / f'{key}.csv').open(newline='', encoding='utf8') as f:
            trades = list(csv.DictReader(f))
        if len(trades) != report['stats'][key]['closed']:
            raise ValueError(f'Incomplete ledger: {key}')
        return trades

    for window in ('all','stress','test','teststress','trailing','trailingstress'):
        base = f'{window}-1-{benchmark}'
        baseline = read(base)
        base_days = {row['buy'] for row in baseline}
        ref = report['stats'][base]
        reference = dict(days=ref['entryDays'], openCount=ref['entries']-ref['closed'],
                         payoff=payoff(baseline), **describe(baseline,base_days))
        for rule in report['failedChecks']:
            if not rule.startswith('1-'):
                continue
            key = f'{window}-{rule}'
            stats = report['stats'][key]
            trades = read(key)
            row = dict(window=window, rule=rule, entries=stats['entries'], days=stats['entryDays'],
                       openCount=stats['entries'] - stats['closed'], winPct=stats['winPct'],
                       netPct=stats['netPct'], drawdownPct=stats['drawdownPct'],
                       **describe(trades, base_days), **matched(trades, baseline))
            row['notImproved'] = improvements(row, reference)
            row['frequencyChecksFailed'] = frequency_checks(row, stats)
            yield row


def validation(report, frequency, long_base='peerLight'):
    checks = {(r['window'], r['rule']): r['frequencyChecksFailed'] for r in frequency}
    for rule, failures in report['failedChecks'].items():
        horizon = rule.split('-')[0]
        for window in ('all','stress','test','teststress','trailing','trailingstress'):
            key = f'{window}-{rule}'
            row = report['stats'][key]
            benchmark = {'1':'dipControlWide','20':'peerCooling','60':long_base}[horizon]
            base = report['stats'][f'{window}-{horizon}-{benchmark}']
            issues = [f.split(':',1)[1] for f in failures if f.startswith(window+':')]
            if horizon == '1' and checks[window,rule]:
                issues.append(checks[window,rule])
            if horizon == '60' and row['drawdownPct'] <= base['drawdownPct']:
                issues.append('drawdown')
            yield dict(rule=rule,window=window,benchmark=benchmark,
                       netPct=row['netPct'],drawdownPct=row['drawdownPct'],
                       drawdownImprovement=round(row['drawdownPct']-base['drawdownPct'],3),
                       failed=';'.join(issues))


def write_rows(filename, rows):
    with (ROOT / filename).open('w', newline='', encoding='utf8') as f:
        writer = csv.DictWriter(f, fieldnames=rows[0].keys())
        writer.writeheader()
        writer.writerows(rows)


if __name__ == '__main__':
    report = json.loads((ROOT / 'results.json').read_text(encoding='utf8'))
    for name, filename in [('guardQuiet','frequency.csv'),('dipBalance','frequency-dip.csv'),
                           ('dipControlWide','frequency-wide.csv')]:
        if f'1-{name}' not in report['failedChecks']:
            continue
        rows = list(audit(report, name))
        write_rows(filename, rows)
        if name == 'dipControlWide':
            write_rows('joint-validation.csv', list(validation(report, rows)))
            if '60-trendBrake' in report['failedChecks']:
                write_rows('joint-trend.csv', list(validation(report, rows, 'trendBrake')))
