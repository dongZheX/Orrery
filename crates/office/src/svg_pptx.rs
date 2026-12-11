use cr_core::{CoreError, Result};
use quick_xml::events::Event;
use quick_xml::Reader;
use std::fs::{self, File};
use std::io::Write;
use std::path::Path;
use zip::write::SimpleFileOptions;
use zip::ZipWriter;

/// Native 16:9 PowerPoint slide dimensions in EMUs (1280x720 SVG -> 12192000x6858000 EMU).
const SLIDE_W_EMU: f64 = 12_192_000.0;
const SLIDE_H_EMU: f64 = 6_858_000.0;
const DEFAULT_VB_W: f64 = 1280.0;
const DEFAULT_VB_H: f64 = 720.0;

fn xml_escape(s: &str) -> String {
    s.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
        .replace('\'', "&apos;")
}

pub(crate) fn parse_hex_color(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    if trimmed.eq_ignore_ascii_case("none") || trimmed.eq_ignore_ascii_case("transparent") {
        return None;
    }
    let hex = trimmed.strip_prefix('#').unwrap_or(trimmed);
    if hex.len() == 6 && hex.chars().all(|c| c.is_ascii_hexdigit()) {
        return Some(hex.to_uppercase());
    }
    if hex.len() == 3 && hex.chars().all(|c| c.is_ascii_hexdigit()) {
        let mut out = String::with_capacity(6);
        for c in hex.chars() {
            out.push(c);
            out.push(c);
        }
        return Some(out.to_uppercase());
    }
    match trimmed.to_lowercase().as_str() {
        "white" => Some("FFFFFF".into()),
        "black" => Some("000000".into()),
        "red" => Some("DC2626".into()),
        "blue" => Some("2563EB".into()),
        "green" => Some("16A34A".into()),
        "gray" | "grey" => Some("6B7280".into()),
        _ => None,
    }
}

pub(crate) fn parse_f64(s: Option<&str>, fallback: f64) -> f64 {
    s.and_then(|v| {
        v.trim()
            .trim_end_matches("px")
            .trim_end_matches("pt")
            .parse::<f64>()
            .ok()
    })
    .unwrap_or(fallback)
}

pub(crate) fn get_attr(attrs: &[(String, String)], name: &str) -> Option<String> {
    attrs
        .iter()
        .find(|(k, _)| k.eq_ignore_ascii_case(name))
        .map(|(_, v)| v.clone())
}

/// PPTMaster-inspired SVG-to-Native-DrawingML compiler.
/// Translates LLM-designed 1280x720 SVG slides (`<rect>`, `<circle>`, `<ellipse>`, `<line>`, `<text>`)
/// directly into natively editable PowerPoint vector shapes & text boxes in `.pptx`.
pub fn write_pptx_from_svgs(path: impl AsRef<Path>, title: &str, svgs: &[String]) -> Result<()> {
    let path = path.as_ref();
    if let Some(parent) = path.parent()
        && !parent.as_os_str().is_empty()
    {
        fs::create_dir_all(parent)?;
    }
    let file = File::create(path)?;
    let mut zip = ZipWriter::new(file);
    let opts = SimpleFileOptions::default().compression_method(zip::CompressionMethod::Deflated);

    let slide_count = svgs.len().max(1);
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

    let fallback = vec![format!(
        r##"<svg viewBox="0 0 1280 720"><rect x="0" y="0" width="1280" height="720" fill="#FAF9F5"/><text x="80" y="140" font-size="44" font-weight="bold" fill="#1F1E1D">{}</text></svg>"##,
        xml_escape(title)
    )];
    let effective = if svgs.is_empty() { &fallback } else { svgs };

    for (idx, svg) in effective.iter().enumerate() {
        let slide_xml = translate_svg_to_slide_xml(svg);
        zip.start_file(format!("ppt/slides/slide{}.xml", idx + 1), opts)
            .map_err(|e| CoreError::Tool(e.to_string()))?;
        zip.write_all(slide_xml.as_bytes())?;
    }

    zip.finish().map_err(|e| CoreError::Tool(e.to_string()))?;
    Ok(())
}

pub(crate) fn translate_svg_to_slide_xml(svg: &str) -> String {
    let mut reader = Reader::from_str(svg);
    let mut vb_w = DEFAULT_VB_W;
    let mut vb_h = DEFAULT_VB_H;
    let mut shapes_xml = String::new();
    let mut next_id: u32 = 2;

    let mut active_text: Option<(Vec<(String, String)>, String)> = None;
    let mut pending_tspan_sep = false;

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

    let emit_shape = |tag: &str,
                      attrs: &[(String, String)],
                      vb_w: f64,
                      vb_h: f64,
                      next_id: &mut u32,
                      out: &mut String| {
        let sx = SLIDE_W_EMU / vb_w;
        let sy = SLIDE_H_EMU / vb_h;

        match tag {
            "rect" => {
                let x = (parse_f64(get_attr(attrs, "x").as_deref(), 0.0) * sx).round() as i64;
                let y = (parse_f64(get_attr(attrs, "y").as_deref(), 0.0) * sy).round() as i64;
                let w = ((parse_f64(get_attr(attrs, "width").as_deref(), 100.0) * sx).round() as i64).max(0);
                let h = ((parse_f64(get_attr(attrs, "height").as_deref(), 60.0) * sy).round() as i64).max(0);
                let rx = parse_f64(get_attr(attrs, "rx").as_deref(), 0.0);
                let prst = if rx > 1.0 { "roundRect" } else { "rect" };
                let fill_xml = get_attr(attrs, "fill")
                    .and_then(|c| parse_hex_color(&c))
                    .map(|hex| format!(r#"<a:solidFill><a:srgbClr val="{hex}"/></a:solidFill>"#))
                    .unwrap_or_else(|| "<a:noFill/>".into());
                let stroke_xml = get_attr(attrs, "stroke")
                    .and_then(|c| parse_hex_color(&c))
                    .map(|hex| {
                        let sw = ((parse_f64(get_attr(attrs, "stroke-width").as_deref(), 1.0)
                            * 12700.0) as i64)
                            .max(0);
                        format!(
                            r#"<a:ln w="{sw}"><a:solidFill><a:srgbClr val="{hex}"/></a:solidFill></a:ln>"#
                        )
                    })
                    .unwrap_or_default();

                let id = *next_id;
                *next_id += 1;
                out.push_str(&format!(
                    r#"<p:sp><p:nvSpPr><p:cNvPr id="{id}" name="Rect{id}"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr><p:spPr><a:xfrm><a:off x="{x}" y="{y}"/><a:ext cx="{w}" cy="{h}"/></a:xfrm><a:prstGeom prst="{prst}"><a:avLst/></a:prstGeom>{fill_xml}{stroke_xml}</p:spPr></p:sp>"#
                ));
            }
            "circle" | "ellipse" => {
                let cx = parse_f64(get_attr(attrs, "cx").as_deref(), 0.0);
                let cy = parse_f64(get_attr(attrs, "cy").as_deref(), 0.0);
                let rx = if tag == "circle" {
                    parse_f64(get_attr(attrs, "r").as_deref(), 24.0)
                } else {
                    parse_f64(get_attr(attrs, "rx").as_deref(), 32.0)
                }
                .max(0.0);
                let ry = if tag == "circle" {
                    rx
                } else {
                    parse_f64(get_attr(attrs, "ry").as_deref(), 24.0).max(0.0)
                };
                let x = ((cx - rx) * sx).round() as i64;
                let y = ((cy - ry) * sy).round() as i64;
                let w = ((rx * 2.0 * sx).round() as i64).max(0);
                let h = ((ry * 2.0 * sy).round() as i64).max(0);
                let fill_xml = get_attr(attrs, "fill")
                    .and_then(|c| parse_hex_color(&c))
                    .map(|hex| format!(r#"<a:solidFill><a:srgbClr val="{hex}"/></a:solidFill>"#))
                    .unwrap_or_else(|| "<a:noFill/>".into());
                let id = *next_id;
                *next_id += 1;
                out.push_str(&format!(
                    r#"<p:sp><p:nvSpPr><p:cNvPr id="{id}" name="Ellipse{id}"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr><p:spPr><a:xfrm><a:off x="{x}" y="{y}"/><a:ext cx="{w}" cy="{h}"/></a:xfrm><a:prstGeom prst="ellipse"><a:avLst/></a:prstGeom>{fill_xml}</p:spPr></p:sp>"#
                ));
            }
            "line" => {
                let x1 = parse_f64(get_attr(attrs, "x1").as_deref(), 0.0);
                let y1 = parse_f64(get_attr(attrs, "y1").as_deref(), 0.0);
                let x2 = parse_f64(get_attr(attrs, "x2").as_deref(), 100.0);
                let y2 = parse_f64(get_attr(attrs, "y2").as_deref(), y1);
                let x = (x1.min(x2) * sx).round() as i64;
                let y = (y1.min(y2) * sy).round() as i64;
                let w = (((x2 - x1).abs().max(1.0) * sx).round() as i64).max(0);
                let h = (((y2 - y1).abs().max(1.0) * sy).round() as i64).max(0);
                let hex = get_attr(attrs, "stroke")
                    .and_then(|c| parse_hex_color(&c))
                    .unwrap_or_else(|| "93918A".into());
                let sw = ((parse_f64(get_attr(attrs, "stroke-width").as_deref(), 2.0) * 12700.0)
                    as i64)
                    .max(0);
                let id = *next_id;
                *next_id += 1;
                out.push_str(&format!(
                    r#"<p:cxnSp><p:nvCxnSpPr><p:cNvPr id="{id}" name="Line{id}"/><p:cNvCxnSpPr/><p:nvPr/></p:nvCxnSpPr><p:spPr><a:xfrm><a:off x="{x}" y="{y}"/><a:ext cx="{w}" cy="{h}"/></a:xfrm><a:prstGeom prst="line"><a:avLst/></a:prstGeom><a:ln w="{sw}"><a:solidFill><a:srgbClr val="{hex}"/></a:solidFill></a:ln></p:spPr></p:cxnSp>"#
                ));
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
                    if let Some(vb) = get_attr(&attrs, "viewBox") {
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
                    pending_tspan_sep = false;
                } else if tag == "tspan" {
                    if let Some((_, ref buf)) = active_text
                        && !buf.is_empty()
                        && !buf.ends_with(char::is_whitespace)
                    {
                        pending_tspan_sep = true;
                    }
                } else {
                    emit_shape(&tag, &attrs, vb_w, vb_h, &mut next_id, &mut shapes_xml);
                }
            }
            Ok(Event::Empty(e)) => {
                let tag = String::from_utf8_lossy(e.local_name().as_ref()).to_lowercase();
                let attrs = collect_attrs(&e);
                emit_shape(&tag, &attrs, vb_w, vb_h, &mut next_id, &mut shapes_xml);
            }
            Ok(Event::Text(t)) => {
                if let Some((_, ref mut buf)) = active_text {
                    let s = t.unescape().unwrap_or_default();
                    if pending_tspan_sep && !s.is_empty() {
                        if !s.starts_with(char::is_whitespace) {
                            buf.push(' ');
                        }
                        pending_tspan_sep = false;
                    }
                    buf.push_str(&s);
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
                    && let Some((attrs, text)) = active_text.take()
                {
                    let trimmed = text.trim();
                    if !trimmed.is_empty() {
                        let sx = SLIDE_W_EMU / vb_w;
                        let sy = SLIDE_H_EMU / vb_h;
                        let font_px = parse_f64(get_attr(&attrs, "font-size").as_deref(), 22.0)
                            .max(1.0);
                        let sz_hundredths =
                            (((font_px * 0.75) * 100.0).round() as i64).clamp(100, 400_000);
                        let raw_x = parse_f64(get_attr(&attrs, "x").as_deref(), 60.0);
                        let raw_y = parse_f64(get_attr(&attrs, "y").as_deref(), 80.0);
                        let anchor = get_attr(&attrs, "text-anchor").unwrap_or_default();
                        let max_w = (vb_w - 40.0).max(vb_w * 0.8).max(1.0);
                        let min_w = 320.0_f64.min(max_w);
                        let (x_svg, box_w_svg) = match anchor.as_str() {
                            "middle" => {
                                let avail = (raw_x.min(vb_w - raw_x) * 2.0).max(min_w).min(max_w);
                                let left = (raw_x - avail / 2.0).clamp(16.0, (vb_w - avail).max(0.0));
                                (left, avail)
                            }
                            "end" => {
                                let avail = raw_x.max(min_w).min(max_w);
                                let left = (raw_x - avail).clamp(16.0, (vb_w - avail).max(0.0));
                                (left, avail)
                            }
                            _ => {
                                let avail = (vb_w - raw_x).max(min_w).min(max_w);
                                (raw_x.clamp(0.0, (vb_w - avail).max(0.0)), avail)
                            }
                        };
                        let x = (x_svg * sx).round() as i64;
                        let y = ((raw_y - font_px * 0.9).max(0.0) * sy).round() as i64;
                        let w = ((box_w_svg * sx).round() as i64).max(1);
                        let h = (((font_px * 1.8) * sy).round() as i64).max(1);
                        let color_hex = get_attr(&attrs, "fill")
                            .and_then(|c| parse_hex_color(&c))
                            .unwrap_or_else(|| "1F1E1D".into());
                        let bold = get_attr(&attrs, "font-weight")
                            .map(|w| w == "bold" || w == "700" || w == "600")
                            .unwrap_or(false);
                        let algn = match anchor.as_str() {
                            "middle" => "ctr",
                            "end" => "r",
                            _ => "l",
                        };
                        let id = next_id;
                        next_id += 1;
                        shapes_xml.push_str(&format!(
                            r#"<p:sp><p:nvSpPr><p:cNvPr id="{id}" name="Text{id}"/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr><p:spPr><a:xfrm><a:off x="{x}" y="{y}"/><a:ext cx="{w}" cy="{h}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:noFill/></p:spPr><p:txBody><a:bodyPr wrap="square"/><a:lstStyle/><a:p><a:pPr algn="{algn}"/><a:r><a:rPr lang="en-US" sz="{sz_hundredths}" b="{}" dirty="0"><a:solidFill><a:srgbClr val="{color_hex}"/></a:solidFill></a:rPr><a:t>{}</a:t></a:r></a:p></p:txBody></p:sp>"#,
                            if bold { "1" } else { "0" },
                            xml_escape(trimmed)
                        ));
                    }
                }
            }
            Ok(Event::Eof) | Err(_) => break,
            _ => {}
        }
    }

    format!(
        r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:sld xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"
       xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"
       xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">
  <p:cSld>
    <p:spTree>
      <p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>
      <p:grpSpPr/>
      {shapes_xml}
    </p:spTree>
  </p:cSld>
</p:sld>"#
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn end_anchored_text_stays_within_slide_bounds_and_tspans_keep_spaces() {
        let svg = r##"<svg viewBox="0 0 1280 720" xmlns="http://www.w3.org/2000/svg">
            <text x="1196" y="676" text-anchor="end" font-size="16" fill="#5C5B57">1 / 3</text>
            <text x="80" y="160" font-size="32" fill="#1A1A18"><tspan>Alpha</tspan><tspan>Beta</tspan></text>
        </svg>"##;
        let xml = translate_svg_to_slide_xml(svg);
        assert!(xml.contains("algn=\"r\""));
        assert!(xml.contains("Alpha Beta"), "expected space between tspans, got:\n{xml}");

        // Parse x and cx of the first text shape (the end-anchored page number)
        let off_start = xml.find(r#"<a:off x=""#).unwrap() + 10;
        let off_end = xml[off_start..].find('"').unwrap();
        let x: i64 = xml[off_start..off_start + off_end].parse().unwrap();

        let ext_start = xml.find(r#"<a:ext cx=""#).unwrap() + 11;
        let ext_end = xml[ext_start..].find('"').unwrap();
        let cx: i64 = xml[ext_start..ext_start + ext_end].parse().unwrap();

        assert!(x >= 0, "x={x} must be >= 0");
        assert!(
            x + cx <= SLIDE_W_EMU as i64,
            "end-anchored text box x+cx={} must stay within slide width {}",
            x + cx,
            SLIDE_W_EMU as i64
        );
    }
}
