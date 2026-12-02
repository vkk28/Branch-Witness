use wasm_bindgen::prelude::*;

/// Convert an XLSForm workbook (.xlsx/.xls/.ods) in memory to ODK XForm XML.
#[wasm_bindgen]
pub fn convert_xlsform_bytes(bytes: &[u8], fallback_name: &str) -> Result<String, JsValue> {
    let workbook = rxform::xls::read_workbook_from_bytes(bytes)
        .map_err(|e| JsValue::from_str(&e.to_string()))?;
    rxform::convert_workbook(&workbook, fallback_name)
        .map_err(|e| JsValue::from_str(&e.to_string()))
}

#[wasm_bindgen]
pub fn rxform_version() -> String {
    "0.1.5-patched-06a3d46f-section-required".to_string()
}
