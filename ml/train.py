#!/usr/bin/env python3
"""Train deployable T20 models from a local official Cricsheet JSON ZIP.
No network, secrets, raw match upload or pickle. Export standardized linear models.
"""
import argparse
import hashlib
import json
from pathlib import Path
from zipfile import ZipFile
from datetime import date
import numpy as np
import sklearn
from sklearn.preprocessing import StandardScaler
from sklearn.linear_model import LogisticRegression, Ridge
from sklearn.metrics import log_loss, accuracy_score, mean_absolute_error, mean_squared_error

VERSION = 't20i-linear-v1'
FEATURES = ['progress', 'score', 'wickets', 'smoothedRunsPerBall', 'target', 'requiredRunsPerBall', 'neededRuns', 'resources', 'progressWickets', 'currentPaceRemaining', 'requiredRateWickets', 'requiredRateProgress', 'neededMinusExpected', 'isChase', 'powerplay', 'deathOvers']


def features(runs, wickets, balls, target):
    p, w = balls / 120, wickets / 10
    smoothed = (runs + 8) / (balls + 6)
    left = max(0, 120 - balls)
    needed = max(0, target - runs) if target is not None else 0
    required = min(8, needed / max(1, left))
    rem = left / 120
    return [p, runs / 200, w, smoothed, (target or 0) / 200, required, needed / 200,
            rem * (1 - w), p * w, smoothed * rem, required * w, required * p,
            (needed - 1.25 * left) / 200 if target is not None else 0,
            float(target is not None), float(balls < 36), float(balls >= 90)]


def innings_rows(innings, target):
    if innings.get('super_over') or innings.get('penalty_runs') or innings.get('forfeited'):
        raise ValueError('unsupported innings')
    r = w = b = 0
    snapshots = [(r, w, b)]
    overs = []
    for index, over in enumerate(innings['overs']):
        if over['over'] != index or index >= 20 or w >= 10 or b >= 120 or (target is not None and r >= target):
            raise ValueError('bad over')
        pre = (r, w, b)
        for d in over['deliveries']:
            if w >= 10 or b >= 120 or (target is not None and r >= target):
                raise ValueError('delivery after finish')
            r += d['runs']['total']
            extras = d.get('extras', {})
            legal = not ('wides' in extras or 'noballs' in extras)
            if legal:
                b += 1
            # Retired hurt is not a wicket; retired out is.
            w += sum(1 for wicket in d.get('wickets', []) if wicket['kind'] not in ('retired hurt', 'retired not out'))
            if w > 10 or b > 120:
                raise ValueError('bad wickets/overs')
            if legal and b % 3 == 0 and w < 10 and b < 120 and (target is None or r < target):
                snapshots.append((r, w, b))
        if b - pre[2] == 6:
            total = r - pre[0]
            overs.append((pre, '0-5' if total <= 5 else '6-10' if total <= 10 else '11+'))
        elif b - pre[2] > 6 or index + 1 != len(innings['overs']):
            raise ValueError('bad over length')
    return (r, w, b), snapshots, overs


def match_rows(data):
    info = data['info']
    inn = data['innings']
    outcome = info.get('outcome', {})
    if (info['match_type'] != 'T20' or info['overs'] != 20 or info['balls_per_over'] != 6
            or outcome.get('method') or len(inn) < 2 or not ('winner' in outcome or outcome.get('result') == 'tie')
            or (len(inn) > 2 and not all(i.get('super_over') for i in inn[2:]))):
        raise ValueError('unsupported match')
    first, first_snaps, first_overs = innings_rows(inn[0], None)
    if first[2] != 120 and first[1] != 10:
        raise ValueError('incomplete first innings')
    target = first[0] + 1
    stated_target = inn[1].get('target')
    if stated_target and (stated_target.get('runs') != target or stated_target.get('overs') != 20):
        raise ValueError('adjusted target')
    second, second_snaps, second_overs = innings_rows(inn[1], target)
    if second[0] < target and second[1] != 10 and second[2] != 120:
        raise ValueError('incomplete chase')
    # Regulation innings ties are ties regardless of a later super over.
    label = 'win' if second[0] >= target else 'tie' if second[0] == target - 1 else 'loss'
    expected_winner = inn[1]['team'] if label == 'win' else inn[0]['team']
    if label != 'tie' and outcome.get('winner') != expected_winner:
        raise ValueError('score does not agree with recorded outcome')
    projection = [(features(*s, None), first[0] - s[0]) for s in first_snaps]
    win = [(features(*s, target), label) for s in second_snaps]
    bucket = [(features(*s, None), label) for s, label in first_overs] + [(features(*s, target), label) for s, label in second_overs]
    return {'projection': projection, 'win': win, 'bucket': bucket}


def collect(zip_path):
    rows, excluded = [], 0
    with ZipFile(zip_path) as archive:
        names = sorted(n for n in archive.namelist() if n.endswith('.json'))
        # Stream individual files from ZIP, no archive extraction or raw files committed.
        for name in names:
            data = json.loads(archive.read(name))
            try:
                day = date.fromisoformat(data['info']['dates'][0]).isoformat()
                values = match_rows(data)
                rows.append((day, name, values))
            except (ValueError, TypeError, KeyError, IndexError):
                excluded += 1
    rows.sort(key=lambda item: (item[0], item[1]))
    # All snapshots for one match and all matches for one date stay in one split.
    cutoff = rows[int(len(rows) * 0.8)][0]
    train = [x for x in rows if x[0] < cutoff]
    test = [x for x in rows if x[0] >= cutoff]
    if not train or not test or set(x[1] for x in train) & set(x[1] for x in test):
        raise ValueError('Empty or leaking split')
    return train, test, excluded, len(names)


def matrix(rows, key):
    flat = [sample for row in rows for sample in row[2][key]]
    x = np.asarray([s[0] for s in flat], dtype=np.float64)
    y = np.asarray([s[1] for s in flat])
    return x, y


def export_classifier(model, scaler):
    return {'kind': 'softmax', 'labels': model.classes_.tolist(), 'mean': scaler.mean_.tolist(),
            'scale': scaler.scale_.tolist(), 'coef': model.coef_.tolist(), 'intercept': model.intercept_.tolist()}


def ece(y_binary, probs):
    # Equally spaced ten-bin expected calibration error for the event 'chase wins'.
    err = 0.0
    for i in range(10):
        selected = (probs >= i / 10) & ((probs < (i + 1) / 10) if i < 9 else (probs <= 1))
        if selected.any():
            err += selected.mean() * abs(y_binary[selected].mean() - probs[selected].mean())
    return float(err)


def train_models(train, test):
    models, metrics, verification = {}, {}, {}
    for key in ('win', 'projection', 'bucket'):
        x, y = matrix(train, key)
        xt, yt = matrix(test, key)
        scaler = StandardScaler().fit(x)
        xs, xts = scaler.transform(x), scaler.transform(xt)
        if key == 'projection':
            model = Ridge(alpha=10.0).fit(xs, y)
            pred = np.maximum(0, model.predict(xts))
            models[key] = {'kind': 'linear', 'mean': scaler.mean_.tolist(), 'scale': scaler.scale_.tolist(),
                           'coef': model.coef_.tolist(), 'intercept': float(model.intercept_)}
            metrics[key] = {'maeRuns': float(mean_absolute_error(yt, pred)), 'rmseRuns': float(mean_squared_error(yt, pred)**0.5),
                            'baselineMaeRuns': float(mean_absolute_error(yt, np.full(len(yt), np.mean(y)))),
                            'paceBaselineMaeRuns': float(mean_absolute_error(yt, xt[:, 3] * (1 - xt[:, 0]) * 120))}
            verification[key] = {'input': xt[0].tolist(), 'output': float(pred[0])}
        else:
            model = LogisticRegression(C=1.0, max_iter=500, random_state=42).fit(xs, y)
            if int(model.n_iter_.max()) >= 500:
                raise RuntimeError('Classifier did not converge')
            probs = model.predict_proba(xts)
            classes = model.classes_
            if len(classes) != 3:
                raise ValueError(f'Missing class for {key}')
            models[key] = export_classifier(model, scaler)
            priors = np.asarray([(y == c).mean() for c in classes])
            true = np.asarray([yt == c for c in classes]).T
            metrics[key] = {'accuracy': float(accuracy_score(yt, model.predict(xts))), 'logLoss': float(log_loss(yt, probs, labels=classes)),
                            'multiclassBrier': float(np.mean(np.sum((probs - true)**2, axis=1))),
                            'baselineLogLoss': float(log_loss(yt, np.tile(priors, (len(yt), 1)), labels=classes)),
                            'baselineAccuracy': float(np.mean(yt == classes[np.argmax(priors)])),
                            'testClassCounts': {str(c): int((yt == c).sum()) for c in classes}}
            if key == 'win':
                w = classes.tolist().index('win')
                metrics[key]['winECE10Bins'] = ece(yt == 'win', probs[:, w])
                metrics[key]['winBrier'] = float(np.mean((probs[:, w] - (yt == 'win'))**2))
                metrics[key]['byPhase'] = {}
                for phase, lo, hi in [('powerplay', 0, .3), ('middle', .3, .75), ('death', .75, 1)]:
                    mask = (xt[:, 0] >= lo) & (xt[:, 0] < hi)
                    metrics[key]['byPhase'][phase] = {'snapshots': int(mask.sum()), 'accuracy': float(accuracy_score(yt[mask], model.predict(xts[mask]))),
                                                     'winBrier': float(np.mean((probs[mask, w] - (yt[mask] == 'win'))**2))}
            verification[key] = {'input': xt[0].tolist(), 'output': probs[0].tolist()}
        metrics[key].update({'trainSnapshots': int(len(y)), 'testSnapshots': int(len(yt))})
        print(key, json.dumps(metrics[key]), flush=True)
    return models, metrics, verification


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--archive', type=Path, required=True)
    parser.add_argument('--output', type=Path, default=Path('server/src/ml-model.json'))
    args = parser.parse_args()
    train, test, excluded, total = collect(args.archive)
    print(f'{len(train)} train matches; {len(test)} later test matches; {excluded} unsupported of {total}', flush=True)
    models, metrics, verification = train_models(train, test)
    # No raw match data or identifiers. Metadata gives reproducible provenance.
    artifact = {'schemaVersion': 1, 'modelVersion': VERSION, 'source': 'trained-cricsheet', 'featureNames': FEATURES,
                'provenance': {'dataset': 'Cricsheet T20 internationals JSON', 'url': 'https://cricsheet.org/downloads/t20s_json.zip',
                               'license': 'Open Data Commons Attribution 1.0', 'licenseUrl': 'https://opendatacommons.org/licenses/by/1-0/',
                               'attribution': 'Historical data from Cricsheet (Stephen Rushe), https://cricsheet.org/',
                               'archiveSha256': hashlib.sha256(args.archive.read_bytes()).hexdigest(), 'archiveMatches': total,
                               'excludedMatches': excluded, 'trainMatches': len(train), 'testMatches': len(test),
                               'trainStart': train[0][0], 'trainEnd': train[-1][0], 'testStart': test[0][0], 'testEnd': test[-1][0],
                               'sklearnVersion': sklearn.__version__, 'numpyVersion': np.__version__},
                'models': models, 'metrics': metrics, 'verificationVectors': verification}
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text(json.dumps(artifact, sort_keys=True, indent=2, allow_nan=False) + '\n', encoding='utf-8')
    print('Wrote', args.output, args.output.stat().st_size, 'bytes', flush=True)

if __name__ == '__main__':
    main()
