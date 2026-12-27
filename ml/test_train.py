"""Offline tests for Cricsheet parsing and feature leakage constraints."""
import unittest
from train import features, innings_rows, match_rows


def delivery(runs=0, wicket=None, extras=None):
    obj = {'runs': {'total': runs, 'extras': runs if extras else 0, 'batter': 0 if extras else runs}}
    if wicket:
        obj['wickets'] = [{'kind': wicket}]
    if extras:
        obj['extras'] = extras
    return obj


def innings(team, arr):
    return {'team': team, 'overs': [{'over': i, 'deliveries': balls} for i, balls in enumerate(arr)]}


def match():
    first = innings('A', [[delivery(1, extras={'wides': 1})] + [delivery(wicket='bowled') for _ in range(6)], [delivery(wicket='bowled') for _ in range(4)]])
    second = innings('B', [[delivery(2)]])
    second['target'] = {'overs': 20, 'runs': 2}
    return {'info': {'match_type': 'T20', 'overs': 20, 'balls_per_over': 6, 'outcome': {'winner': 'B'}}, 'innings': [first, second]}


class CricsheetExtractionTest(unittest.TestCase):
    def test_extras_and_retired_hurt_change_distinct_fields(self):
        over = [delivery(1, extras={'wides': 1}), delivery(1, extras={'noballs': 1}), delivery(wicket='retired hurt')] + [delivery(1) for _ in range(5)]
        final, snaps, buckets = innings_rows(innings('A', [over]), None)
        self.assertEqual(final, (7, 0, 6))
        self.assertEqual(buckets, [((0, 0, 0), '6-10')])
        self.assertEqual(snaps[0], (0, 0, 0))

    def test_regulation_win_and_first_innings_label(self):
        rows = match_rows(match())
        self.assertEqual(rows['win'], [(features(0, 0, 0, 2), 'win')])
        self.assertEqual(rows['projection'][0], (features(0, 0, 0, None), 1))
        self.assertEqual(len(rows['bucket']), 1)  # partial final overs excluded

    def test_tie_not_super_over_winner(self):
        data = match()
        data['innings'][1] = innings('B', [[delivery(1)] + [delivery(wicket='bowled') for _ in range(5)], [delivery(wicket='bowled') for _ in range(5)]])
        # Regardless of a later eliminator's outcome, infer regulation innings tie.
        data['innings'].append({'super_over': True})
        self.assertTrue(all(y == 'tie' for _, y in match_rows(data)['win']))

    def test_reject_dls_and_incomplete_chase(self):
        data = match()
        data['info']['outcome']['method'] = 'D/L'
        with self.assertRaises(ValueError):
            match_rows(data)
        data = match()
        data['innings'][1]['overs'][0]['deliveries'] = [delivery(1)]
        with self.assertRaises(ValueError):
            match_rows(data)

    def test_future_stats_do_not_change_initial_features(self):
        data = match()
        initial, target = match_rows(data)['projection'][0]
        data['innings'][0]['overs'][0]['deliveries'][0] = delivery(3, extras={'wides': 3})
        data['innings'][1]['target']['runs'] = 4
        data['innings'][1]['overs'][0]['deliveries'] = [delivery(4)]
        changed, new_target = match_rows(data)['projection'][0]
        self.assertEqual(initial, changed)
        self.assertNotEqual(target, new_target)

if __name__ == '__main__':
    unittest.main()
