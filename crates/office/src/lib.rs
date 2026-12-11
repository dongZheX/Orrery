pub mod export;
pub mod svg_pptx;
pub use export::{
    export_presentation, export_presentation_html, export_presentation_markdown,
    export_presentation_pptx, render_html_to_pdf, PresentationExportFormat,
};
pub use svg_pptx::write_pptx_from_svgs;

use calamine::{open_workbook_auto, Data, Reader};
use cr_core::{CoreError, Result, ToolDefinition};
use quick_xml::events::Event;
use rust_xlsxwriter::{Format, Workbook};
use serde::{Deserialize, Serialize};
use serde_json::json;
use std::fs::{self, File};
use std::io::{Read, Write};
use std::path::Path;
use zip::write::SimpleFileOptions;
use zip::{ZipArchive, ZipWriter};

// ==================== WORD (.docx) ====================

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum DocBlock {
    Heading { level: u8, text: String },
    Paragraph { text: String },
    BulletList { items: Vec<String> },
    Table { headers: Vec<String>, rows: Vec<Vec<String>> },
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DocxModel {
    pub title: String,
    #[serde(default)]
    pub subtitle: Option<String>,
    pub blocks: Vec<DocBlock>,
}

fn xml_escape(s: &str) -> String {
    s.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
        .replace('\'', "&apos;")
}

fn normalize_srgb_hex(raw: &str, fallback: &str) -> String {
    let hex = raw.trim().trim_start_matches('#');
    if hex.len() == 6 && hex.chars().all(|c| c.is_ascii_hexdigit()) {
        return hex.to_uppercase();
    }
    if hex.len() == 3 && hex.chars().all(|c| c.is_ascii_hexdigit()) {
        let mut out = String::with_capacity(6);
        for c in hex.chars() {
            out.push(c);
            out.push(c);
        }
        return out.to_uppercase();
    }
    fallback.to_string()
}

fn slide_index_from_name(name: &str) -> u32 {
    name.strip_prefix("ppt/slides/slide")
        .and_then(|s| s.strip_suffix(".xml"))
        .and_then(|num| num.parse::<u32>().ok())
        .unwrap_or(u32::MAX)
}

pub fn write_docx(path: impl AsRef<Path>, doc: &DocxModel) -> Result<()> {
    let path = path.as_ref();
    if let Some(parent) = path.parent()
        && !parent.as_os_str().is_empty()
    {
        fs::create_dir_all(parent)?;
    }
    let file = File::create(path)?;
    let mut zip = ZipWriter::new(file);
    let opts = SimpleFileOptions::default().compression_method(zip::CompressionMethod::Deflated);

    let content_types = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
</Types>"#;

    let rels = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
</Relationships>"#;

    let mut body_xml = String::new();
    // Title
    body_xml.push_str(&format!(
        r#"<w:p><w:pPr><w:spacing w:after="160"/></w:pPr><w:r><w:rPr><w:b/><w:sz w:val="44"/><w:color w:val="1F1E1D"/></w:rPr><w:t>{}</w:t></w:r></w:p>"#,
        xml_escape(&doc.title)
    ));
    if let Some(sub) = &doc.subtitle
        && !sub.is_empty()
    {
        body_xml.push_str(&format!(
            r#"<w:p><w:pPr><w:spacing w:after="240"/></w:pPr><w:r><w:rPr><w:sz w:val="24"/><w:color w:val="6B6A65"/></w:rPr><w:t>{}</w:t></w:r></w:p>"#,
            xml_escape(sub)
        ));
    }

    for block in &doc.blocks {
        match block {
            DocBlock::Heading { level, text } => {
                let sz = match level {
                    1 => 34,
                    2 => 28,
                    _ => 24,
                };
                body_xml.push_str(&format!(
                    r#"<w:p><w:pPr><w:spacing w:before="220" w:after="100"/></w:pPr><w:r><w:rPr><w:b/><w:sz w:val="{sz}"/></w:rPr><w:t>{}</w:t></w:r></w:p>"#,
                    xml_escape(text)
                ));
            }
            DocBlock::Paragraph { text } => {
                body_xml.push_str(&format!(
                    r#"<w:p><w:pPr><w:spacing w:after="140"/></w:pPr><w:r><w:rPr><w:sz w:val="22"/></w:rPr><w:t xml:space="preserve">{}</w:t></w:r></w:p>"#,
                    xml_escape(text)
                ));
            }
            DocBlock::BulletList { items } => {
                for item in items {
                    body_xml.push_str(&format!(
                        r#"<w:p><w:pPr><w:ind w:left="420"/><w:spacing w:after="80"/></w:pPr><w:r><w:rPr><w:sz w:val="22"/></w:rPr><w:t xml:space="preserve">•  {}</w:t></w:r></w:p>"#,
                        xml_escape(item)
                    ));
                }
            }
            DocBlock::Table { headers, rows } => {
                body_xml.push_str(
                    r#"<w:tbl><w:tblPr><w:tblBorders><w:top w:val="single" w:sz="4" w:color="D1CFC7"/><w:bottom w:val="single" w:sz="4" w:color="D1CFC7"/><w:insideH w:val="single" w:sz="4" w:color="E5E3DC"/></w:tblBorders></w:tblPr>"#,
                );
                if !headers.is_empty() {
                    body_xml.push_str("<w:tr>");
                    for h in headers {
                        body_xml.push_str(&format!(
                            r#"<w:tc><w:tcPr><w:shd w:val="clear" w:fill="F4F2EC"/></w:tcPr><w:p><w:r><w:rPr><w:b/><w:sz w:val="20"/></w:rPr><w:t>{}</w:t></w:r></w:p></w:tc>"#,
                            xml_escape(h)
                        ));
                    }
                    body_xml.push_str("</w:tr>");
                }
                for row in rows {
                    body_xml.push_str("<w:tr>");
                    for cell in row {
                        body_xml.push_str(&format!(
                            r#"<w:tc><w:p><w:r><w:rPr><w:sz w:val="20"/></w:rPr><w:t>{}</w:t></w:r></w:p></w:tc>"#,
                            xml_escape(cell)
                        ));
                    }
                    body_xml.push_str("</w:tr>");
                }
                body_xml.push_str("</w:tbl>");
            }
        }
    }

    let document_xml = format!(
        r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body>
    {body_xml}
    <w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440"/></w:sectPr>
  </w:body>
</w:document>"#
    );

    zip.start_file("[Content_Types].xml", opts)
        .map_err(|e| CoreError::Tool(e.to_string()))?;
    zip.write_all(content_types.as_bytes())?;

    zip.start_file("_rels/.rels", opts)
        .map_err(|e| CoreError::Tool(e.to_string()))?;
    zip.write_all(rels.as_bytes())?;

    zip.start_file("word/document.xml", opts)
        .map_err(|e| CoreError::Tool(e.to_string()))?;
    zip.write_all(document_xml.as_bytes())?;

    zip.finish().map_err(|e| CoreError::Tool(e.to_string()))?;
    Ok(())
}

pub fn read_docx(path: impl AsRef<Path>) -> Result<DocxModel> {
    let path = path.as_ref();
    let file = File::open(path)?;
    let mut archive = ZipArchive::new(file).map_err(|e| CoreError::Tool(e.to_string()))?;
    let mut doc_entry = archive
        .by_name("word/document.xml")
        .map_err(|e| CoreError::Tool(format!("missing word/document.xml: {e}")))?;
    let mut xml = String::new();
    doc_entry.read_to_string(&mut xml)?;

    let mut reader = quick_xml::Reader::from_str(&xml);
    let mut paragraphs = Vec::new();
    let mut current_para = String::new();
    let mut in_text = false;

    loop {
        match reader.read_event() {
            Ok(Event::Start(e)) => {
                if e.local_name().as_ref() == b"t" {
                    in_text = true;
                }
            }
            Ok(Event::Text(t)) if in_text => {
                current_para.push_str(&t.unescape().unwrap_or_default());
            }
            Ok(Event::CData(c)) if in_text => {
                current_para.push_str(&String::from_utf8_lossy(c.as_ref()));
            }
            Ok(Event::End(e)) => match e.local_name().as_ref() {
                b"t" => in_text = false,
                b"p" => {
                    let trimmed = current_para.trim().to_string();
                    if !trimmed.is_empty() {
                        paragraphs.push(trimmed);
                    }
                    current_para.clear();
                }
                _ => {}
            },
            Ok(Event::Eof) | Err(_) => break,
            _ => {}
        }
    }

    let title = paragraphs
        .first()
        .cloned()
        .unwrap_or_else(|| {
            path.file_stem()
                .and_then(|s| s.to_str())
                .unwrap_or("Document")
                .to_string()
        });

    let blocks = paragraphs
        .into_iter()
        .skip(1)
        .map(|text| DocBlock::Paragraph { text })
        .collect();

    Ok(DocxModel {
        title,
        subtitle: None,
        blocks,
    })
}

// ==================== EXCEL (.xlsx) ====================

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SheetModel {
    pub name: String,
    pub rows: Vec<Vec<String>>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct WorkbookModel {
    pub title: String,
    pub sheets: Vec<SheetModel>,
}

pub fn write_xlsx(path: impl AsRef<Path>, wb: &WorkbookModel) -> Result<()> {
    let path = path.as_ref();
    if let Some(parent) = path.parent()
        && !parent.as_os_str().is_empty()
    {
        fs::create_dir_all(parent)?;
    }

    let mut workbook = Workbook::new();
    let header_fmt = Format::new().set_bold().set_background_color(0xF4F2EC);

    if wb.sheets.is_empty() {
        let ws = workbook.add_worksheet();
        let _ = ws.set_name("Sheet1");
    }

    for (s_idx, sheet) in wb.sheets.iter().enumerate() {
        let ws = workbook.add_worksheet();
        let clean_name: String = sheet
            .name
            .chars()
            .filter(|c| !matches!(c, '[' | ']' | ':' | '*' | '?' | '/' | '\\'))
            .take(31)
            .collect();
        let fallback_name = format!("Sheet{}", s_idx + 1);
        let _ = ws.set_name(if clean_name.is_empty() {
            &fallback_name
        } else {
            &clean_name
        });

        for (r_idx, row) in sheet.rows.iter().enumerate() {
            for (c_idx, val) in row.iter().enumerate() {
                let r = r_idx as u32;
                let c = c_idx as u16;
                if r_idx == 0 {
                    ws.write_string_with_format(r, c, val, &header_fmt)
                        .map_err(|e| CoreError::Tool(e.to_string()))?;
                } else if let Some(formula) = val.strip_prefix('=')
                    && !formula.trim().is_empty()
                {
                    ws.write_formula(r, c, format!("={formula}").as_str())
                        .map_err(|e| CoreError::Tool(e.to_string()))?;
                } else if let Ok(num) = val.trim().parse::<f64>()
                    && num.is_finite()
                {
                    ws.write_number(r, c, num)
                        .map_err(|e| CoreError::Tool(e.to_string()))?;
                } else {
                    ws.write_string(r, c, val)
                        .map_err(|e| CoreError::Tool(e.to_string()))?;
                }
            }
        }
        ws.autofit();
    }

    workbook
        .save(path)
        .map_err(|e| CoreError::Tool(format!("save xlsx failed: {e}")))?;
    Ok(())
}

pub fn read_xlsx(path: impl AsRef<Path>) -> Result<WorkbookModel> {
    let path = path.as_ref();
    let mut excel =
        open_workbook_auto(path).map_err(|e| CoreError::Tool(format!("open xlsx failed: {e}")))?;
    let mut sheets = Vec::new();
    for name in excel.sheet_names().to_vec() {
        let range = excel.worksheet_range(&name).ok();
        let formulas = excel.worksheet_formula(&name).ok();

        let bounds = match (
            range.as_ref().and_then(|r| Some((r.start()?, r.end()?))),
            formulas.as_ref().and_then(|f| Some((f.start()?, f.end()?))),
        ) {
            (Some((rs, re)), Some((fs, fe))) => Some((
                (rs.0.min(fs.0), rs.1.min(fs.1)),
                (re.0.max(fe.0), re.1.max(fe.1)),
            )),
            (Some(rb), None) => Some(rb),
            (None, Some(fb)) => Some(fb),
            (None, None) => None,
        };

        let mut rows = Vec::new();
        if let Some(((min_r, min_c), (max_r, max_c))) = bounds {
            let end_r = max_r.min(min_r.saturating_add(499));
            let end_c = max_c.min(min_c.saturating_add(49));
            for r in min_r..=end_r {
                let mut vals = Vec::with_capacity((end_c - min_c + 1) as usize);
                for c in min_c..=end_c {
                    let formula_text = formulas
                        .as_ref()
                        .and_then(|fg| fg.get_value((r, c)))
                        .filter(|f| !f.is_empty())
                        .map(|f| {
                            if f.starts_with('=') {
                                f.clone()
                            } else {
                                format!("={f}")
                            }
                        });
                    let text = if let Some(f) = formula_text {
                        f
                    } else {
                        match range.as_ref().and_then(|rg| rg.get_value((r, c))) {
                            Some(Data::String(s)) => s.clone(),
                            Some(Data::Float(f)) => format!("{f}"),
                            Some(Data::Int(i)) => format!("{i}"),
                            Some(Data::Bool(b)) => format!("{b}"),
                            Some(Data::DateTime(dt)) => format!("{dt}"),
                            Some(Data::DateTimeIso(s) | Data::DurationIso(s)) => s.clone(),
                            Some(Data::Error(e)) => format!("#{e:?}"),
                            Some(Data::Empty) | None => String::new(),
                        }
                    };
                    vals.push(text);
                }
                rows.push(vals);
            }
        }
        sheets.push(SheetModel { name, rows });
    }
    let title = path
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("Workbook")
        .to_string();
    Ok(WorkbookModel { title, sheets })
}

// ==================== POWERPOINT (.pptx) ====================

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SlideModel {
    pub title: String,
    #[serde(default)]
    pub subtitle: Option<String>,
    #[serde(default)]
    pub bullets: Vec<String>,
    #[serde(default)]
    pub notes: Option<String>,
    /// Optional 1280x720 SVG source for live incremental PPTMaster rendering & layout inspection.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub svg: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SlideInspectionReport {
    pub slide_index: usize,
    pub title: String,
    pub has_svg: bool,
    pub element_count: usize,
    pub text_node_count: usize,
    pub warnings: Vec<String>,
    pub passed: bool,
    pub summary: String,
}

fn hex_to_rgb(hex: &str) -> Option<(u8, u8, u8)> {
    let clean = hex.trim().trim_start_matches('#');
    if clean.len() != 6 || !clean.bytes().all(|b| b.is_ascii_hexdigit()) {
        return None;
    }
    let r = u8::from_str_radix(&clean[0..2], 16).ok()?;
    let g = u8::from_str_radix(&clean[2..4], 16).ok()?;
    let b = u8::from_str_radix(&clean[4..6], 16).ok()?;
    Some((r, g, b))
}

fn srgb_channel_linear(c: u8) -> f64 {
    let s = c as f64 / 255.0;
    if s <= 0.03928 {
        s / 12.92
    } else {
        ((s + 0.055) / 1.055).powf(2.4)
    }
}

fn relative_luminance(r: u8, g: u8, b: u8) -> f64 {
    0.2126 * srgb_channel_linear(r)
        + 0.7152 * srgb_channel_linear(g)
        + 0.0722 * srgb_channel_linear(b)
}

fn contrast_ratio(fg_hex: &str, bg_hex: &str) -> Option<f64> {
    let (fr, fg, fb) = hex_to_rgb(fg_hex)?;
    let (br, bg, bb) = hex_to_rgb(bg_hex)?;
    let l1 = relative_luminance(fr, fg, fb);
    let l2 = relative_luminance(br, bg, bb);
    let (lighter, darker) = if l1 >= l2 { (l1, l2) } else { (l2, l1) };
    Some((lighter + 0.05) / (darker + 0.05))
}

fn estimate_text_width_px(text: &str, font_size: f64) -> f64 {
    text.chars()
        .map(|c| {
            if c >= '\u{2E80}' {
                font_size * 1.0
            } else if matches!(c, 'i' | 'l' | 'I' | '.' | ',' | ':' | ';' | '!' | '\'' | ' ') {
                font_size * 0.35
            } else {
                font_size * 0.56
            }
        })
        .sum()
}

fn count_words(text: &str) -> usize {
    let mut words = 0usize;
    for token in text.split_whitespace() {
        let cjk = token
            .chars()
            .filter(|c| ('\u{4E00}'..='\u{9FFF}').contains(c))
            .count();
        if cjk > 0 {
            words += cjk.div_ceil(2);
        } else {
            words += 1;
        }
    }
    words
}

fn truncate_snippet(s: &str, max_chars: usize) -> String {
    let mut out: String = s.chars().take(max_chars).collect();
    if s.chars().count() > max_chars {
        out.push_str("...");
    }
    out
}

/// Deterministically inspects a single slide's layout (SVG or structured) for bounds,
/// text overflow, text overlap, color contrast, and word density.
pub fn inspect_slide_layout(slide: &SlideModel) -> SlideInspectionReport {
    let svg_opt = slide.svg.as_deref().map(str::trim).filter(|s| !s.is_empty());

    if let Some(svg) = svg_opt {
        inspect_svg_slide(slide, svg)
    } else {
        inspect_structured_slide(slide)
    }
}

fn inspect_svg_slide(slide: &SlideModel, svg: &str) -> SlideInspectionReport {
    #[derive(Clone)]
    struct PaintedRect {
        x: f64,
        y: f64,
        w: f64,
        h: f64,
        fill_hex: String,
    }

    struct TextBox {
        snippet: String,
        left: f64,
        top: f64,
        right: f64,
        bottom: f64,
    }

    let mut reader = quick_xml::Reader::from_str(svg);
    let mut vb_w = 1280.0_f64;
    let mut vb_h = 720.0_f64;
    let mut element_count = 0usize;
    let mut text_node_count = 0usize;
    let mut total_words = 0usize;
    let mut warnings: Vec<String> = Vec::new();
    let mut painted_rects: Vec<PaintedRect> = Vec::new();
    let mut text_boxes: Vec<TextBox> = Vec::new();
    let mut base_bg = "FFFFFF".to_string();
    let mut active_text: Option<(Vec<(String, String)>, String)> = None;

    let collect_attrs = |e: &quick_xml::events::BytesStart<'_>| -> Vec<(String, String)> {
        e.attributes()
            .flatten()
            .map(|a| {
                (
                    String::from_utf8_lossy(a.key.as_ref()).to_string(),
                    a.unescape_value().unwrap_or_default().to_string(),
                )
            })
            .collect()
    };

    let check_shape = |tag: &str,
                       attrs: &[(String, String)],
                       vb_w: f64,
                       vb_h: f64,
                       element_count: &mut usize,
                       base_bg: &mut String,
                       painted_rects: &mut Vec<PaintedRect>,
                       warnings: &mut Vec<String>| {
        match tag {
            "rect" => {
                *element_count += 1;
                let x = svg_pptx::parse_f64(svg_pptx::get_attr(attrs, "x").as_deref(), 0.0);
                let y = svg_pptx::parse_f64(svg_pptx::get_attr(attrs, "y").as_deref(), 0.0);
                let w = svg_pptx::parse_f64(svg_pptx::get_attr(attrs, "width").as_deref(), 100.0);
                let h = svg_pptx::parse_f64(svg_pptx::get_attr(attrs, "height").as_deref(), 60.0);
                if x < -1.0 || y < -1.0 || x + w > vb_w + 1.0 || y + h > vb_h + 1.0 {
                    warnings.push(format!(
                        "Out-of-bounds <rect> ({x:.0}, {y:.0}, {w:.0}x{h:.0}) extends outside 0..{vb_w:.0} x 0..{vb_h:.0}"
                    ));
                }
                if let Some(hex) = svg_pptx::get_attr(attrs, "fill")
                    .and_then(|c| svg_pptx::parse_hex_color(&c))
                {
                    if painted_rects.is_empty()
                        && x <= 10.0
                        && y <= 10.0
                        && w >= vb_w * 0.9
                        && h >= vb_h * 0.9
                    {
                        *base_bg = hex.clone();
                    }
                    painted_rects.push(PaintedRect {
                        x,
                        y,
                        w,
                        h,
                        fill_hex: hex,
                    });
                }
            }
            "circle" | "ellipse" => {
                *element_count += 1;
                let cx = svg_pptx::parse_f64(svg_pptx::get_attr(attrs, "cx").as_deref(), 0.0);
                let cy = svg_pptx::parse_f64(svg_pptx::get_attr(attrs, "cy").as_deref(), 0.0);
                let rx = if tag == "circle" {
                    svg_pptx::parse_f64(svg_pptx::get_attr(attrs, "r").as_deref(), 24.0)
                } else {
                    svg_pptx::parse_f64(svg_pptx::get_attr(attrs, "rx").as_deref(), 32.0)
                };
                let ry = if tag == "circle" {
                    rx
                } else {
                    svg_pptx::parse_f64(svg_pptx::get_attr(attrs, "ry").as_deref(), 24.0)
                };
                if cx - rx < -1.0
                    || cy - ry < -1.0
                    || cx + rx > vb_w + 1.0
                    || cy + ry > vb_h + 1.0
                {
                    warnings.push(format!(
                        "Out-of-bounds <{tag}> (center {cx:.0},{cy:.0}, r={rx:.0}/{ry:.0}) extends outside 0..{vb_w:.0} x 0..{vb_h:.0}"
                    ));
                }
            }
            "line" => {
                *element_count += 1;
                let x1 = svg_pptx::parse_f64(svg_pptx::get_attr(attrs, "x1").as_deref(), 0.0);
                let y1 = svg_pptx::parse_f64(svg_pptx::get_attr(attrs, "y1").as_deref(), 0.0);
                let x2 = svg_pptx::parse_f64(svg_pptx::get_attr(attrs, "x2").as_deref(), 100.0);
                let y2 = svg_pptx::parse_f64(svg_pptx::get_attr(attrs, "y2").as_deref(), y1);
                if x1.min(x2) < -1.0
                    || y1.min(y2) < -1.0
                    || x1.max(x2) > vb_w + 1.0
                    || y1.max(y2) > vb_h + 1.0
                {
                    warnings.push(format!(
                        "Out-of-bounds <line> ({x1:.0},{y1:.0} -> {x2:.0},{y2:.0}) extends outside 0..{vb_w:.0} x 0..{vb_h:.0}"
                    ));
                }
            }
            "path" | "polygon" | "polyline" => {
                *element_count += 1;
            }
            _ => {}
        }
    };

    loop {
        match reader.read_event() {
            Ok(Event::Start(e)) => {
                let tag = String::from_utf8_lossy(e.local_name().as_ref()).to_lowercase();
                let attrs = collect_attrs(&e);
                if tag == "svg" {
                    if let Some(vb) = svg_pptx::get_attr(&attrs, "viewBox") {
                        let nums: Vec<f64> = vb
                            .split(|c: char| c.is_whitespace() || c == ',')
                            .filter_map(|p| p.parse::<f64>().ok())
                            .collect();
                        if nums.len() == 4 && nums[2] > 0.0 && nums[3] > 0.0 {
                            vb_w = nums[2];
                            vb_h = nums[3];
                        }
                    }
                } else if tag == "text" {
                    active_text = Some((attrs, String::new()));
                } else {
                    check_shape(
                        &tag,
                        &attrs,
                        vb_w,
                        vb_h,
                        &mut element_count,
                        &mut base_bg,
                        &mut painted_rects,
                        &mut warnings,
                    );
                }
            }
            Ok(Event::Empty(e)) => {
                let tag = String::from_utf8_lossy(e.local_name().as_ref()).to_lowercase();
                let attrs = collect_attrs(&e);
                check_shape(
                    &tag,
                    &attrs,
                    vb_w,
                    vb_h,
                    &mut element_count,
                    &mut base_bg,
                    &mut painted_rects,
                    &mut warnings,
                );
            }
            Ok(Event::Text(t)) => {
                if let Some((_, ref mut buf)) = active_text {
                    buf.push_str(&t.unescape().unwrap_or_default());
                }
            }
            Ok(Event::CData(c)) => {
                if let Some((_, ref mut buf)) = active_text {
                    buf.push_str(&String::from_utf8_lossy(c.as_ref()));
                }
            }
            Ok(Event::End(e)) => {
                let tag = String::from_utf8_lossy(e.local_name().as_ref()).to_lowercase();
                if tag == "text"
                    && let Some((attrs, raw_text)) = active_text.take()
                {
                    let trimmed = raw_text.trim();
                    if trimmed.is_empty() {
                        continue;
                    }
                    element_count += 1;
                    text_node_count += 1;
                    total_words += count_words(trimmed);

                    let font_px =
                        svg_pptx::parse_f64(svg_pptx::get_attr(&attrs, "font-size").as_deref(), 22.0)
                            .max(1.0);
                    let x = svg_pptx::parse_f64(svg_pptx::get_attr(&attrs, "x").as_deref(), 60.0);
                    let y = svg_pptx::parse_f64(svg_pptx::get_attr(&attrs, "y").as_deref(), 80.0);
                    let anchor = svg_pptx::get_attr(&attrs, "text-anchor").unwrap_or_default();
                    let snippet = truncate_snippet(trimmed, 32);

                    if x < -1.0 || x > vb_w + 1.0 || y < 0.0 || y > vb_h + 1.0 {
                        warnings.push(format!(
                            "Out-of-bounds <text> '{snippet}' at ({x:.0}, {y:.0}) outside 0..{vb_w:.0} x 0..{vb_h:.0}"
                        ));
                    }

                    let est_w = estimate_text_width_px(trimmed, font_px);
                    let (left, right) = match anchor.as_str() {
                        "middle" => (x - est_w / 2.0, x + est_w / 2.0),
                        "end" => (x - est_w, x),
                        _ => (x, x + est_w),
                    };
                    let top = y - font_px * 0.85;
                    let bottom = y + font_px * 0.2;

                    let overflows = match anchor.as_str() {
                        "middle" => left < -2.0 || right > vb_w + 2.0,
                        "end" => left < -2.0,
                        _ => right > vb_w + 2.0,
                    };
                    if overflows {
                        warnings.push(format!(
                            "Potential text overflow: '{snippet}' (est. {est_w:.0}px at x={x:.0}, font-size={font_px:.0}) exceeds slide width {vb_w:.0}px"
                        ));
                    }

                    // Determine topmost painted rect behind text center for contrast check
                    let sample_x = ((left + right) / 2.0).clamp(0.0, vb_w);
                    let sample_y = ((top + bottom) / 2.0).clamp(0.0, vb_h);
                    let bg_hex = painted_rects
                        .iter()
                        .rev()
                        .find(|r| {
                            sample_x >= r.x
                                && sample_x <= r.x + r.w
                                && sample_y >= r.y
                                && sample_y <= r.y + r.h
                        })
                        .map(|r| r.fill_hex.as_str())
                        .unwrap_or(base_bg.as_str());

                    let fg_hex = svg_pptx::get_attr(&attrs, "fill")
                        .and_then(|c| svg_pptx::parse_hex_color(&c))
                        .unwrap_or_else(|| "1F1E1D".into());

                    let min_ratio = if font_px < 20.0 { 3.0 } else { 2.5 };
                    if let Some(ratio) = contrast_ratio(&fg_hex, bg_hex)
                        && ratio < min_ratio
                    {
                        warnings.push(format!(
                            "Low contrast on text '{snippet}': #{fg_hex} on #{bg_hex} (contrast ratio {ratio:.2}:1 < {min_ratio:.1}:1)"
                        ));
                    }

                    text_boxes.push(TextBox {
                        snippet,
                        left,
                        top,
                        right,
                        bottom,
                    });
                }
            }
            Ok(Event::Eof) | Err(_) => break,
            _ => {}
        }
    }

    // Check pairwise overlapping <text> bounding boxes
    for i in 0..text_boxes.len() {
        for j in (i + 1)..text_boxes.len() {
            let a = &text_boxes[i];
            let b = &text_boxes[j];
            let ov_w = a.right.min(b.right) - a.left.max(b.left);
            let ov_h = a.bottom.min(b.bottom) - a.top.max(b.top);
            if ov_w > 4.0 && ov_h > 4.0 {
                warnings.push(format!(
                    "Overlapping text nodes: '{}' and '{}'",
                    a.snippet, b.snippet
                ));
            }
        }
    }

    if text_node_count == 0 {
        warnings.push("Empty slide: no visible <text> elements found in SVG".into());
    }
    if total_words > 140 {
        warnings.push(format!(
            "Overly dense slide: {total_words} words exceeds recommended 140-word limit"
        ));
    }

    let passed = warnings.is_empty();
    let summary = if passed {
        format!(
            "PASS: Slide '{}' ({element_count} elements, {text_node_count} text nodes, {total_words} words) — layout checks passed.",
            slide.title
        )
    } else {
        format!(
            "NEEDS REVISION ({} warning(s)): Slide '{}' — {}",
            warnings.len(),
            slide.title,
            warnings.join("; ")
        )
    };

    SlideInspectionReport {
        slide_index: 1,
        title: slide.title.clone(),
        has_svg: true,
        element_count,
        text_node_count,
        warnings,
        passed,
        summary,
    }
}

fn inspect_structured_slide(slide: &SlideModel) -> SlideInspectionReport {
    let mut warnings = Vec::new();
    let mut text_node_count = 0usize;
    let mut total_words = 0usize;

    let title_trimmed = slide.title.trim();
    if !title_trimmed.is_empty() {
        text_node_count += 1;
        total_words += count_words(title_trimmed);
        if title_trimmed.chars().count() > 100 {
            warnings.push(format!(
                "Potential title overflow: title is {} characters (recommended <= 100)",
                title_trimmed.chars().count()
            ));
        }
    }

    if let Some(sub) = slide.subtitle.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        text_node_count += 1;
        total_words += count_words(sub);
    }

    let non_empty_bullets: Vec<&str> = slide
        .bullets
        .iter()
        .map(|b| b.trim())
        .filter(|b| !b.is_empty())
        .collect();
    for b in &non_empty_bullets {
        text_node_count += 1;
        total_words += count_words(b);
        if b.chars().count() > 220 {
            warnings.push(format!(
                "Potential text overflow in bullet '{}' ({} chars)",
                truncate_snippet(b, 28),
                b.chars().count()
            ));
        }
    }

    if non_empty_bullets.len() > 8 {
        warnings.push(format!(
            "Too many bullets ({} > 8): risk of vertical overflow on structured slide",
            non_empty_bullets.len()
        ));
    }

    if text_node_count == 0 {
        warnings.push("Empty slide: missing title, subtitle, and bullet content".into());
    }
    if total_words > 140 {
        warnings.push(format!(
            "Overly dense slide: {total_words} words exceeds recommended 140-word limit"
        ));
    }

    let element_count = text_node_count;
    let passed = warnings.is_empty();
    let summary = if passed {
        format!(
            "PASS: Slide '{}' ({element_count} elements, {text_node_count} text nodes, {total_words} words) — layout checks passed.",
            slide.title
        )
    } else {
        format!(
            "NEEDS REVISION ({} warning(s)): Slide '{}' — {}",
            warnings.len(),
            slide.title,
            warnings.join("; ")
        )
    };

    SlideInspectionReport {
        slide_index: 1,
        title: slide.title.clone(),
        has_svg: false,
        element_count,
        text_node_count,
        warnings,
        passed,
        summary,
    }
}

/// Inserts or updates a single slide at a 1-based index, expanding with placeholder slides
/// if `slide_index_1based > deck.slides.len()` or replacing in-place, and keeps `svg_slides`
/// synchronized when SVG slides are present. Returns the actual 1-based index written.
pub fn upsert_slide_in_deck(
    deck: &mut PresentationModel,
    slide_index_1based: usize,
    slide: SlideModel,
) -> usize {
    let target_1based = slide_index_1based.max(1);
    let idx = target_1based - 1;
    let incoming_svg = slide
        .svg
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);

    if idx < deck.slides.len() {
        deck.slides[idx] = slide;
    } else {
        while deck.slides.len() < idx {
            let n = deck.slides.len() + 1;
            deck.slides.push(SlideModel {
                title: format!("Slide {n}"),
                subtitle: None,
                bullets: Vec::new(),
                notes: None,
                svg: None,
            });
        }
        deck.slides.push(slide);
    }

    if incoming_svg.is_some() || deck.svg_slides.is_some() {
        let mut svgs = deck.svg_slides.take().unwrap_or_default();
        if svgs.len() < deck.slides.len() {
            svgs.resize(deck.slides.len(), String::new());
        }
        for (i, s) in deck.slides.iter().enumerate() {
            if let Some(s_svg) = s.svg.as_deref().map(str::trim).filter(|v| !v.is_empty()) {
                svgs[i] = s_svg.to_string();
            }
        }
        svgs[idx] = incoming_svg.unwrap_or_default();
        deck.svg_slides = Some(svgs);
    }

    target_1based
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PresentationModel {
    pub title: String,
    #[serde(default = "default_bg")]
    pub theme_bg: String,
    #[serde(default = "default_accent")]
    pub theme_accent: String,
    pub slides: Vec<SlideModel>,
    /// Optional PPTMaster-style 1280x720 SVG slide sources compiled into native DrawingML shapes.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub svg_slides: Option<Vec<String>>,
}

fn default_bg() -> String {
    "#FAF9F5".into()
}
fn default_accent() -> String {
    "#D97757".into()
}

pub fn write_pptx(path: impl AsRef<Path>, deck: &PresentationModel) -> Result<()> {
    let path = path.as_ref();
    if let Some(parent) = path.parent()
        && !parent.as_os_str().is_empty()
    {
        fs::create_dir_all(parent)?;
    }
    let file = File::create(path)?;
    let mut zip = ZipWriter::new(file);
    let opts = SimpleFileOptions::default().compression_method(zip::CompressionMethod::Deflated);

    let slide_count = deck.slides.len().max(1);
    let mut ct_overrides = String::new();
    let mut pres_rels = String::new();
    let mut sld_id_lst = String::new();

    for i in 1..=slide_count {
        ct_overrides.push_str(&format!(
            r#"  <Override PartName="/ppt/slides/slide{i}.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/>"#
        ));
        ct_overrides.push('\n');
        pres_rels.push_str(&format!(
            r#"  <Relationship Id="rId{i}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide{i}.xml"/>"#
        ));
        pres_rels.push('\n');
        sld_id_lst.push_str(&format!(
            r#"    <p:sldId id="{}" r:id="rId{i}"/>"#,
            255 + i
        ));
        sld_id_lst.push('\n');
    }

    let content_types = format!(
        r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/>
{ct_overrides}</Types>"#
    );

    let root_rels = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="ppt/presentation.xml"/>
</Relationships>"#;

    let presentation_xml = format!(
        r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:presentation xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"
                xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"
                xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">
  <p:sldIdLst>
{sld_id_lst}  </p:sldIdLst>
  <p:sldSz cx="12192000" cy="6858000"/>
  <p:notesSz cx="6858000" cy="9144000"/>
</p:presentation>"#
    );

    let pres_rels_xml = format!(
        r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
{pres_rels}</Relationships>"#
    );

    zip.start_file("[Content_Types].xml", opts)
        .map_err(|e| CoreError::Tool(e.to_string()))?;
    zip.write_all(content_types.as_bytes())?;

    zip.start_file("_rels/.rels", opts)
        .map_err(|e| CoreError::Tool(e.to_string()))?;
    zip.write_all(root_rels.as_bytes())?;

    zip.start_file("ppt/presentation.xml", opts)
        .map_err(|e| CoreError::Tool(e.to_string()))?;
    zip.write_all(presentation_xml.as_bytes())?;

    zip.start_file("ppt/_rels/presentation.xml.rels", opts)
        .map_err(|e| CoreError::Tool(e.to_string()))?;
    zip.write_all(pres_rels_xml.as_bytes())?;

    let fallback_slides = vec![SlideModel {
        title: deck.title.clone(),
        subtitle: None,
        bullets: Vec::new(),
        notes: None,
        svg: None,
    }];
    let effective_slides = if deck.slides.is_empty() {
        &fallback_slides
    } else {
        &deck.slides
    };

    let bg_hex = normalize_srgb_hex(&deck.theme_bg, "FAF9F5");
    for (idx, slide) in effective_slides.iter().enumerate() {
        let slide_xml = if let Some(svg) = slide
            .svg
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            svg_pptx::translate_svg_to_slide_xml(svg)
        } else {
            let mut bullet_paras = String::new();
            if let Some(sub) = &slide.subtitle
                && !sub.is_empty()
            {
                bullet_paras.push_str(&format!(
                    r#"<a:p><a:r><a:rPr lang="en-US" sz="2000" dirty="0"><a:solidFill><a:srgbClr val="6B6A65"/></a:solidFill></a:rPr><a:t>{}</a:t></a:r></a:p>"#,
                    xml_escape(sub)
                ));
            }
            for b in &slide.bullets {
                bullet_paras.push_str(&format!(
                    r#"<a:p><a:pPr marL="285750"/><a:r><a:rPr lang="en-US" sz="1800" dirty="0"/><a:t>• {}</a:t></a:r></a:p>"#,
                    xml_escape(b)
                ));
            }

            format!(
                r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:sld xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"
       xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"
       xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">
  <p:cSld>
    <p:bg><p:bgPr><a:solidFill><a:srgbClr val="{bg_hex}"/></a:solidFill></p:bgPr></p:bg>
    <p:spTree>
      <p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>
      <p:grpSpPr/>
      <p:sp>
        <p:nvSpPr><p:cNvPr id="2" name="Title"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr>
        <p:spPr><a:xfrm><a:off x="685800" y="548640"/><a:ext cx="10820400" cy="1143000"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr>
        <p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:r><a:rPr lang="en-US" sz="3600" b="1" dirty="0"/><a:t>{}</a:t></a:r></a:p></p:txBody>
      </p:sp>
      <p:sp>
        <p:nvSpPr><p:cNvPr id="3" name="Content"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr>
        <p:spPr><a:xfrm><a:off x="685800" y="1828800"/><a:ext cx="10820400" cy="4343400"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr>
        <p:txBody><a:bodyPr/><a:lstStyle/>{bullet_paras}</p:txBody>
      </p:sp>
    </p:spTree>
  </p:cSld>
</p:sld>"#,
                xml_escape(&slide.title)
            )
        };

        zip.start_file(format!("ppt/slides/slide{}.xml", idx + 1), opts)
            .map_err(|e| CoreError::Tool(e.to_string()))?;
        zip.write_all(slide_xml.as_bytes())?;
    }

    zip.finish().map_err(|e| CoreError::Tool(e.to_string()))?;
    Ok(())
}

pub fn read_pptx(path: impl AsRef<Path>) -> Result<PresentationModel> {
    let path = path.as_ref();
    let file = File::open(path)?;
    let mut archive = ZipArchive::new(file).map_err(|e| CoreError::Tool(e.to_string()))?;
    let mut slide_names: Vec<String> = (0..archive.len())
        .filter_map(|i| {
            let f = archive.by_index(i).ok()?;
            let name = f.name().to_string();
            if name.starts_with("ppt/slides/slide") && name.ends_with(".xml") {
                Some(name)
            } else {
                None
            }
        })
        .collect();
    slide_names.sort_by(|a, b| {
        slide_index_from_name(a)
            .cmp(&slide_index_from_name(b))
            .then_with(|| a.cmp(b))
    });

    let mut slides = Vec::new();
    for sname in slide_names {
        let mut entry = archive
            .by_name(&sname)
            .map_err(|e| CoreError::Tool(e.to_string()))?;
        let mut xml = String::new();
        entry.read_to_string(&mut xml)?;

        let mut reader = quick_xml::Reader::from_str(&xml);
        let mut texts = Vec::new();
        let mut in_t = false;
        let mut cur = String::new();
        loop {
            match reader.read_event() {
                Ok(Event::Start(e)) if e.local_name().as_ref() == b"t" => in_t = true,
                Ok(Event::Text(t)) if in_t => cur.push_str(&t.unescape().unwrap_or_default()),
                Ok(Event::CData(c)) if in_t => {
                    cur.push_str(&String::from_utf8_lossy(c.as_ref()));
                }
                Ok(Event::End(e)) if e.local_name().as_ref() == b"t" => {
                    in_t = false;
                    let s = cur.trim().to_string();
                    if !s.is_empty() {
                        texts.push(s);
                    }
                    cur.clear();
                }
                Ok(Event::Eof) | Err(_) => break,
                _ => {}
            }
        }
        let title = texts
            .first()
            .cloned()
            .unwrap_or_else(|| format!("Slide {}", slides.len() + 1));
        let bullets = texts.into_iter().skip(1).collect();
        slides.push(SlideModel {
            title,
            subtitle: None,
            bullets,
            notes: None,
            svg: None,
        });
    }

    let title = path
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("Presentation")
        .to_string();
    Ok(PresentationModel {
        title,
        theme_bg: default_bg(),
        theme_accent: default_accent(),
        slides,
        svg_slides: None,
    })
}

pub fn office_tool_definitions() -> Vec<ToolDefinition> {
    vec![
        ToolDefinition {
            name: "office_create_docx".into(),
            description: "Create or update a native Microsoft Word (.docx) document and display it live in the right-side Office Workbench.".into(),
            input_schema: json!({
                "type": "object",
                "properties": {
                    "filename": { "type": "string", "description": "Filename e.g. report.docx" },
                    "title": { "type": "string" },
                    "subtitle": { "type": "string" },
                    "blocks": {
                        "type": "array",
                        "items": { "type": "object" },
                        "description": "Array of blocks: {type:'heading',level:1,text:'...'} | {type:'paragraph',text:'...'} | {type:'bullet_list',items:[...]} | {type:'table',headers:[...],rows:[[...]]}"
                    }
                },
                "required": ["filename", "title", "blocks"]
            }),
        },
        ToolDefinition {
            name: "office_create_xlsx".into(),
            description: "Create or update a native Microsoft Excel (.xlsx) spreadsheet with formulas and display it live in the right-side Office Workbench.".into(),
            input_schema: json!({
                "type": "object",
                "properties": {
                    "filename": { "type": "string", "description": "Filename e.g. budget.xlsx" },
                    "title": { "type": "string" },
                    "sheets": {
                        "type": "array",
                        "items": {
                            "type": "object",
                            "properties": {
                                "name": { "type": "string" },
                                "rows": {
                                    "type": "array",
                                    "items": { "type": "array", "items": { "type": "string" } }
                                }
                            },
                            "required": ["name", "rows"]
                        }
                    }
                },
                "required": ["filename", "title", "sheets"]
            }),
        },
        ToolDefinition {
            name: "office_create_pptx".into(),
            description: "Create or update a native Microsoft PowerPoint (.pptx) presentation deck and display it live in the right-side Office Workbench.".into(),
            input_schema: json!({
                "type": "object",
                "properties": {
                    "filename": { "type": "string", "description": "Filename e.g. pitch.pptx" },
                    "title": { "type": "string" },
                    "theme_bg": { "type": "string" },
                    "theme_accent": { "type": "string" },
                    "slides": {
                        "type": "array",
                        "items": {
                            "type": "object",
                            "properties": {
                                "title": { "type": "string" },
                                "subtitle": { "type": "string" },
                                "bullets": { "type": "array", "items": { "type": "string" } },
                                "notes": { "type": "string" }
                            },
                            "required": ["title"]
                        }
                    }
                },
                "required": ["filename", "title", "slides"]
            }),
        },
        ToolDefinition {
            name: "office_create_pptx_from_svgs".into(),
            description: "PPTMaster-style high-craft PowerPoint compiler: design 1280x720 SVG slides (with rect cards, KPI boxes, lines, circles, and styled text) and compile them into natively editable PowerPoint (.pptx) DrawingML vector shapes and textboxes.".into(),
            input_schema: json!({
                "type": "object",
                "properties": {
                    "filename": { "type": "string", "description": "Filename e.g. executive_deck.pptx" },
                    "title": { "type": "string" },
                    "svg_slides": {
                        "type": "array",
                        "items": { "type": "string" },
                        "description": "Array of self-contained <svg viewBox='0 0 1280 720'>...</svg> strings, one per slide"
                    }
                },
                "required": ["filename", "title", "svg_slides"]
            }),
        },
        ToolDefinition {
            name: "office_ppt_upsert_slide".into(),
            description: "Live incremental PPT harness: create or update a single slide (by 1-based slide_index) in a PowerPoint (.pptx) deck, immediately re-compiling the .pptx and updating the live right-side Slides Studio so the user can view progress page-by-page.".into(),
            input_schema: json!({
                "type": "object",
                "properties": {
                    "filename": { "type": "string", "description": "Filename e.g. pitch.pptx" },
                    "title": { "type": "string", "description": "Presentation deck title" },
                    "slide_index": { "type": "integer", "minimum": 1, "description": "1-based slide index to insert or replace in-place" },
                    "slide_title": { "type": "string", "description": "Title of this slide" },
                    "subtitle": { "type": "string" },
                    "bullets": { "type": "array", "items": { "type": "string" } },
                    "notes": { "type": "string" },
                    "svg": { "type": "string", "description": "Optional self-contained <svg viewBox='0 0 1280 720'>...</svg> slide source" },
                    "theme_bg": { "type": "string", "description": "Optional hex background color e.g. #FAF9F5" }
                },
                "required": ["filename", "title", "slide_index", "slide_title"]
            }),
        },
        ToolDefinition {
            name: "office_ppt_inspect_slide".into(),
            description: "Inspect a specific slide (by 1-based slide_index) mid-generation and return a SlideInspectionReport JSON (layout bounds, text overflow, text overlap, color contrast, density, pass/fail) so the AI harness can self-verify and refine page-by-page before continuing.".into(),
            input_schema: json!({
                "type": "object",
                "properties": {
                    "filename": { "type": "string", "description": "Filename e.g. pitch.pptx" },
                    "slide_index": { "type": "integer", "minimum": 1, "description": "1-based slide index to inspect" }
                },
                "required": ["filename", "slide_index"]
            }),
        },
    ]
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn roundtrip_docx_xlsx_pptx() {
        let dir = std::env::temp_dir().join(format!("cr_office_test_{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&dir).unwrap();

        let docx_path = dir.join("test.docx");
        let doc = DocxModel {
            title: "Q4 Strategy".into(),
            subtitle: Some("Executive Brief".into()),
            blocks: vec![
                DocBlock::Heading {
                    level: 1,
                    text: "Overview".into(),
                },
                DocBlock::Paragraph {
                    text: "Revenue grew 42% YoY.".into(),
                },
            ],
        };
        write_docx(&docx_path, &doc).unwrap();
        let read_back = read_docx(&docx_path).unwrap();
        assert_eq!(read_back.title, "Q4 Strategy");

        let xlsx_path = dir.join("test.xlsx");
        let wb = WorkbookModel {
            title: "Metrics".into(),
            sheets: vec![SheetModel {
                name: "Summary".into(),
                rows: vec![
                    vec!["Quarter".into(), "Revenue".into()],
                    vec!["Q1".into(), "120".into()],
                    vec!["Q2".into(), "180".into()],
                ],
            }],
        };
        write_xlsx(&xlsx_path, &wb).unwrap();
        let wb_back = read_xlsx(&xlsx_path).unwrap();
        assert_eq!(wb_back.sheets[0].rows.len(), 3);

        let pptx_path = dir.join("test.pptx");
        let deck = PresentationModel {
            title: "Demo Deck".into(),
            theme_bg: "#FAF9F5".into(),
            theme_accent: "#D97757".into(),
            slides: vec![SlideModel {
                title: "Welcome".into(),
                subtitle: Some("Orrery Office".into()),
                bullets: vec!["Fast".into(), "Native".into()],
                notes: None,
                svg: None,
            }],
            svg_slides: None,
        };
        write_pptx(&pptx_path, &deck).unwrap();
        let deck_back = read_pptx(&pptx_path).unwrap();
        assert_eq!(deck_back.slides.len(), 1);
        assert_eq!(deck_back.slides[0].title, "Welcome");

        // Verify PPTMaster SVG-to-Native-DrawingML .pptx compiler
        let svg_pptx = dir.join("svg_master.pptx");
        let svg = r##"<svg viewBox="0 0 1280 720">
            <rect x="0" y="0" width="1280" height="720" fill="#FAF9F5"/>
            <rect x="80" y="180" width="340" height="220" rx="16" fill="#FFFFFF" stroke="#E5E3DC"/>
            <circle cx="130" cy="230" r="24" fill="#D97757"/>
            <line x1="80" y1="140" x2="1200" y2="140" stroke="#D97757" stroke-width="3"/>
            <text x="80" y="100" font-size="44" font-weight="bold" fill="#1F1E1D">PPTMaster Native Vector Slide</text>
            <text x="110" y="310" font-size="24" fill="#1F1E1D">KPI +42% YoY</text>
        </svg>"##;
        write_pptx_from_svgs(&svg_pptx, "SVG Deck", &[svg.to_string()]).unwrap();
        let svg_read_back = read_pptx(&svg_pptx).unwrap();
        assert_eq!(svg_read_back.slides.len(), 1);
        assert_eq!(svg_read_back.slides[0].title, "PPTMaster Native Vector Slide");
        assert!(svg_read_back.slides[0].bullets.iter().any(|b| b.contains("+42%")));

        let _ = fs::remove_dir_all(&dir);
    }

    fn make_temp_dir(label: &str) -> std::path::PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "cr_office_{label}_{}",
            uuid::Uuid::new_v4()
        ));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn assert_valid_xml(label: &str, xml: &str) {
        let mut reader = quick_xml::Reader::from_str(xml);
        loop {
            match reader.read_event() {
                Ok(Event::Eof) => break,
                Ok(_) => {}
                Err(e) => panic!("invalid XML in {label}: {e}\n{xml}"),
            }
        }
    }

    fn read_zip_entry(path: &Path, entry_name: &str) -> String {
        let f = File::open(path).unwrap();
        let mut archive = ZipArchive::new(f).unwrap();
        let mut entry = archive
            .by_name(entry_name)
            .unwrap_or_else(|e| panic!("missing zip entry '{entry_name}': {e}"));
        let mut out = String::new();
        entry.read_to_string(&mut out).unwrap();
        out
    }

    #[test]
    fn docx_full_roundtrip_blocks_xml_escaping_and_unicode() {
        let dir = make_temp_dir("docx_full");
        let path = dir.join("nested/report.docx");

        let special = r#"R&D <Alpha> "Quoted" & 'Single'"#;
        let doc = DocxModel {
            title: format!("年度战略报告 — {special}"),
            subtitle: Some("副标题: Q1 & Q2 <规划>".into()),
            blocks: vec![
                DocBlock::Heading {
                    level: 1,
                    text: "第一章: 核心目标 <H1>".into(),
                },
                DocBlock::Heading {
                    level: 2,
                    text: "1.1 市场与增长 & 留存".into(),
                },
                DocBlock::Heading {
                    level: 3,
                    text: "1.1.1 细分指标 'ARR'".into(),
                },
                DocBlock::Paragraph {
                    text: format!("正文内容包含特殊字符: {special} 以及中文段落。"),
                },
                DocBlock::BulletList {
                    items: vec![
                        "条目一: A & B".into(),
                        "条目二: x < y && y > z".into(),
                        r#"条目三: "双引号" 与 '单引号'"#.into(),
                    ],
                },
                DocBlock::Table {
                    headers: vec!["指标 & 名称".into(), "目标 <2026>".into()],
                    rows: vec![
                        vec!["营收增长".into(), "> 45%".into()],
                        vec!["客户满意度".into(), r#"99% ("S"级)"#.into()],
                    ],
                },
            ],
        };

        write_docx(&path, &doc).unwrap();

        // Validate OOXML zip structure & XML well-formedness
        let ct = read_zip_entry(&path, "[Content_Types].xml");
        let rels = read_zip_entry(&path, "_rels/.rels");
        let doc_xml = read_zip_entry(&path, "word/document.xml");
        assert_valid_xml("[Content_Types].xml", &ct);
        assert_valid_xml("_rels/.rels", &rels);
        assert_valid_xml("word/document.xml", &doc_xml);
        assert!(doc_xml.contains("<w:tbl>"));
        assert!(doc_xml.contains("&amp;"));
        assert!(doc_xml.contains("&lt;"));
        assert!(doc_xml.contains("&gt;"));
        assert!(doc_xml.contains("&quot;"));
        assert!(doc_xml.contains("&apos;"));

        let read_back = read_docx(&path).unwrap();
        assert_eq!(read_back.title, format!("年度战略报告 — {special}"));

        let all_texts: Vec<&str> = read_back
            .blocks
            .iter()
            .filter_map(|b| match b {
                DocBlock::Paragraph { text } => Some(text.as_str()),
                _ => None,
            })
            .collect();

        assert!(all_texts.contains(&"副标题: Q1 & Q2 <规划>"));
        assert!(all_texts.contains(&"第一章: 核心目标 <H1>"));
        assert!(all_texts.contains(&"1.1 市场与增长 & 留存"));
        assert!(all_texts.contains(&"1.1.1 细分指标 'ARR'"));
        assert!(all_texts
            .iter()
            .any(|t| t.contains(special) && t.contains("中文段落")));
        assert!(all_texts.iter().any(|t| t.contains("条目一: A & B")));
        assert!(all_texts.iter().any(|t| t.contains("x < y && y > z")));
        assert!(all_texts
            .iter()
            .any(|t| t.contains(r#""双引号" 与 '单引号'"#)));
        assert!(all_texts.contains(&"指标 & 名称"));
        assert!(all_texts.contains(&"目标 <2026>"));
        assert!(all_texts.contains(&"> 45%"));
        assert!(all_texts.contains(&r#"99% ("S"级)"#));

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn xlsx_full_roundtrip_multisheet_formulas_empty_cells_and_chinese() {
        let dir = make_temp_dir("xlsx_full");
        let path = dir.join("财务报表.xlsx");

        let wb = WorkbookModel {
            title: "财务报表".into(),
            sheets: vec![
                SheetModel {
                    name: "季度预算".into(),
                    rows: vec![
                        vec!["项目".into(), "金额".into(), "备注".into()],
                        vec!["研发投入".into(), "1200.5".into(), "".into()],
                        vec!["市场推广".into(), "800".into(), "华东区".into()],
                        vec!["基础设施".into(), "450".into(), "NaN".into()],
                        vec!["总计".into(), "=SUM(B2:B4)".into(), "=".into()],
                    ],
                },
                SheetModel {
                    name: "Summary:Q1/Q2*[]?".into(),
                    rows: vec![
                        vec!["Metric".into(), "Value".into()],
                        vec!["Avg".into(), "=AVERAGE(季度预算!B2:B4)".into()],
                        vec!["Status".into(), "inf".into()],
                    ],
                },
            ],
        };

        write_xlsx(&path, &wb).unwrap();
        let back = read_xlsx(&path).unwrap();

        assert_eq!(back.sheets.len(), 2);
        assert_eq!(back.sheets[0].name, "季度预算");
        assert_eq!(back.sheets[0].rows.len(), 5);
        assert_eq!(back.sheets[0].rows[0], vec!["项目", "金额", "备注"]);
        assert_eq!(back.sheets[0].rows[1][0], "研发投入");
        assert_eq!(back.sheets[0].rows[1][1], "1200.5");
        assert_eq!(back.sheets[0].rows[1][2], "");
        assert_eq!(back.sheets[0].rows[2][2], "华东区");
        assert_eq!(back.sheets[0].rows[3][2], "NaN");
        assert_eq!(back.sheets[0].rows[4][0], "总计");
        assert_eq!(back.sheets[0].rows[4][1], "=SUM(B2:B4)");
        assert_eq!(back.sheets[0].rows[4][2], "=");

        // Invalid sheet name chars were stripped cleanly
        assert_eq!(back.sheets[1].name, "SummaryQ1Q2");
        assert_eq!(back.sheets[1].rows[1][1], "=AVERAGE(季度预算!B2:B4)");
        assert_eq!(back.sheets[1].rows[2][1], "inf");

        // Empty sheets fallback produces a valid readable workbook
        let empty_path = dir.join("empty.xlsx");
        write_xlsx(
            &empty_path,
            &WorkbookModel {
                title: "Empty".into(),
                sheets: vec![],
            },
        )
        .unwrap();
        let empty_back = read_xlsx(&empty_path).unwrap();
        assert_eq!(empty_back.sheets.len(), 1);

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn pptx_roundtrip_multislide_ordering_escaping_and_empty_fallback() {
        let dir = make_temp_dir("pptx_full");
        let path = dir.join("deck_12.pptx");

        let mut slides = Vec::new();
        for i in 1..=12 {
            slides.push(SlideModel {
                title: format!("Slide {i}: 标题 & <{i}>"),
                subtitle: if i == 1 {
                    Some(r#"Sub "A" & 'B'"#.into())
                } else {
                    None
                },
                bullets: vec![format!("Point {i} <alpha> & \"beta\"")],
                notes: Some(format!("Notes {i}")),
                svg: None,
            });
        }

        let deck = PresentationModel {
            title: "12-Slide Deck".into(),
            theme_bg: "#FFF".into(),
            theme_accent: "#D97757".into(),
            slides,
            svg_slides: None,
        };
        write_pptx(&path, &deck).unwrap();

        // Validate zip structure & XML validity
        let ct = read_zip_entry(&path, "[Content_Types].xml");
        let pres = read_zip_entry(&path, "ppt/presentation.xml");
        let rels = read_zip_entry(&path, "ppt/_rels/presentation.xml.rels");
        let s1 = read_zip_entry(&path, "ppt/slides/slide1.xml");
        let s12 = read_zip_entry(&path, "ppt/slides/slide12.xml");
        assert_valid_xml("[Content_Types].xml", &ct);
        assert_valid_xml("ppt/presentation.xml", &pres);
        assert_valid_xml("ppt/_rels/presentation.xml.rels", &rels);
        assert_valid_xml("ppt/slides/slide1.xml", &s1);
        assert_valid_xml("ppt/slides/slide12.xml", &s12);
        assert!(s1.contains(r#"val="FFFFFF""#));

        // Verify numeric ordering (slide 2 comes before slide 10) and XML entity roundtrip
        let back = read_pptx(&path).unwrap();
        assert_eq!(back.slides.len(), 12);
        for i in 1..=12 {
            assert_eq!(back.slides[i - 1].title, format!("Slide {i}: 标题 & <{i}>"));
            assert!(back.slides[i - 1]
                .bullets
                .iter()
                .any(|b| b.contains(&format!(r#"Point {i} <alpha> & "beta""#))));
        }
        assert!(back.slides[0]
            .bullets
            .iter()
            .any(|b| b == r#"Sub "A" & 'B'"#));

        // Empty slides fallback still writes a valid slide1.xml
        let empty_path = dir.join("empty.pptx");
        write_pptx(
            &empty_path,
            &PresentationModel {
                title: "Fallback Title".into(),
                theme_bg: "not-a-color".into(),
                theme_accent: "#D97757".into(),
                slides: vec![],
                svg_slides: None,
            },
        )
        .unwrap();
        let empty_s1 = read_zip_entry(&empty_path, "ppt/slides/slide1.xml");
        assert_valid_xml("empty slide1.xml", &empty_s1);
        assert!(empty_s1.contains(r#"val="FAF9F5""#));
        let empty_back = read_pptx(&empty_path).unwrap();
        assert_eq!(empty_back.slides.len(), 1);
        assert_eq!(empty_back.slides[0].title, "Fallback Title");

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn pptmaster_svg_to_pptx_multislide_shapes_escaping_and_resilience() {
        let dir = make_temp_dir("svg_pptx");
        let path = dir.join("pptmaster.pptx");

        let slide1 = r##"<svg viewBox="0 0 1280 720">
            <rect x="0" y="0" width="1280" height="720" fill="#FAF9F5"/>
            <rect x="60" y="160" width="500" height="240" rx="16" fill="#fff" stroke="#D97757" stroke-width="2"/>
            <circle cx="140" cy="240" r="32" fill="blue"/>
            <ellipse cx="300" cy="240" rx="48" ry="24" fill="green"/>
            <line x1="60" y1="120" x2="1220" y2="120" stroke="#1F1E1D" stroke-width="3"/>
            <text x="60" y="90" font-size="40" font-weight="bold" fill="#1F1E1D">Q4 R&amp;D &lt;Review&gt; &quot;2026&quot; &apos;OK&apos;</text>
            <text x="640" y="340" font-size="24" text-anchor="middle" fill="#1F1E1D"><tspan>增长</tspan><tspan> &#x2B;68%</tspan></text>
        </svg>"##;

        let slide2 = r##"<svg viewBox="0 0 1280 720">
            <rect x="0" y="0" width="1280" height="720" fill="white"/>
            <text x="80" y="100" font-size="36" font-weight="700" fill="black">第二页: 架构与路线图</text>
            <text x="80" y="200" font-size="20" fill="gray">Zero-copy &amp; Native DrawingML</text>
        </svg>"##;

        write_pptx_from_svgs(
            &path,
            "PPTMaster Deck",
            &[slide1.to_string(), slide2.to_string()],
        )
        .unwrap();

        // Verify required OOXML parts exist and parse cleanly
        let ct = read_zip_entry(&path, "[Content_Types].xml");
        let root_rels = read_zip_entry(&path, "_rels/.rels");
        let pres = read_zip_entry(&path, "ppt/presentation.xml");
        let pres_rels = read_zip_entry(&path, "ppt/_rels/presentation.xml.rels");
        let s1_xml = read_zip_entry(&path, "ppt/slides/slide1.xml");
        let s2_xml = read_zip_entry(&path, "ppt/slides/slide2.xml");

        for (name, xml) in [
            ("[Content_Types].xml", &ct),
            ("_rels/.rels", &root_rels),
            ("ppt/presentation.xml", &pres),
            ("ppt/_rels/presentation.xml.rels", &pres_rels),
            ("ppt/slides/slide1.xml", &s1_xml),
            ("ppt/slides/slide2.xml", &s2_xml),
        ] {
            assert_valid_xml(name, xml);
        }

        assert!(ct.contains("/ppt/slides/slide1.xml"));
        assert!(ct.contains("/ppt/slides/slide2.xml"));
        assert!(pres.contains(r#"r:id="rId1""#));
        assert!(pres.contains(r#"r:id="rId2""#));

        // Verify DrawingML primitives emitted from SVG elements
        assert!(s1_xml.contains(r#"prst="rect""#));
        assert!(s1_xml.contains(r#"prst="roundRect""#));
        assert!(s1_xml.contains(r#"prst="ellipse""#));
        assert!(s1_xml.contains(r#"<p:cxnSp>"#));
        assert!(s1_xml.contains(r#"txBox="1""#));
        assert!(s1_xml.contains(r#"algn="ctr""#));
        assert!(s1_xml.contains(r#"val="2563EB""#)); // named color "blue"
        assert!(s1_xml.contains(r#"val="16A34A""#)); // named color "green"

        // Roundtrip readback verifies XML entities and Unicode survived intact
        let back = read_pptx(&path).unwrap();
        assert_eq!(back.slides.len(), 2);
        assert_eq!(back.slides[0].title, r#"Q4 R&D <Review> "2026" 'OK'"#);
        assert!(back.slides[0].bullets.iter().any(|b| b == "增长 +68%"));
        assert_eq!(back.slides[1].title, "第二页: 架构与路线图");
        assert!(back.slides[1]
            .bullets
            .iter()
            .any(|b| b == "Zero-copy & Native DrawingML"));

        // Resilience: empty, malformed, negative dimensions, tiny viewBox
        let edge_path = dir.join("edge_svgs.pptx");
        let malformed_svgs = vec![
            "".to_string(),
            "<svg><rect x='10' y='10' width='-50' height='-20'/><unclosed".to_string(),
            "<svg viewBox='0 0 20 20'><circle cx='5' cy='5' r='-4'/><text x='1' y='10' font-size='0'>Tiny</text></svg>".to_string(),
        ];
        write_pptx_from_svgs(&edge_path, "Edge Deck", &malformed_svgs).unwrap();
        for i in 1..=3 {
            let sxml = read_zip_entry(&edge_path, &format!("ppt/slides/slide{i}.xml"));
            assert_valid_xml(&format!("edge slide{i}.xml"), &sxml);
            assert!(!sxml.contains("cx=\"-"), "negative cx in slide{i}: {sxml}");
            assert!(!sxml.contains("cy=\"-"), "negative cy in slide{i}: {sxml}");
        }
        let edge_back = read_pptx(&edge_path).unwrap();
        assert_eq!(edge_back.slides.len(), 3);
        assert_eq!(edge_back.slides[2].title, "Tiny");

        // Empty svg slice fallback
        let fallback_path = dir.join("fallback_svg.pptx");
        write_pptx_from_svgs(&fallback_path, "Fallback & <Title>", &[]).unwrap();
        let fb_back = read_pptx(&fallback_path).unwrap();
        assert_eq!(fb_back.slides.len(), 1);
        assert_eq!(fb_back.slides[0].title, "Fallback & <Title>");

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn office_tool_definitions_contract() {
        let defs = office_tool_definitions();
        let names: Vec<&str> = defs.iter().map(|d| d.name.as_str()).collect();
        assert_eq!(
            names,
            vec![
                "office_create_docx",
                "office_create_xlsx",
                "office_create_pptx",
                "office_create_pptx_from_svgs",
                "office_ppt_upsert_slide",
                "office_ppt_inspect_slide",
            ]
        );
        let upsert_def = defs
            .iter()
            .find(|d| d.name == "office_ppt_upsert_slide")
            .unwrap();
        assert_eq!(
            upsert_def.input_schema["required"],
            json!(["filename", "title", "slide_index", "slide_title"])
        );
        let inspect_def = defs
            .iter()
            .find(|d| d.name == "office_ppt_inspect_slide")
            .unwrap();
        assert_eq!(
            inspect_def.input_schema["required"],
            json!(["filename", "slide_index"])
        );
    }

    #[test]
    fn incremental_upsert_slide_in_deck_expand_replace_and_render() {
        let dir = make_temp_dir("ppt_upsert");
        let path = dir.join("incremental.pptx");

        let mut deck = PresentationModel {
            title: "Live Deck".into(),
            theme_bg: "#FAF9F5".into(),
            theme_accent: "#D97757".into(),
            slides: vec![],
            svg_slides: None,
        };

        // 1. Insert slide 1 with SVG
        let svg1 = r##"<svg viewBox="0 0 1280 720"><rect x="0" y="0" width="1280" height="720" fill="#FAF9F5"/><text x="80" y="120" font-size="44" font-weight="bold" fill="#1F1E1D">Slide One Cover</text></svg>"##;
        let idx1 = upsert_slide_in_deck(
            &mut deck,
            1,
            SlideModel {
                title: "Slide One Cover".into(),
                subtitle: None,
                bullets: vec![],
                notes: None,
                svg: Some(svg1.into()),
            },
        );
        assert_eq!(idx1, 1);
        assert_eq!(deck.slides.len(), 1);
        assert_eq!(deck.svg_slides.as_ref().unwrap().len(), 1);
        assert_eq!(deck.svg_slides.as_ref().unwrap()[0], svg1);

        // 2. Insert slide 2 as structured slide
        let idx2 = upsert_slide_in_deck(
            &mut deck,
            2,
            SlideModel {
                title: "Market Trends".into(),
                subtitle: Some("2026 Outlook".into()),
                bullets: vec!["AI adoption +60%".into()],
                notes: None,
                svg: None,
            },
        );
        assert_eq!(idx2, 2);
        assert_eq!(deck.slides.len(), 2);
        assert_eq!(deck.svg_slides.as_ref().unwrap()[1], "");

        // 3. Jump ahead to slide 4 (expands placeholder slide 3)
        let svg4 = r##"<svg viewBox="0 0 1280 720"><rect x="0" y="0" width="1280" height="720" fill="#FFFFFF"/><text x="80" y="120" font-size="40" fill="#1F1E1D">Roadmap 2027</text></svg>"##;
        let idx4 = upsert_slide_in_deck(
            &mut deck,
            4,
            SlideModel {
                title: "Roadmap 2027".into(),
                subtitle: None,
                bullets: vec![],
                notes: None,
                svg: Some(svg4.into()),
            },
        );
        assert_eq!(idx4, 4);
        assert_eq!(deck.slides.len(), 4);
        assert_eq!(deck.slides[2].title, "Slide 3");
        assert_eq!(deck.slides[3].title, "Roadmap 2027");

        // 4. Update slide 2 in-place with an upgraded SVG slide (preserving slides 1, 3, 4)
        let svg2_v2 = r##"<svg viewBox="0 0 1280 720"><rect x="0" y="0" width="1280" height="720" fill="#FAF9F5"/><text x="80" y="110" font-size="40" fill="#1F1E1D">Market Trends v2</text></svg>"##;
        let idx2_updated = upsert_slide_in_deck(
            &mut deck,
            2,
            SlideModel {
                title: "Market Trends v2".into(),
                subtitle: None,
                bullets: vec![],
                notes: Some("Updated after inspection".into()),
                svg: Some(svg2_v2.into()),
            },
        );
        assert_eq!(idx2_updated, 2);
        assert_eq!(deck.slides.len(), 4);
        assert_eq!(deck.slides[0].title, "Slide One Cover");
        assert_eq!(deck.slides[1].title, "Market Trends v2");
        assert_eq!(deck.slides[3].title, "Roadmap 2027");
        assert_eq!(deck.svg_slides.as_ref().unwrap()[1], svg2_v2);

        // 5. Write mixed SVG + structured deck with write_pptx and verify readback
        write_pptx(&path, &deck).unwrap();
        let back = read_pptx(&path).unwrap();
        assert_eq!(back.slides.len(), 4);
        assert_eq!(back.slides[0].title, "Slide One Cover");
        assert_eq!(back.slides[1].title, "Market Trends v2");
        assert_eq!(back.slides[2].title, "Slide 3");
        assert_eq!(back.slides[3].title, "Roadmap 2027");

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn inspect_slide_layout_clean_slide_passes_including_card_contrast() {
        // Dark canvas with light title AND dark text inside a white card (no false low-contrast!)
        let clean_svg = r##"<svg viewBox="0 0 1280 720">
            <rect x="0" y="0" width="1280" height="720" fill="#111827"/>
            <text x="80" y="100" font-size="44" font-weight="bold" fill="#FFFFFF">Q4 Executive Summary</text>
            <rect x="80" y="170" width="520" height="240" rx="16" fill="#FFFFFF"/>
            <text x="110" y="240" font-size="28" font-weight="bold" fill="#1F1E1D">ARR Growth: +68%</text>
            <text x="110" y="300" font-size="20" fill="#4B5563">Net retention reached 124% across enterprise.</text>
            <line x1="80" y1="130" x2="1200" y2="130" stroke="#D97757" stroke-width="3"/>
        </svg>"##;

        let report = inspect_slide_layout(&SlideModel {
            title: "Q4 Executive Summary".into(),
            subtitle: None,
            bullets: vec![],
            notes: None,
            svg: Some(clean_svg.into()),
        });
        assert!(report.passed, "unexpected warnings: {:?}", report.warnings);
        assert!(report.warnings.is_empty());
        assert!(report.has_svg);
        assert_eq!(report.text_node_count, 3);
        assert_eq!(report.element_count, 6); // 2 rects + 1 line + 3 texts
        assert!(report.summary.starts_with("PASS:"));

        // Clean structured slide also passes
        let structured = inspect_slide_layout(&SlideModel {
            title: "Architecture Overview".into(),
            subtitle: Some("Local-first Rust Core".into()),
            bullets: vec!["Fast SQLite storage".into(), "Native OOXML writer".into()],
            notes: None,
            svg: None,
        });
        assert!(structured.passed);
        assert!(!structured.has_svg);
        assert_eq!(structured.text_node_count, 4);
    }

    #[test]
    fn inspect_slide_layout_catches_oob_overflow_overlap_contrast_empty_and_density() {
        // 1. Out-of-bounds rect & circle
        let oob_svg = r##"<svg viewBox="0 0 1280 720">
            <rect x="0" y="0" width="1280" height="720" fill="#FFFFFF"/>
            <rect x="1100" y="200" width="300" height="120" fill="#F3F4F6"/>
            <circle cx="10" cy="700" r="40" fill="#D97757"/>
            <text x="80" y="100" font-size="36" fill="#111111">Bounds Check</text>
        </svg>"##;
        let oob = inspect_slide_layout(&SlideModel {
            title: "OOB".into(),
            subtitle: None,
            bullets: vec![],
            notes: None,
            svg: Some(oob_svg.into()),
        });
        assert!(!oob.passed);
        assert!(oob.warnings.iter().any(|w| w.contains("Out-of-bounds <rect>")));
        assert!(oob
            .warnings
            .iter()
            .any(|w| w.contains("Out-of-bounds <circle>")));

        // 2. Text overflow (long string + large font exceeding 1280 - x)
        let overflow_svg = r##"<svg viewBox="0 0 1280 720">
            <rect x="0" y="0" width="1280" height="720" fill="#FFFFFF"/>
            <text x="700" y="140" font-size="48" fill="#111111">This headline is way too long to fit inside the right half of the slide</text>
        </svg>"##;
        let ovf = inspect_slide_layout(&SlideModel {
            title: "Overflow".into(),
            subtitle: None,
            bullets: vec![],
            notes: None,
            svg: Some(overflow_svg.into()),
        });
        assert!(!ovf.passed);
        assert!(ovf.warnings.iter().any(|w| w.contains("Potential text overflow")));

        // 3. Overlapping <text> bounding boxes
        let overlap_svg = r##"<svg viewBox="0 0 1280 720">
            <rect x="0" y="0" width="1280" height="720" fill="#FFFFFF"/>
            <text x="100" y="200" font-size="36" fill="#111111">First Heading</text>
            <text x="120" y="208" font-size="36" fill="#111111">Colliding Text</text>
        </svg>"##;
        let ovl = inspect_slide_layout(&SlideModel {
            title: "Overlap".into(),
            subtitle: None,
            bullets: vec![],
            notes: None,
            svg: Some(overlap_svg.into()),
        });
        assert!(!ovl.passed);
        assert!(ovl.warnings.iter().any(|w| w.contains("Overlapping text nodes")));

        // 4. Low contrast (dark text on dark bg AND light text on light bg)
        let dark_on_dark = r##"<svg viewBox="0 0 1280 720">
            <rect x="0" y="0" width="1280" height="720" fill="#141414"/>
            <text x="80" y="120" font-size="32" fill="#222222">Unreadable Dark Text</text>
        </svg>"##;
        let lc1 = inspect_slide_layout(&SlideModel {
            title: "DarkOnDark".into(),
            subtitle: None,
            bullets: vec![],
            notes: None,
            svg: Some(dark_on_dark.into()),
        });
        assert!(!lc1.passed);
        assert!(lc1.warnings.iter().any(|w| w.contains("Low contrast")));

        let light_on_light = r##"<svg viewBox="0 0 1280 720">
            <rect x="0" y="0" width="1280" height="720" fill="#FFFFFF"/>
            <text x="80" y="120" font-size="32" fill="#E8E8E8">Washed Out Light Text</text>
        </svg>"##;
        let lc2 = inspect_slide_layout(&SlideModel {
            title: "LightOnLight".into(),
            subtitle: None,
            bullets: vec![],
            notes: None,
            svg: Some(light_on_light.into()),
        });
        assert!(!lc2.passed);
        assert!(lc2.warnings.iter().any(|w| w.contains("Low contrast")));

        // 5. Empty slide (both SVG with no text and empty structured slide)
        let empty_svg = inspect_slide_layout(&SlideModel {
            title: "Empty SVG".into(),
            subtitle: None,
            bullets: vec![],
            notes: None,
            svg: Some(r##"<svg viewBox="0 0 1280 720"><rect x="0" y="0" width="1280" height="720" fill="#FFFFFF"/></svg>"##.into()),
        });
        assert!(!empty_svg.passed);
        assert!(empty_svg.warnings.iter().any(|w| w.contains("Empty slide")));

        let empty_struct = inspect_slide_layout(&SlideModel {
            title: "   ".into(),
            subtitle: None,
            bullets: vec![],
            notes: None,
            svg: None,
        });
        assert!(!empty_struct.passed);
        assert!(empty_struct.warnings.iter().any(|w| w.contains("Empty slide")));

        // 6. Overly dense slide (> 140 words)
        let dense_words = (0..160)
            .map(|i| format!("word{i}"))
            .collect::<Vec<_>>()
            .join(" ");
        let dense = inspect_slide_layout(&SlideModel {
            title: "Wall of Text".into(),
            subtitle: None,
            bullets: vec![dense_words],
            notes: None,
            svg: None,
        });
        assert!(!dense.passed);
        assert!(dense.warnings.iter().any(|w| w.contains("Overly dense slide")));
        assert!(dense.summary.starts_with("NEEDS REVISION"));
    }

    #[test]
    fn hex_to_rgb_handles_multibyte_utf8_strings_without_panicking() {
        assert_eq!(hex_to_rgb("深蓝"), None);
        assert_eq!(hex_to_rgb("#深蓝"), None);
        assert_eq!(hex_to_rgb("1a2B3c"), Some((0x1a, 0x2b, 0x3c)));
        assert_eq!(hex_to_rgb("#FF00AA"), Some((0xff, 0x00, 0xaa)));
    }
}
