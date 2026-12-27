# T20I statistical model — Phase 3

Three small **real-data-trained** CPU-only models power estimates in the fictional match centre. Training uses scikit-learn offline. The production Node application evaluates standardized ridge/softmax coefficients directly from a 10.7 KB JSON artifact (`server/src/ml-model.json`); no new hosting, Python process, network inference, LLM calls or paid quota.

## Provenance and attribution

Historical ball-by-ball data from **Cricsheet**, created and maintained by Stephen Rushe: https://cricsheet.org/. JSON data provided under the Open Data Commons Attribution License 1.0 (ODC-By): https://cricsheet.org/licensing/ and https://opendatacommons.org/licenses/by/1-0/. This project trains derived statistical coefficients and reports aggregate holdout performance; it does not redistribute the raw archive, player records or copyrighted broadcasts. Cricsheet does not endorse this application. Documented format: https://cricsheet.org/format/json/.

- Official T20 international ZIP: https://cricsheet.org/downloads/t20s_json.zip
- Retrieved 2026-12-26, 23,748,125 bytes; SHA256 `572b92af6be14e56a2a620e69854b89286f108050e7b71a3e3d76e01530c8aed`.
- 5,954 match JSON files. Excluded 682 unsupported matches (adjusted targets, abandoned/incomplete innings, nonstandard dismissals/score validation or non-20-over conditions). Retained 5,272. Both men's and women's T20Is included. Teams, players and venues are not features, so transfer to fictional teams is not a team-specific forecast.
- 4,214 earlier matches from 2005-02-17 to 2025-11-20 train; 1,058 later matches from 2025-11-21 to 2026-12-21 held out. Every snapshot of a match and every match on a given calendar day belongs to one split. No random per-delivery split, no held-out tuning or scaler leakage.
- A regulation tie is kept as a tie even if a separate super over decides the match. Predictions exclude terminal snapshots; actual final score/result is rendered from score facts when play finishes.

## Evaluation (held-out historical snapshots, not fictional or live-match validation)

| Model | Test snapshots | Observed metric | Simple baseline |
|---|---:|---|---|
| Chase outcome (3 classes: win/loss/tie) | 35,340 | 84.36% accuracy; log loss 0.3466 | 57.07% majority baseline; log loss 0.7174 from training priors |
| Chase win reliability | 35,340 | Brier 0.1028, ECE (10 equal-width bins) 0.0317 | Lower is better; no claim of perfect calibration |
| First innings final score | 41,415 | MAE 19.29 runs; RMSE 27.39 runs | Smoothed current-pace extrapolation MAE 20.34; constant train mean remaining runs MAE 41.16 |
| Next complete over bucket | 37,820 | 49.04% accuracy; log loss 0.9782 | 43.80% majority baseline; log loss 1.0449 from training priors |

Chase three-way accuracy by game phase: 79.00% powerplay, 85.99% middle overs, 90.92% final five overs. Later states are easier; multiple observations from one match are correlated. The overall number is **snapshot accuracy, not match winner accuracy from before the toss**. Only 200 tie snapshots in the test set; tie estimates are relatively uncertain. The next-over classification is only modestly better than the majority baseline, and projected score only modestly beats the pace baseline. No guarantee of accuracy on a different competition, future match, or fictional simulator.

## Features and runtime semantics

- Features use only data known at the snapshot: balls bowled, score, wickets, smoothed current pace, target (chase only), runs required, remaining resources, phase and interactions. No player identities, eventual result, final score, toss, venue or hidden future simulator data in features.
- Train snapshots at innings start and each third legal delivery, only nonterminal; extras update runs but wides/no-balls do not advance legal ball count. Retired hurt is not a wicket. First innings regression target is remaining runs, clamped nonnegative in inference; rounded added runs yield a projected final total.
- Chase classifier predicts chasing team win, bowling team win and regulation tie separately. Probabilities sum to one. Exact finished outcomes override estimates (`estimateMethod: observed-result`). No chasing result is predicted in first innings.
- Over classifier labels 0–5, 6–10, or 11+ **total** runs (including extras) in a completed six-legal-ball over. Partial overs ending an innings are excluded. Thus probabilities are conditional on that over completing. Runtime only offers a prediction before any delivery (including illegal balls) of an eligible full over. `null` means unavailable, not zero probability.
- The models are lightweight entertainment/statistical tools. They are not betting advice or LLM-generated facts. There is domain shift between historical T20I and the fictional simulator. Recalibration against an authorized separate real test feed would be needed before real-world use.

## Offline reproducibility

Python 3.11/3.12+ with package versions recorded by the artifact. On your machine:

```bash
python -m venv .venv
source .venv/bin/activate       # Windows PowerShell: .venv\\Scripts\\Activate.ps1
pip install -r ml/requirements.txt
curl -L --fail https://cricsheet.org/downloads/t20s_json.zip -o /tmp/t20s_json.zip
sha256sum /tmp/t20s_json.zip     # compare to artifact provenance, archive updates over time
OPENBLAS_NUM_THREADS=1 OMP_NUM_THREADS=1 python ml/train.py --archive /tmp/t20s_json.zip
python -m unittest discover -s ml -p 'test_*.py'
npm test
```

The ZIP is read without extracting; train script outputs JSON numeric coefficients, scalers, dataset provenance, held-out metrics and reference numerical vectors only. If official archive is updated, resulting model and metrics will legitimately differ. Never commit raw archive or local virtual environment. `tests/ml.test.ts` verifies Python/TypeScript prediction parity at high precision, tie terminal cases, invalid input and next-over boundaries. Python extraction tests validate extras, retires, complete-over labels and future leakage behavior. Runtime `mlModelInfo()` exposes metadata but not raw records.
