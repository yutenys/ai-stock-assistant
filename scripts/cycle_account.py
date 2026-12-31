"""Long-only research account; signals are frozen after the close."""
from collections import Counter
from math import ceil


def fee(value, sell, day, code=None, shares=None):
    if code is not None and day < '2015-08-01':
        # Pre-unification Shanghai transfers charged on par (assume CNY 1/share).
        transfer = shares * .0003 if code.startswith('6') else value * .0000255
        return max(5, value * .00025) + transfer + (value * .001 if sell else 0)
    return (max(5, value * .00025) + value * (.00002 if day < '2022-04-29' else .00001)
            + (value * (.001 if day < '2023-08-28' else .0005) if sell else 0))


def limit(code, day):
    if code.startswith('688') or (code.startswith('30') and day >= '2020-08-24'):
        return .2
    return .1


class Account:
    def __init__(self, horizon, bid=None, target=None, slip=.001, stagger=False,
                 day_limit=False, adaptive=False, protect=False, dated_rules=False):
        self.dated_rules = dated_rules
        self.horizon = horizon
        self.bid = bid
        self.order_bids = {}
        self.order_weights = {}
        self.resting = None
        self.target = target
        self.exit_targets = {}
        self.slip = slip
        self.stagger = stagger
        self.day_limit = day_limit
        self.adaptive = adaptive
        self.protect = protect
        self.cash = self.nav = self.peak = 100000
        self.dd = 0
        self.book = {}
        self.orders = []
        self.trades = []
        self.daily = []
        self.reject = Counter()

    def step(self, day, bars, signals):
        # bars: code -> (raw open, raw close, factor, previous adjusted close, ST, high, low)
        t = len(self.daily)
        reserved = self.cash
        # No recycling proceeds from the same auction.
        for code in self.orders:
            if len(self.book) >= 4:
                break
            if self.stagger and any(t - position[0] < self.horizon // 4 for position in self.book.values()):
                break
            if code in self.book:
                continue
            if code not in bars:
                self.reject['missing'] += 1
                continue
            op, _, adj, prev, st = bars[code][:5]
            cap = limit(code, day)
            if (st != 0 or not prev > 0 or op >= prev / adj * (1 + cap) - .005
                    or op <= prev / adj * (1 - cap) + .005):
                self.reject['blocked'] += 1
                continue
            px = op * (1 + self.slip)
            discount = self.order_bids.get(code, self.bid)
            bid = int(prev / adj * discount * 100 + .0001) / 100 if discount else px
            budget = self.cash
            if self.day_limit:
                # Reserve each submitted order even when that stock never trades through.
                budget = reserved
                reserved -= min(reserved, .2 * self.nav + 10)
                eligible = self.resting is None or code in self.resting
                if eligible and px > bid and bars[code][6] * (1 + self.slip) < bid - .005:
                    px = bid
            if px > bid:
                self.reject['above_bid'] += 1
                continue
            weight = self.order_weights.get(code, .2)
            qty = int(min(budget, weight * self.nav) / bid / 100) * 100
            if qty < (200 if code.startswith('688') else 100):
                self.reject['lot'] += 1
                continue
            cost = qty * px + fee(qty * px, False, day, code if self.dated_rules else None, qty)
            if cost > self.cash:
                continue
            self.cash -= cost
            self.book[code] = (t, cost, qty / adj, qty * op, self.daily[-1][0], day)
        value = self.cash
        for code, (start, cost, units, mark, signal_day, entry) in list(self.book.items()):
            age = t - start
            if code in bars:
                op, close, adj, prev, st = bars[code][:5]
                prior_return = mark / cost - 1
                mark = close * adj * units
                cap = limit(code, day)
                if st != 0 and (not self.dated_rules or (cap == .1 and day < '2026-07-06')):
                    cap = min(cap, .05)
                exit_px = op
                if self.target and age == self.horizon and self.exit_targets.get(code, self.target) is not None:
                    # Pre-placed limit order. Cancel before closing auction if unfilled.
                    gain = self.exit_targets.get(code, self.target)
                    if self.adaptive:
                        gain = min(.06, max(gain, prior_return + .01))
                    elif self.protect and prior_return >= .02:
                        gain = min(.05, prior_return * .8)
                    target = ceil(cost * (1 + gain) / (units * adj) * 100) / 100
                    high = bars[code][5]
                    exit_px = max(op, target) if high >= target + .005 else close
                if age >= self.horizon and prev > 0 and exit_px > prev / adj * (1 - cap) + .005:
                    gross = exit_px * adj * units * (1 - self.slip)
                    net = gross - fee(gross, True, day, code if self.dated_rules else None, units * adj)
                    self.trades.append((code, signal_day, entry, day, age, net / cost - 1))
                    self.cash += net
                    value += net
                    del self.book[code]
                    self.exit_targets.pop(code, None)
                    continue
                self.book[code] = (start, cost, units, mark, signal_day, entry)
            elif age >= self.horizon:
                self.reject['missing_exit_days'] += 1
            value += mark
        self.nav = float(value)
        self.peak = max(self.peak, self.nav)
        self.dd = min(self.dd, self.nav / self.peak - 1)
        self.daily.append((day, self.nav))
        if self.day_limit:
            signals = [c for c in signals if c not in self.book][:4-len(self.book)]
        self.orders = signals
        self.order_bids.clear()
        self.order_weights.clear()
        self.resting = None

    def stats(self):
        entries = len(self.trades) + len(self.book)
        annual = {}
        for day, nav in self.daily:
            annual[day[:4]] = nav
        last = 100000
        for year, nav in annual.items():
            annual[year] = round(100 * (nav / last - 1), 3)
            last = nav
        wins = sum(age == self.horizon and ret > 0 for *_, age, ret in self.trades)
        days = {t[2] for t in self.trades} | {p[5] for p in self.book.values()}
        return dict(entries=entries, entryDays=len(days), closed=len(self.trades), timelyWins=int(wins),
                    winPct=round(100 * wins / entries, 3) if entries else None,
                    netPct=round(self.nav / 1000 - 100, 3), drawdownPct=round(self.dd * 100, 3),
                    overdue=[c for c, p in self.book.items() if len(self.daily)-1-p[0] >= self.horizon],
                    annual=annual, skipped=dict(self.reject))
