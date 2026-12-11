# ML 56-Feature Mapping Specification (`xgboost_mdcc_48h_v1`)

**Source of Truth:** `ml/models/artifacts/bundles/xgboost_mdcc_48h_v1/preprocessing_config.json`, [lib/ml/featureCompatibility.js](file:///c:/Users/himan/OneDrive/Desktop/Fundora/lib/ml/featureCompatibility.js), [lib/ml/payloadMapper.js](file:///c:/Users/himan/OneDrive/Desktop/Fundora/lib/ml/payloadMapper.js)

---

## 1. Pre-Inference Data Sufficiency Gate

Before sending any payload to FastAPI, [payloadMapper.js](file:///c:/Users/himan/OneDrive/Desktop/Fundora/lib/ml/payloadMapper.js) and [featureCompatibility.js](file:///c:/Users/himan/OneDrive/Desktop/Fundora/lib/ml/featureCompatibility.js) enforce `InsufficientCampaignDataError`:
- Synthetic `₹10,000` default funding targets are strictly disabled for finite campaigns (`requireFiniteCampaign = true` / `public.campaigns` rows).
- Campaigns must have explicit `funding_goal > 0`, `title` (>= 3 chars), `description` (>= 10 chars), valid `start_at`, and valid `deadline_at > start_at` (>= 48 hours).

---

## 2. Complete 56-Feature Compatibility Matrix

### A. Campaign Metadata Features (16 Features)

| # | Feature Name | Fundora Source | Support Status | Notes |
|---|---|---|---|---|
| 1 | `goal` | `campaigns.funding_goal * fx_rate` | `fx_converted_or_direct` | USD native or INR->USD benchmark conversion. |
| 2 | `log_goal` | `ln(1 + converted_goal)` | `fx_converted_or_direct` | Derived in Python feature extractor from converted goal. |
| 3 | `launch_day` | `weekday(campaigns.start_at)` | `direct` | UTC day index `[0..6]`. |
| 4 | `launch_hour` | `hour(campaigns.start_at)` | `direct` | UTC hour `[0..23]`. |
| 5 | `is_weekend` | `launch_day in (5, 6)` | `direct` | Binary Saturday/Sunday indicator. |
| 6–11 | `cat_memorial`, `cat_medical`, `cat_animals`, `cat_emergency`, `cat_financial_emergency`, `cat_other` | `mapFundoraCategoryToMdcc(campaigns.category)` | `mapped` | Fundora NGO tags (e.g., Clean Water, Education, Environment) map deterministically onto `Other` or exact clinical/emergency MDCC buckets. |
| 12–16 | `country_us`, `country_ca`, `country_gb`, `country_au`, `country_other` | `mapFundoraCountryToMdcc(campaigns.country)` | `mapped_domain_shift` | Indian (`IN`) campaigns map onto `country_other` with an explicit geographic domain-shift disclosure. |

### B. Campaign Text Features (28 Features)

| # | Feature Name | Fundora Source | Support Status | Notes |
|---|---|---|---|---|
| 17–24 | `description_length`, `description_word_count`, `sentence_count`, `avg_word_length`, `readability_score`, `sentiment_pos_ratio`, `sentiment_neg_ratio`, `sentiment_polarity_net` | `title + description` | `direct` | Computed identically at training and FastAPI inference (`ml/features/`). |
| 25–44 | `tfidf_and`, `tfidf_the`, `tfidf_for`, `tfidf_help`, `tfidf_this`, `tfidf_you`, `tfidf_with`, `tfidf_was`, `tfidf_will`, `tfidf_that`, `tfidf_are`, `tfidf_have`, `tfidf_family`, `tfidf_all`, `tfidf_has`, `tfidf_can`, `tfidf_his`, `tfidf_our`, `tfidf_time`, `tfidf_thank` | Train-split fitted TF-IDF vocabulary & IDF weights (`20` terms) | `direct_train_idf` | Bundled strictly inside `xgboost_mdcc_48h_v1/tfidf_vectorizer.joblib` (isolated from legacy RF artifacts). |

### C. Early First-48-Hour Behaviour Features (9 Features)

| # | Feature Name | Fundora Source | Support Status | Notes |
|---|---|---|---|---|
| 45 | `donations_first_24h_count` | Count of deduped verified net `payments` with `0 <= t <= 86400s` | `direct` | Uses authoritative `event_occurred_at || created_at`. |
| 46 | `donations_first_24h_amount` | Sum of FX-converted net amounts in `[0, 86400s]` | `fx_converted_or_direct` | Excludes mocks, failed/pending, and post-24h payments. |
| 47 | `donations_first_48h_count` | Count of deduped verified net `payments` with `0 <= t <= 172800s` | `direct` | Zero count indicates verified 0 transactions when donor payments exist as 0. |
| 48 | `donations_first_48h_amount` | Sum of FX-converted net amounts in `[0, 172800s]` | `fx_converted_or_direct` | Post-48h refunds preserve pre-cutoff 48h donation history. |
| 49 | `early_donation_velocity` | `donations_first_48h_amount / 48` | `fx_converted_or_direct` | USD/hour within the initial 48-hour window. |
| 50 | `early_comment_count` | Not collected in Fundora schema | `unsupported_not_collected` | Explicitly flagged in `feature_snapshot.unsupported_features`. |
| 51 | `early_comment_density` | Not collected in Fundora schema | `unsupported_not_collected` | Passed empty (`updates: [], comments: []`), never synthesized. |
| 52 | `early_update_count` | Not collected in Fundora schema | `unsupported_not_collected` | Explicitly distinguished from observed zero payments. |
| 53 | `early_update_frequency` | Not collected in Fundora schema | `unsupported_not_collected` | Documented as structural domain-feature limitation. |

### D. Image Metadata Features (3 Features)

| # | Feature Name | Fundora Source | Support Status | Notes |
|---|---|---|---|---|
| 54 | `has_cover_photo` | `Boolean(campaigns.image_url?.trim())` | `direct` | Verified 0/1 indicator. |
| 55 | `num_body_photos` | `campaigns.num_body_photos` | `direct_optional` | Non-negative integer count supplied at campaign creation. |
| 56 | `total_photo_count` | `has_cover_photo + num_body_photos` | `direct_optional` | Combined visual asset indicator. |

**Total:** `16 + 28 + 9 + 3 = 56` features (`52` mapped/direct, `4` explicitly flagged `unsupported_not_collected`).
