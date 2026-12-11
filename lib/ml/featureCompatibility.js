/**
 * Complete 56-Feature Source Compatibility Matrix & Pre-Inference Data Sufficiency Gate.
 * Grounded strictly against ml/models/artifacts/bundles/xgboost_mdcc_48h_v1/preprocessing_config.json.
 */

export const MDCC_TFIDF_VOCAB = [
  "and", "the", "for", "help", "this", "you", "with", "was", "will", "that",
  "are", "have", "family", "all", "has", "can", "his", "our", "time", "thank",
];

/**
 * Maps Fundora charity/campaign categories onto the 6 MDCC categories cleanly.
 */
const CATEGORY_TO_MDCC = {
  memorial: "Memorial",
  medical: "Medical",
  healthcare: "Medical",
  animals: "Animals",
  "animal welfare": "Animals",
  emergency: "Emergency",
  "emergency relief": "Emergency",
  disaster: "Emergency",
  "financial emergency": "Financial Emergency",
  "financial aid": "Financial Emergency",
  poverty: "Financial Emergency",
  education: "Other",
  environment: "Other",
  "clean water": "Other",
  housing: "Other",
  ocean: "Other",
  community: "Other",
  general: "Other",
  other: "Other",
};

export function mapFundoraCategoryToMdcc(category) {
  const key = String(category || "other").trim().toLowerCase();
  return CATEGORY_TO_MDCC[key] || "Other";
}

export const SUPPORTED_MDCC_COUNTRIES = new Set(["US", "CA", "GB", "AU"]);

export function mapFundoraCountryToMdcc(country) {
  const upper = String(country || "IN").trim().toUpperCase();
  if (SUPPORTED_MDCC_COUNTRIES.has(upper)) return upper;
  return "OTHER";
}

export const UNSUPPORTED_FUNDORA_FEATURES = [
  {
    feature: "early_comment_count",
    group: "Early Behaviour",
    status: "unsupported_not_collected",
    reason: "Fundora does not collect timestamped campaign supporter comments.",
  },
  {
    feature: "early_comment_density",
    group: "Early Behaviour",
    status: "unsupported_not_collected",
    reason: "Requires early_comment_count which is not collected on Fundora.",
  },
  {
    feature: "early_update_count",
    group: "Early Behaviour",
    status: "unsupported_not_collected",
    reason: "Fundora does not currently store creator campaign update logs within the 48h window.",
  },
  {
    feature: "early_update_frequency",
    group: "Early Behaviour",
    status: "unsupported_not_collected",
    reason: "Requires early_update_count which is not collected on Fundora.",
  },
];

/**
 * Full 56-feature catalog documenting source mapping & support status.
 */
export const FEATURE_COMPATIBILITY_MATRIX = [
  { feature: "goal", group: "Metadata", support: "fx_converted_or_direct", fundoraSource: "campaigns.funding_goal * fx_rate" },
  { feature: "log_goal", group: "Metadata", support: "fx_converted_or_direct", fundoraSource: "ln(1 + converted_goal)" },
  { feature: "launch_day", group: "Metadata", support: "direct", fundoraSource: "weekday(campaigns.start_at)" },
  { feature: "launch_hour", group: "Metadata", support: "direct", fundoraSource: "hour(campaigns.start_at)" },
  { feature: "is_weekend", group: "Metadata", support: "direct", fundoraSource: "launch_day in (5,6)" },
  { feature: "cat_memorial", group: "Metadata", support: "mapped", fundoraSource: "mapFundoraCategoryToMdcc(campaigns.category)" },
  { feature: "cat_medical", group: "Metadata", support: "mapped", fundoraSource: "mapFundoraCategoryToMdcc(campaigns.category)" },
  { feature: "cat_animals", group: "Metadata", support: "mapped", fundoraSource: "mapFundoraCategoryToMdcc(campaigns.category)" },
  { feature: "cat_emergency", group: "Metadata", support: "mapped", fundoraSource: "mapFundoraCategoryToMdcc(campaigns.category)" },
  { feature: "cat_financial_emergency", group: "Metadata", support: "mapped", fundoraSource: "mapFundoraCategoryToMdcc(campaigns.category)" },
  { feature: "cat_other", group: "Metadata", support: "mapped", fundoraSource: "mapFundoraCategoryToMdcc(campaigns.category)" },
  { feature: "country_us", group: "Metadata", support: "mapped_domain_shift", fundoraSource: "campaigns.country == 'US'" },
  { feature: "country_ca", group: "Metadata", support: "mapped_domain_shift", fundoraSource: "campaigns.country == 'CA'" },
  { feature: "country_gb", group: "Metadata", support: "mapped_domain_shift", fundoraSource: "campaigns.country == 'GB'" },
  { feature: "country_au", group: "Metadata", support: "mapped_domain_shift", fundoraSource: "campaigns.country == 'AU'" },
  { feature: "country_other", group: "Metadata", support: "mapped_domain_shift", fundoraSource: "IN -> OTHER domain shift" },
  { feature: "description_length", group: "Text", support: "direct", fundoraSource: "char_length(title + description)" },
  { feature: "description_word_count", group: "Text", support: "direct", fundoraSource: "word_count(title + description)" },
  { feature: "sentence_count", group: "Text", support: "direct", fundoraSource: "sentence_count(title + description)" },
  { feature: "avg_word_length", group: "Text", support: "direct", fundoraSource: "mean_token_len(title + description)" },
  { feature: "readability_score", group: "Text", support: "direct", fundoraSource: "ARI(title + description)" },
  { feature: "sentiment_pos_ratio", group: "Text", support: "direct", fundoraSource: "lexicon positive ratio" },
  { feature: "sentiment_neg_ratio", group: "Text", support: "direct", fundoraSource: "lexicon negative ratio" },
  { feature: "sentiment_polarity_net", group: "Text", support: "direct", fundoraSource: "pos_ratio - neg_ratio" },
  ...MDCC_TFIDF_VOCAB.map((term) => ({
    feature: `tfidf_${term}`,
    group: "Text",
    support: "direct_train_idf",
    fundoraSource: `Train-only TF-IDF('${term}') from title + description`,
  })),
  { feature: "donations_first_24h_count", group: "Early Behaviour", support: "direct", fundoraSource: "payments(campaign_id, 0..24h event_occurred_at)" },
  { feature: "donations_first_24h_amount", group: "Early Behaviour", support: "fx_converted_or_direct", fundoraSource: "SUM(net_amount * fx_rate) in 0..24h" },
  { feature: "donations_first_48h_count", group: "Early Behaviour", support: "direct", fundoraSource: "payments(campaign_id, 0..48h event_occurred_at)" },
  { feature: "donations_first_48h_amount", group: "Early Behaviour", support: "fx_converted_or_direct", fundoraSource: "SUM(net_amount * fx_rate) in 0..48h" },
  { feature: "early_donation_velocity", group: "Early Behaviour", support: "fx_converted_or_direct", fundoraSource: "donations_first_48h_amount / 48" },
  { feature: "early_comment_count", group: "Early Behaviour", support: "unsupported_not_collected", fundoraSource: "Not collected on Fundora (unavailable at schema)" },
  { feature: "early_comment_density", group: "Early Behaviour", support: "unsupported_not_collected", fundoraSource: "Not collected on Fundora (unavailable at schema)" },
  { feature: "early_update_count", group: "Early Behaviour", support: "unsupported_not_collected", fundoraSource: "Not collected on Fundora (unavailable at schema)" },
  { feature: "early_update_frequency", group: "Early Behaviour", support: "unsupported_not_collected", fundoraSource: "Not collected on Fundora (unavailable at schema)" },
  { feature: "has_cover_photo", group: "Image Metadata", support: "direct", fundoraSource: "boolean(campaigns.image_url)" },
  { feature: "num_body_photos", group: "Image Metadata", support: "direct_optional", fundoraSource: "campaigns.num_body_photos" },
  { feature: "total_photo_count", group: "Image Metadata", support: "direct_optional", fundoraSource: "has_cover_photo + num_body_photos" },
];

/**
 * Evaluates whether a finite-goal campaign has sufficient non-fabricated data to run inference.
 */
export function evaluateCampaignFeatureCompatibility(campaign, options = {}) {
  const { allowUnsupportedSocialFeatures = false } = options || {};
  if (!campaign || typeof campaign !== "object") {
    return {
      compatible: false,
      reasonCode: "insufficient_data",
      reason: "Campaign record is missing.",
      warnings: [],
    };
  }

  const title = String(campaign.title || campaign.name || "").trim();
  const description = String(campaign.description || "").trim();
  const goal = Number(campaign.funding_goal ?? campaign.goal);
  const startRaw = campaign.start_at || campaign.created_at;
  const deadlineRaw = campaign.deadline_at;

  if (title.length < 3 || description.length < 10) {
    return {
      compatible: false,
      reasonCode: "insufficient_data",
      reason: "Campaign requires at least a 3-character title and 10-character description for text features.",
      warnings: [],
    };
  }

  if (!Number.isFinite(goal) || goal <= 0) {
    return {
      compatible: false,
      reasonCode: "insufficient_data",
      reason: "Campaign must have an explicit positive funding_goal; synthetic fallback goals are prohibited.",
      warnings: [],
    };
  }

  if (!startRaw || isNaN(new Date(startRaw).getTime())) {
    return {
      compatible: false,
      reasonCode: "insufficient_data",
      reason: "Campaign is missing a valid start_at timestamp.",
      warnings: [],
    };
  }

  if (!campaign.is_research_fixture) {
    if (!deadlineRaw || isNaN(new Date(deadlineRaw).getTime())) {
      return {
        compatible: false,
        reasonCode: "insufficient_data",
        reason: "Finite-goal campaign is missing a valid deadline_at timestamp.",
        warnings: [],
      };
    }
    if (new Date(deadlineRaw).getTime() <= new Date(startRaw).getTime()) {
      return {
        compatible: false,
        reasonCode: "insufficient_data",
        reason: "Campaign deadline_at must be strictly after start_at.",
        warnings: [],
      };
    }

    const hasExplicitSocialTelemetry =
      Array.isArray(campaign.comments) && Array.isArray(campaign.updates);
    if (!hasExplicitSocialTelemetry && !allowUnsupportedSocialFeatures) {
      return {
        compatible: false,
        reasonCode: "insufficient_data",
        reason:
          "Fundora does not collect 48h supporter comments or creator update logs (4 unsupported GoFundMe features). Live non-fixture inference is withheld so missing social signals are not fed as observed zeros; use a labeled research fixture for benchmark demonstrations.",
        unsupportedFeatures: UNSUPPORTED_FUNDORA_FEATURES,
        warnings: [],
      };
    }
  }

  const warnings = [
    "4 MDCC social engagement features (early_comment_count, early_comment_density, early_update_count, early_update_frequency) are not collected by Fundora and pass schema zero-fill with explicit provenance disclosure.",
  ];

  const mappedCat = mapFundoraCategoryToMdcc(campaign.category);
  if (mappedCat === "Other" && String(campaign.category || "").toLowerCase() !== "other") {
    warnings.push(`Fundora category '${campaign.category}' mapped to MDCC taxonomy 'Other'.`);
  }

  const mappedCountry = mapFundoraCountryToMdcc(campaign.country);
  if (mappedCountry === "OTHER") {
    warnings.push(`Country '${campaign.country || "IN"}' mapped to MDCC bucket 'OTHER' (training set was 98.04% US).`);
  }

  if (!campaign.image_url || !String(campaign.image_url).trim()) {
    warnings.push("Campaign lacks a cover image URL (has_cover_photo = 0).");
  }

  return {
    compatible: true,
    reasonCode: null,
    reason: "Compatible under Objective 6 finite-goal feature matrix (52/56 direct/mapped features, 4 schema-documented unavailable social signals).",
    mappedCategory: mappedCat,
    mappedCountry,
    unsupportedFeatures: UNSUPPORTED_FUNDORA_FEATURES,
    warnings,
  };
}
