# Model Atlas — LLM PCA

A small, static model comparison page. It plots models in principal-component space so similar benchmark profiles sit near each other, offers 2D and draggable 3D views, and includes a second view that adds API price.

**PCA** (principal component analysis) is the conventional name for this view. PCA is commonly computed with an SVD; this lightweight browser implementation uses the mathematically equivalent eigenvectors of the standardized feature covariance matrix. The map computes and exposes only PC1–PC3 for 2D and 3D views.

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

- **Measured data:** current overall snapshots from the public Arena dataset: Text, Text factuality, Vision, Search, Search factuality, Documents, Coding, and the Agent Arena aggregate plus its reliability, task outcome, tool efficiency/accuracy, steerability, and user feedback signals where available. Arena is human preference and task-outcome data, not a standardized academic benchmark suite.
- **Price:** exact or very close model-name matches to OpenRouter’s public model catalogue. Prices are provider-listed USD per million input/output tokens. A missing match remains missing; the UI does not silently assign a sibling model’s price.
- **Preprocessing:** before fitting PCA, exclude redundant benchmark columns that are exact affine copies across at least 10 co-measured models and at least 80% of the smaller column's measured coverage. Keep the earlier-listed benchmark; retain both original scores in model details and mark the excluded one. This snapshot's Agent Tool Use Index is a rescaled copy of Bash Reliability, so it is not counted twice. Models need at least four distinct measured benchmark scores after de-duplication. Remaining columns are standardized across models (z-score); higher scores are better. In the cost view, the geometric mean of input/output price is transformed to negative log10, so higher means cheaper, and standardized with the benchmark columns.
- **Spotlight:** representative DeepSeek V4/V3.2 models, the OpenAI Luna/Terra/Sol/Astra classes, Anthropic Sonnet/Opus/Fable, key current Gemini/Gemma lines, and the three strongest remaining lab representatives are colored. Other eligible models stay visible in very light grey; the toggle colors the full map.
- **PCA:** eigenvectors of the standardized feature covariance matrix. PC axes can change as new data is added. PC1 is oriented toward higher average measured performance. PC2 is sign-oriented so the top 10% of PC1 models has a positive median PC2 score, placing that frontier cohort in the upper-right on the default PC1 × PC2 map; individual models can still fall below it. PC3's sign is arbitrary. Cost does not mathematically guarantee that PC1 or PC2 means “value”; inspect the reported loadings and the underlying price.
- **Interpretations:** the drivers table shows the strongest signed loadings, the benchmark contrast on each side, and a practical model-selection hypothesis. All three computed components are shown with their cumulative variance. In the performance-only map, PC2 is tentatively read as grounded interpretation (PDF analysis and search factuality) versus operational reliability (shell/tool use and agent outcomes); PC3 is a mixed residual rather than a single skill. Search factuality has relatively few measured models. Style-controlled scores adjust for some response-formatting effects, but the data does not directly test aesthetics or retrieval. These are benchmark-score themes only; without model metadata PCA cannot identify parameter count or whether RL was used, and the practical reads are not workload-specific guarantees.
- **Missing benchmark scores:** initialize missing standardized values at the column mean, repeatedly fit a rank-at-most-three PCA model, and blend low-rank reconstruction into missing cells until convergence. Measured values are never overwritten. Estimated values are marked `≈` in the detail view. This is a visualization aid, not a measured result or confidence interval.

The source dataset is licensed CC BY 4.0. The site should retain its attribution when reused. Snapshot timing depends on upstream publication; a new release is not benchmarked until an upstream board lists it. Price availability and name matching are imperfect. No user account, API key, or analytics are used by the page.

## Data sources

- [Arena leaderboard dataset](https://huggingface.co/datasets/lmarena-ai/leaderboard-dataset) — historical/current Arena snapshots, CC BY 4.0.
- [OpenRouter models](https://openrouter.ai/models) — provider API model catalogue and listed prices.
