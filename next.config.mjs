import path from "node:path";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

/** @type {import('next').NextConfig} */
const nextConfig = {
  turbopack: {
    root: __dirname,
  },
  outputFileTracingIncludes: {
    "/admin/assessments": [
      "./ml/research_outputs/objective4/*.json",
      "./ml/research_outputs/objective5/*.json",
    ],
    "/api/admin/assessments/research-figure/[name]": [
      "./ml/research_outputs/objective4/figures/*.png",
      "./ml/research_outputs/objective5/figures/*.png",
    ],
  },
  outputFileTracingExcludes: {
    "*": [
      "./ml/data/**",
      "./ml/models/**",
      "./ml/experiments/**",
      "./ml/research_outputs/objective4/candidate_models/**",
    ],
  },
};

export default nextConfig;
