//! eDrawings files (.easm, .eprt, .edrw) through the open-source edrawings-core reader.
//! Returns bodies (local coordinates) and placed instances for the viewer.

use base64::Engine;
use serde::Serialize;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EdBody {
    pub name: Option<String>,
    pub positions: Vec<f32>,
    pub normals: Vec<f32>,
    pub indices: Vec<u32>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EdInstance {
    pub matrix: [f64; 16],
    pub body: u32,
    pub color: [u8; 4],
    pub name: String,
    pub path: String,
    pub visible: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EdResult {
    pub model_name: Option<String>,
    pub writer: Option<String>,
    pub mm_per_unit: Option<f64>,
    pub configuration: Option<String>,
    pub estimated: bool,
    pub bodies: Vec<EdBody>,
    pub instances: Vec<EdInstance>,
    pub preview: Option<String>,
    pub preview_type: Option<String>,
    pub notes: Vec<String>,
}

pub fn read(data: &[u8], filename: &str) -> Result<EdResult, String> {
    let opts = edrawings_core::ReadOptions { filename: Some(filename.to_string()), ..Default::default() };
    let doc = edrawings_core::read_bytes(data, &opts).map_err(|e| e.to_string())?;
    let display = doc
        .read_display(None, &edrawings_core::DisplayOptions { include_hidden: true, ..Default::default() })
        .map_err(|e| e.to_string())?;
    let summary = display.summary();
    let mut bodies = Vec::new();
    for (i, b) in summary.bodies.iter().enumerate() {
        let buf = display.body(i).map_err(|e| e.to_string())?;
        bodies.push(EdBody {
            name: b.name.clone(),
            positions: buf.positions.iter().flatten().copied().collect(),
            normals: buf.normals.iter().flatten().copied().collect(),
            indices: buf.triangles.iter().flatten().copied().collect(),
        });
    }
    let inst = display.instances();
    let mut instances = Vec::new();
    for k in 0..inst.matrices.len() {
        let name = inst.names.get(k).and_then(|&n| summary.names.get(n as usize)).cloned().unwrap_or_default();
        let path = inst.component_paths.get(k).and_then(|&n| summary.component_paths.get(n as usize)).cloned().unwrap_or_default();
        instances.push(EdInstance {
            matrix: inst.matrices[k],
            body: inst.bodies.get(k).copied().unwrap_or(0),
            color: inst.colors.get(k).copied().unwrap_or([200, 205, 212, 255]),
            name,
            path,
            visible: inst.visibility.get(k).copied().unwrap_or(1) != 0,
        });
    }
    let (preview, preview_type) = match display.preview() {
        Some((bytes, mime)) => (Some(base64::engine::general_purpose::STANDARD.encode(bytes)), Some(mime.to_string())),
        None => (None, None),
    };
    let notes = summary
        .diagnostics
        .iter()
        .filter(|d| d.severity != "info")
        .take(5)
        .map(|d| d.message.clone())
        .collect();
    Ok(EdResult {
        model_name: summary.document.model_name.clone(),
        writer: summary.document.writer.clone(),
        mm_per_unit: summary.document.model_units,
        configuration: None,
        estimated: true,
        bodies,
        instances,
        preview,
        preview_type,
        notes,
    })
}
