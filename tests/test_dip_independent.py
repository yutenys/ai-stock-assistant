import sys
import unittest

import numpy as np

sys.path.insert(0, 'scripts')
from dip_independent import supplements


class TestDipIndependent(unittest.TestCase):
    def setUp(self):
        self.ctx = dict(i=20, primary=np.zeros(4, dtype=bool),
                        dip=np.array([True, True, True, False]),
                        residual=np.zeros((22, 4)), vol=np.full((22, 4), .02),
                        gap=np.zeros((22, 4)), strength=np.zeros((22, 4)))
        self.ctx['residual'][17] = [-.03, -.02, -.03, -.03]
        self.ctx['residual'][20] = -.01
        self.ctx['strength'][20] = -.01
        self.ctx['gap'][0] = -.01
        self.ctx['gap'][19] = [0, -.02, -.02, -.02]

    def test_independent_masks_and_read_only_inputs(self):
        before = self.ctx.copy()
        for value in self.ctx.values():
            if isinstance(value, np.ndarray):
                value.setflags(write=False)
        masks = supplements(self.ctx)
        self.assertEqual(set(masks), {'dipEcho', 'dipRefill'})
        np.testing.assert_array_equal(masks['dipEcho'], [True, False, True, False])
        np.testing.assert_array_equal(masks['dipRefill'], [False, True, True, False])
        for mask in masks.values():
            self.assertEqual(mask.dtype, np.bool_)
            self.assertFalse(np.shares_memory(mask, self.ctx['dip']))
        self.assertEqual(self.ctx, before)

    def test_any_primary_blocks_both_supplements(self):
        self.ctx['primary'][3] = True
        for mask in supplements(self.ctx).values():
            self.assertFalse(mask.any())

    def test_echo_requires_two_finite_negative_residuals_and_prior_scale(self):
        self.ctx['vol'][20] = .035
        self.assertTrue(supplements(self.ctx)['dipEcho'][0])
        for name, row, value in [('residual', 20, 0), ('residual', 17, -.02),
                                 ('residual', 17, -np.inf), ('vol', 17, 0),
                                 ('vol', 17, np.nan)]:
            with self.subTest(name=name, row=row, value=value):
                changed = self.ctx[name].copy()
                changed[row, 0] = value
                self.assertFalse(supplements({**self.ctx, name: changed})['dipEcho'][0])

    def test_refill_requires_complete_history_and_strict_majority(self):
        self.ctx['strength'][19, 1] = -.001
        self.ctx['gap'][20] = -.02
        self.ctx['strength'][20] = 0
        self.ctx['gap'][8, 2] = np.nan
        self.assertFalse(supplements(self.ctx)['dipRefill'].any())
        self.ctx['gap'][5, 1] = -.01
        self.assertTrue(supplements(self.ctx)['dipRefill'][1])
        self.ctx['strength'][7, 1] = np.nan
        self.assertFalse(supplements(self.ctx)['dipRefill'][1])

    def test_short_history_cannot_wrap_around(self):
        self.ctx['i'] = 2
        self.ctx['residual'][2] = -.01
        self.ctx['residual'][-1] = -.05
        self.ctx['gap'][:] = -.02
        for mask in supplements(self.ctx).values():
            self.assertFalse(mask.any())

    def test_future_rows_do_not_change_masks(self):
        prefix = self.ctx.copy()
        for key in ('residual', 'vol', 'gap', 'strength'):
            prefix[key] = self.ctx[key][:21]
            self.ctx[key][21] = np.nan
        expected = supplements(prefix)
        actual = supplements(self.ctx)
        for name in expected:
            np.testing.assert_array_equal(actual[name], expected[name])


if __name__ == '__main__':
    unittest.main()
