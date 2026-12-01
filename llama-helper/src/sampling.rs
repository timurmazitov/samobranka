//! Sampling configuration and the sampler-chain plan.
//!
//! [`SamplingConfig`] is the serde-facing config with the historic defaults
//! and clamps (unchanged from the llama-cpp-2 sidecar). [`sampling_plan`]
//! derives which samplers the generation loop chains, in order — the same
//! composition the old sidecar built: penalties (when active) → top_k →
//! top_p → temp → dist(seed), or greedy (optionally after penalties) when
//! temperature <= 0.

/// Sampling parameters of one generate request, after defaults and clamps.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct SamplingConfig {
    pub temperature: f32,
    pub top_k: i32,
    pub top_p: f32,
    pub presence_penalty: f32,
    pub frequency_penalty: f32,
    pub repeat_penalty: f32,
    pub penalty_last_n: i32,
}

impl SamplingConfig {
    pub fn from_request(
        temperature: Option<f32>,
        top_k: Option<i32>,
        top_p: Option<f32>,
        presence_penalty: Option<f32>,
        frequency_penalty: Option<f32>,
        repeat_penalty: Option<f32>,
        penalty_last_n: Option<i32>,
    ) -> Self {
        let temperature = temperature.unwrap_or(1.0);
        let temperature = if temperature.is_finite() {
            temperature.max(0.0)
        } else {
            0.0
        };
        let top_k = top_k.unwrap_or(64).max(1);
        let top_p = top_p.unwrap_or(0.95);
        let top_p = if top_p.is_finite() && top_p > 0.0 && top_p <= 1.0 {
            top_p
        } else {
            1.0
        };
        let presence_penalty = presence_penalty.unwrap_or(0.0);
        let presence_penalty = if presence_penalty.is_finite() {
            presence_penalty.max(0.0)
        } else {
            0.0
        };
        let frequency_penalty = frequency_penalty.unwrap_or(0.0);
        let frequency_penalty = if frequency_penalty.is_finite() {
            frequency_penalty.max(0.0)
        } else {
            0.0
        };
        let repeat_penalty = repeat_penalty.unwrap_or(1.0);
        let repeat_penalty = if repeat_penalty.is_finite() && repeat_penalty > 0.0 {
            repeat_penalty
        } else {
            1.0
        };
        let penalty_last_n = penalty_last_n.unwrap_or(0).max(0);

        Self {
            temperature,
            top_k,
            top_p,
            presence_penalty,
            frequency_penalty,
            repeat_penalty,
            penalty_last_n,
        }
    }

    pub fn uses_penalties(&self) -> bool {
        self.penalty_last_n > 0
            && (self.presence_penalty > 0.0
                || self.frequency_penalty > 0.0
                || (self.repeat_penalty - 1.0).abs() > f32::EPSILON)
    }
}

/// Penalty-sampler parameters, in the order the v1.1.0 C API takes them
/// (after `n_vocab`): last_n, repeat, freq, present.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct PenaltyPlan {
    pub last_n: i32,
    pub repeat: f32,
    pub frequency: f32,
    pub presence: f32,
}

/// The sampler chain for one generation, in chain order.
#[derive(Debug, Clone, Copy, PartialEq)]
pub enum SamplingPlan {
    /// temperature <= 0: greedy decoding, optionally preceded by penalties.
    Greedy { penalties: Option<PenaltyPlan> },
    /// temperature > 0: penalties? → top_k → top_p → temp → dist(seed).
    Sampled {
        penalties: Option<PenaltyPlan>,
        top_k: i32,
        top_p: f32,
        temperature: f32,
    },
}

/// Derives the chain composition from the config. Pure; the engine maps the
/// plan to `llama_sampler_*` calls.
pub fn sampling_plan(config: &SamplingConfig) -> SamplingPlan {
    let penalties = config.uses_penalties().then_some(PenaltyPlan {
        last_n: config.penalty_last_n,
        repeat: config.repeat_penalty,
        frequency: config.frequency_penalty,
        presence: config.presence_penalty,
    });
    if config.temperature <= 0.0 {
        SamplingPlan::Greedy { penalties }
    } else {
        SamplingPlan::Sampled {
            penalties,
            top_k: config.top_k,
            top_p: config.top_p,
            temperature: config.temperature,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn config(
        temperature: f32,
        presence: f32,
        frequency: f32,
        repeat: f32,
        last_n: i32,
    ) -> SamplingConfig {
        SamplingConfig::from_request(
            Some(temperature),
            Some(20),
            Some(0.8),
            Some(presence),
            Some(frequency),
            Some(repeat),
            Some(last_n),
        )
    }

    #[test]
    fn greedy_without_penalties_when_temperature_is_zero() {
        let plan = sampling_plan(&config(0.0, 0.0, 0.0, 1.0, 0));
        assert_eq!(plan, SamplingPlan::Greedy { penalties: None });
    }

    #[test]
    fn greedy_with_penalties_when_configured() {
        let plan = sampling_plan(&config(0.0, 0.3, 0.0, 1.05, 256));
        assert_eq!(
            plan,
            SamplingPlan::Greedy {
                penalties: Some(PenaltyPlan {
                    last_n: 256,
                    repeat: 1.05,
                    frequency: 0.0,
                    presence: 0.3,
                }),
            }
        );
    }

    #[test]
    fn sampled_chain_without_penalties() {
        let plan = sampling_plan(&config(0.7, 0.0, 0.0, 1.0, 0));
        assert_eq!(
            plan,
            SamplingPlan::Sampled {
                penalties: None,
                top_k: 20,
                top_p: 0.8,
                temperature: 0.7,
            }
        );
    }

    #[test]
    fn sampled_chain_with_penalties_first() {
        // Qwen preset: penalties must lead the chain, then top_k/top_p/temp.
        let plan = sampling_plan(&config(0.5, 0.3, 0.0, 1.05, 256));
        assert_eq!(
            plan,
            SamplingPlan::Sampled {
                penalties: Some(PenaltyPlan {
                    last_n: 256,
                    repeat: 1.05,
                    frequency: 0.0,
                    presence: 0.3,
                }),
                top_k: 20,
                top_p: 0.8,
                temperature: 0.5,
            }
        );
    }

    #[test]
    fn penalties_require_a_positive_window() {
        // last_n = 0 disables penalties even with non-default values.
        let plan = sampling_plan(&config(0.5, 0.3, 0.0, 1.05, 0));
        assert_eq!(
            plan,
            SamplingPlan::Sampled {
                penalties: None,
                top_k: 20,
                top_p: 0.8,
                temperature: 0.5,
            }
        );
    }
}
