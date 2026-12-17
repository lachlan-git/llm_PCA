# Model Atlas — LLM PCA

A small, static model comparison page. It plots models in principal-component space so similar benchmark profiles sit near each other, and offers a second view that includes API price.

**PCA** (principal component analysis) is the conventional name for this view. PCA is commonly computed with an SVD; this lightweight browser implementation uses the mathematically equivalent eigenvectors of the standardized feature covariance matrix. The page plots PC1 vs PC2 and reports PC1–PC3 scores when inspecting a model.

## Run locally

```sh
python3 -m pip install -r requirements.txt
python3 scripts/build_data.py
python3 -m http.server 8000
```

Open <http://localhost:8000>. The page is plain HTML, CSS, and JavaScript; there is no build step or runtime server dependency.

## Publish

1. Push this repository to the `main` branch on GitHub.
2. In **Settings → Pages**, choose **GitHub Actions** as the source.
3. Run **Refresh model data** once from the Actions tab. It also runs daily at 06:23 UTC.

The refresh action writes `data/models.json` and commits it when there is a change. The Pages action publishes the static site on each push.

## Method

- **Measured data:** current overall snapshots from the public Arena leaderboard dataset: style-controlled text, vision, search and document boards, WebDev / Code Arena, and the Agent Arena aggregate where available. Arena is human preference and task-outcome data, not a standardized academic benchmark suite.
- **Price:** exact or very close model-name matches to OpenRouter’s public model catalogue. Prices are provider-listed USD per million input/output tokens. A missing match remains missing; the UI does not silently assign a sibling model’s price.
- **Preprocessing:** each benchmark column is standardized across the currently included models (z-score). Higher scores are treated as better. In the cost view, the geometric mean of input/output price is transformed to negative log10, so higher means cheaper, and standardized together with the benchmark columns.
- **PCA:** eigenvectors of the standardized feature covariance matrix. PC axes can change as new data is added. The sign of PC1 is oriented toward higher average measured performance. Cost does not mathematically guarantee that PC1 or PC2 means “value”; inspect the reported loadings and the underlying price.
- **Missing benchmark scores:** initialize missing standardized values at the column mean, repeatedly fit a rank-at-most-three PCA model, and blend low-rank reconstruction into missing cells until convergence. Measured values are never overwritten. Estimated values are marked `≈` in the detail view. This is a visualization aid, not a measured result or confidence interval.
- **Old / weak:** dimmed points are older than 18 months according to provider catalogue creation dates (when available), or in the bottom third of the current projected performance map. These are visual cues, not exclusions.

The source dataset is licensed CC BY 4.0. The site should retain its attribution when reused. Snapshot timing depends on upstream publication; a new release is not benchmarked until an upstream board lists it. Price availability and name matching are imperfect. No user account, API key, or analytics are used by the page.

## Data sources

- [Arena leaderboard dataset](https://huggingface.co/datasets/lmarena-ai/leaderboard-dataset) — historical/current Arena snapshots, CC BY 4.0.
- [OpenRouter models](https://openrouter.ai/models) — provider API model catalogue and listed prices.
