use std::collections::BTreeMap;
use serde::{Deserialize, Serialize};
use wasm_bindgen::prelude::*;

#[derive(Serialize)]
struct OutcomeDto {
    calculated: BTreeMap<String, String>,
    relevant: BTreeMap<String, bool>,
    missing: Vec<String>,
    invalid: Vec<(String, String)>,
    failed: Vec<(String, String)>,
    repeats: BTreeMap<String, usize>,
}

#[derive(Deserialize)]
struct ReplayStep {
    label: Option<String>,
    sets: BTreeMap<String, String>,
}

#[derive(Serialize)]
struct ReplayStepResult {
    step_index: usize,
    label: String,
    values: BTreeMap<String, String>,
    relevant: BTreeMap<String, bool>,
    calculated: BTreeMap<String, String>,
    failed_count: usize,
}

#[wasm_bindgen]
pub struct RxEvalSession {
    session: rxeval::Session,
}

#[wasm_bindgen]
impl RxEvalSession {
    #[wasm_bindgen(constructor)]
    pub fn new(xform_xml: &str, today: Option<String>, now: Option<String>) -> Result<RxEvalSession, JsValue> {
        let clock = rxeval::Clock {
            today: today.unwrap_or_else(|| "2026-01-15".to_string()),
            now: now.unwrap_or_else(|| "2026-01-15T12:00:00.000Z".to_string()),
        };
        let session = rxeval::Session::new(xform_xml, clock)
            .map_err(|e| JsValue::from_str(&e))?;
        Ok(RxEvalSession { session })
    }

    pub fn set_value(&mut self, path: &str, value: &str) -> Result<(), JsValue> {
        self.session
            .set(path, value)
            .map_err(|e| JsValue::from_str(&e))
    }

    pub fn get_value(&self, path: &str) -> String {
        self.session.get(path)
    }

    pub fn recompute_json(&mut self) -> Result<String, JsValue> {
        let out = self.session.recompute();
        let dto = OutcomeDto {
            calculated: out.calculated,
            relevant: out.relevant,
            missing: out.missing,
            invalid: out.invalid,
            failed: out.failed,
            repeats: out.repeats,
        };
        serde_json::to_string(&dto).map_err(|e| JsValue::from_str(&e.to_string()))
    }
}

/// Replay a sequence of edit steps in a fresh rxeval Session and return JSON outcomes
/// for the requested watched paths (or all relevant paths when watch_paths_json is empty).
#[wasm_bindgen]
pub fn replay_sequence_json(
    xform_xml: &str,
    steps_json: &str,
    watch_paths_json: &str,
) -> Result<String, JsValue> {
    let steps: Vec<ReplayStep> =
        serde_json::from_str(steps_json).map_err(|e| JsValue::from_str(&e.to_string()))?;
    let watch_paths: Vec<String> = if watch_paths_json.trim().is_empty() {
        Vec::new()
    } else {
        serde_json::from_str(watch_paths_json).map_err(|e| JsValue::from_str(&e.to_string()))?
    };

    let clock = rxeval::Clock {
        today: "2026-01-15".to_string(),
        now: "2026-01-15T12:00:00.000Z".to_string(),
    };
    let mut session =
        rxeval::Session::new(xform_xml, clock).map_err(|e| JsValue::from_str(&e))?;

    let mut results = Vec::with_capacity(steps.len());
    for (idx, step) in steps.into_iter().enumerate() {
        for (path, val) in &step.sets {
            session.set(path, val).map_err(|e| JsValue::from_str(&e))?;
        }
        let outcome = session.recompute();
        let mut values = BTreeMap::new();
        let relevant = if watch_paths.is_empty() {
            for k in outcome.relevant.keys() {
                values.insert(k.clone(), session.get(k));
            }
            outcome.relevant
        } else {
            let mut filtered = BTreeMap::new();
            for p in &watch_paths {
                values.insert(p.clone(), session.get(p));
                if let Some(&rel) = outcome.relevant.get(p) {
                    filtered.insert(p.clone(), rel);
                } else {
                    filtered.insert(p.clone(), true);
                }
            }
            filtered
        };
        results.push(ReplayStepResult {
            step_index: idx,
            label: step.label.unwrap_or_else(|| format!("Step {}", idx + 1)),
            values,
            relevant,
            calculated: outcome.calculated,
            failed_count: outcome.failed.len(),
        });
    }

    serde_json::to_string(&results).map_err(|e| JsValue::from_str(&e.to_string()))
}

#[wasm_bindgen]
pub fn rxeval_version() -> String {
    "0.1.2-a1a6ffa3-regex".to_string()
}
