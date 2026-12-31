"""Research-only supplement masks frozen at the signal close."""
import numpy as np


def supplements(ctx):
    i, dip = ctx['i'], ctx['dip']
    masks = {name: np.zeros_like(dip, dtype=bool) for name in ('dipEcho', 'dipRefill')}
    if ctx['primary'].any():
        return masks

    # Relative to the scheduled sale at i+2, these are lags two and five.
    if i >= 3:
        now, prior = ctx['residual'][i], ctx['residual'][i-3]
        sigma = ctx['vol'][i-3]
        masks['dipEcho'] = (dip & np.isfinite(now) & np.isfinite(prior) & np.isfinite(sigma)
                            & (now < 0) & (sigma > 0) & (prior < -sigma))

    if i >= 20:
        gap = ctx['gap'][i-20:i]
        change = ctx['strength'][i-20:i]
        complete = (np.isfinite(gap) & np.isfinite(change)).all(axis=0)
        lower = gap <= -.01
        count = lower.sum(axis=0)
        recovered = (lower & (change >= 0)).sum(axis=0)
        masks['dipRefill'] = dip & complete & (count >= 2) & (2 * recovered > count)
    return masks
