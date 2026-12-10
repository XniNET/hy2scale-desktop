// Quality / aggregate tuning of an exit group (core/policy Quality).
export interface QualityTuning {
  bad_ratio?: number;
  bad_extra_ms?: number;
  loss_live?: number;
  loss_new?: number;
  stuck_ms?: number;
  baseline_min?: number;
  up_s?: number;
  stuck_up_s?: number;
  max_up_s?: number;
  standby?: number;
  /** aggregate: bulk share of the lowest-latency path (% of its peak; absent = automatic) */
  interactive_share?: number;
  /** aggregate: near paths first, far ones after this many seconds saturated (absent/0 = off) */
  far_after_s?: number;
}
