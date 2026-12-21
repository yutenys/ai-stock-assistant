"""Score setups from completed, independent T+1 trial orders, never portfolio returns."""
import numpy as np

from cycle_account import Account


class AuctionEvidence:
    def __init__(self):
        self.count = np.zeros(432)
        self.wins = np.zeros(432)
        self.total = np.zeros(432)
        self.pending = []
        self.observed_days = np.zeros(432)
        self.gram = None
        self.cross = None
        self.samples = 0

    def settle(self, day, bars):
        # The signal is generated after today's close. A sale today is observable.
        remaining = []
        settled = set()
        for group, trial, features in self.pending:
            trial.step(day, bars, [])
            if trial.trades:
                _, _, _, _, age, ret = trial.trades[0]
                self.count[group] += 1
                self.wins[group] += age == 1 and ret > 0
                self.total[group] += ret
                if features is not None:
                    self.gram += np.outer(features, features)
                    self.cross += np.outer(features, [age == 1 and ret > 0, ret])
                    self.samples += 1
                settled.add(group)
            elif trial.book:
                remaining.append((group, trial, features))
        for group in settled:
            self.observed_days[group] += 1
        self.pending = remaining

    def submit(self, day, codes, groups, eligible, features=None):
        if features is not None and self.gram is None:
            size = features.shape[1]
            self.gram = np.eye(size) * 100
            self.gram[0,0] = 0  # intercept
            self.cross = np.zeros((size,2))
        for j in np.flatnonzero(eligible):
            trial = Account(1, bid=.99, target=.01, slip=.002)
            trial.step(day, {}, [codes[j]])
            vector = features[j].copy() if features is not None and np.isfinite(features[j]).all() else None
            self.pending.append((groups[j], trial, vector))

    def predict(self, features):
        if self.samples < 1000:
            return np.full((2,len(features)), np.nan)
        # Ridge estimates are ranking scores, not calibrated probabilities.
        coefficients = np.linalg.solve(self.gram, self.cross)
        return (features @ coefficients).T

    def score(self, groups):
        n = self.count[groups]
        # Shrink sparse cells towards zero return and 50% wins.
        win = (self.wins[groups] + 10) / (n + 20)
        mean = self.total[groups] / (n + 60)
        supported = (self.observed_days[groups] >= 20) & (n >= 60) & (mean > 0)
        return supported, win, mean


def setup_groups(advance, gap, intraday, relturn, mom, vol, amount):
    group = np.digitize(gap, [-.01,.01])
    group = group * 3 + np.digitize(intraday, [-.03,0])
    for feature, threshold in ((relturn,1), (mom,0), (vol,.03), (amount,5e8)):
        group = group * 2 + (feature >= threshold)
    return group * 3 + np.digitize(advance, [.15,.4])
