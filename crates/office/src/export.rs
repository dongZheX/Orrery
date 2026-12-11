use crate::{svg_pptx::write_pptx_from_svgs, write_pptx, PresentationModel, SlideModel};
use cr_core::{CoreError, Result};
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PresentationExportFormat {
    Pptx,
    Html,
    Markdown,
    Pdf,
}

impl PresentationExportFormat {
    pub fn parse(raw: &str) -> Result<Self> {
        match raw.trim().to_ascii_lowercase().as_str() {
            "pptx" | "powerpoint" | "ppt" => Ok(Self::Pptx),
            "html" | "htm" => Ok(Self::Html),
            "md" | "markdown" => Ok(Self::Markdown),
            "pdf" => Ok(Self::Pdf),
            other => Err(CoreError::Tool(format!(
                "Unsupported presentation export format '{other}'. Expected pptx, html, markdown, or pdf."
            ))),
        }
    }

    pub fn extension(self) -> &'static str {
        match self {
            Self::Pptx => "pptx",
            Self::Html => "html",
            Self::Markdown => "md",
            Self::Pdf => "pdf",
        }
    }
}

fn escape_html(s: &str) -> String {
    s.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
        .replace('\'', "&#39;")
}

fn is_dark_hex(hex: &str) -> bool {
    let clean = hex.trim().trim_start_matches('#');
    if clean.len() != 6 || !clean.bytes().all(|b| b.is_ascii_hexdigit()) {
        return false;
    }
    let r = u8::from_str_radix(&clean[0..2], 16).unwrap_or(250) as f32;
    let g = u8::from_str_radix(&clean[2..4], 16).unwrap_or(249) as f32;
    let b = u8::from_str_radix(&clean[4..6], 16).unwrap_or(245) as f32;
    let luma = (0.299 * r + 0.587 * g + 0.114 * b) / 255.0;
    luma < 0.5
}

fn slide_svg(deck: &PresentationModel, idx: usize) -> Option<&str> {
    if let Some(svg) = deck.slides.get(idx).and_then(|s| s.svg.as_deref())
        && svg.contains("<svg")
    {
        return Some(svg);
    }
    if let Some(svg) = deck.svg_slides.as_ref().and_then(|v| v.get(idx))
        && svg.contains("<svg")
    {
        return Some(svg.as_str());
    }
    None
}

fn extract_text_from_svg(svg: &str) -> Vec<String> {
    let mut out = Vec::new();
    let mut rest = svg;
    while let Some(start) = rest.find("<text") {
        let after_tag = &rest[start..];
        let next_byte = after_tag.as_bytes().get(5).copied();
        if !matches!(next_byte, Some(b'>' | b' ' | b'\t' | b'\n' | b'\r')) {
            rest = &after_tag[5..];
            continue;
        }
        let Some(gt) = after_tag.find('>') else {
            break;
        };
        let content_start = &after_tag[gt + 1..];
        let Some(end) = content_start.find("</text>") else {
            break;
        };
        let raw_inner = &content_start[..end];
        // Strip nested <tspan ...> tags cleanly
        let mut plain = String::new();
        let mut in_tag = false;
        for ch in raw_inner.chars() {
            match ch {
                '<' => in_tag = true,
                '>' => {
                    in_tag = false;
                    if !plain.ends_with(' ') && !plain.is_empty() {
                        plain.push(' ');
                    }
                }
                _ if !in_tag => plain.push(ch),
                _ => {}
            }
        }
        let cleaned = plain
            .replace("&amp;", "&")
            .replace("&lt;", "<")
            .replace("&gt;", ">")
            .replace("&quot;", "\"")
            .replace("&#39;", "'")
            .split_whitespace()
            .collect::<Vec<_>>()
            .join(" ");
        if !cleaned.is_empty() {
            out.push(cleaned);
        }
        rest = &content_start[end + 7..];
    }
    out
}

fn structured_slide_to_svg(slide: &SlideModel, deck: &PresentationModel, page_num: usize, total: usize) -> String {
    let bg = if deck.theme_bg.trim().is_empty() {
        "#FAF9F5"
    } else {
        deck.theme_bg.trim()
    };
    let accent = if deck.theme_accent.trim().is_empty() {
        "#D97757"
    } else {
        deck.theme_accent.trim()
    };
    let dark = is_dark_hex(bg);
    let fg = if dark { "#F4F4F0" } else { "#1A1A18" };
    let muted = if dark { "#B5B5AD" } else { "#5C5B57" };

    let mut bullets_svg = String::new();
    for (i, bullet) in slide.bullets.iter().take(7).enumerate() {
        let y = 265 + i * 56;
        bullets_svg.push_str(&format!(
            r#"  <circle cx="96" cy="{}" r="5" fill="{}"/>
  <text x="116" y="{}" font-family="-apple-system, BlinkMacSystemFont, PingFang SC, sans-serif" font-size="24" fill="{}">{}</text>
"#,
            y - 8,
            escape_html(accent),
            y,
            fg,
            escape_html(bullet)
        ));
    }

    let subtitle_svg = slide
        .subtitle
        .as_deref()
        .filter(|s| !s.trim().is_empty())
        .map(|sub| {
            format!(
                r#"  <text x="84" y="188" font-family="-apple-system, BlinkMacSystemFont, PingFang SC, sans-serif" font-size="24" fill="{}">{}</text>"#,
                muted,
                escape_html(sub.trim())
            )
        })
        .unwrap_or_default();

    format!(
        r##"<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1280 720" width="1280" height="720">
  <rect x="0" y="0" width="1280" height="720" fill="{bg}"/>
  <rect x="84" y="72" width="76" height="6" rx="3" fill="{accent}"/>
  <text x="84" y="142" font-family="-apple-system, BlinkMacSystemFont, PingFang SC, sans-serif" font-size="44" font-weight="700" fill="{fg}">{title}</text>
{subtitle_svg}
{bullets_svg}  <text x="84" y="676" font-family="-apple-system, BlinkMacSystemFont, PingFang SC, sans-serif" font-size="16" fill="{muted}">{deck_title}</text>
  <text x="1196" y="676" text-anchor="end" font-family="-apple-system, BlinkMacSystemFont, PingFang SC, sans-serif" font-size="16" fill="{muted}">{page_num} / {total}</text>
</svg>"##,
        bg = escape_html(bg),
        accent = escape_html(accent),
        fg = fg,
        muted = muted,
        title = escape_html(&slide.title),
        deck_title = escape_html(&deck.title),
        page_num = page_num,
        total = total,
    )
}

/// Export presentation as clean Marp / Slidev / Notion-compatible Markdown.
pub fn export_presentation_markdown(deck: &PresentationModel) -> String {
    let mut md = String::new();
    md.push_str(&format!("---\nmarp: true\ntheme: default\npaginate: true\ntitle: \"{}\"\n---\n\n", deck.title.replace('"', "\\\"")));

    let total = deck
        .slides
        .len()
        .max(deck.svg_slides.as_ref().map(|v| v.len()).unwrap_or(0))
        .max(1);

    for idx in 0..total {
        if idx > 0 {
            md.push_str("\n---\n\n");
        }
        let slide = deck.slides.get(idx);
        let svg = slide_svg(deck, idx);

        let extracted_svg_text = svg.map(extract_text_from_svg).unwrap_or_default();
        let title = slide
            .map(|s| s.title.trim())
            .filter(|t| !t.is_empty())
            .or_else(|| extracted_svg_text.first().map(|s| s.as_str()))
            .unwrap_or("未命名幻灯片");
        md.push_str(&format!("# {title}\n\n"));

        if let Some(sub) = slide.and_then(|s| s.subtitle.as_deref()).map(str::trim).filter(|s| !s.is_empty()) {
            md.push_str(&format!("## {sub}\n\n"));
        }

        let bullets = slide.map(|s| s.bullets.as_slice()).unwrap_or(&[]);
        if !bullets.is_empty() {
            for b in bullets {
                if !b.trim().is_empty() {
                    md.push_str(&format!("- {}\n", b.trim()));
                }
            }
            md.push('\n');
        } else if !extracted_svg_text.is_empty() {
            for line in &extracted_svg_text {
                if line != title {
                    md.push_str(&format!("- {line}\n"));
                }
            }
            md.push('\n');
        }

        if let Some(notes) = slide.and_then(|s| s.notes.as_deref()).map(str::trim).filter(|s| !s.is_empty()) {
            md.push_str(&format!("> **演讲备注**：{notes}\n\n"));
        }
    }

    md
}

/// Export presentation as a standalone, interactive HTML5 deck that also prints 1:1 as 16:9 PDF.
pub fn export_presentation_html(deck: &PresentationModel) -> String {
    let bg = if deck.theme_bg.trim().is_empty() {
        "#FAF9F5"
    } else {
        deck.theme_bg.trim()
    };
    let accent = if deck.theme_accent.trim().is_empty() {
        "#D97757"
    } else {
        deck.theme_accent.trim()
    };
    let dark = is_dark_hex(bg);
    let fg = if dark { "#F4F4F0" } else { "#1A1A18" };
    let muted = if dark { "#B5B5AD" } else { "#5C5B57" };

    let total = deck
        .slides
        .len()
        .max(deck.svg_slides.as_ref().map(|v| v.len()).unwrap_or(0))
        .max(1);

    let mut slides_html = String::new();
    for idx in 0..total {
        let slide = deck.slides.get(idx);
        let svg = slide_svg(deck, idx);
        let notes = slide
            .and_then(|s| s.notes.as_deref())
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or("");
        let active_cls = if idx == 0 { " active" } else { "" };

        slides_html.push_str(&format!(
            r#"<section class="slide{active_cls}" data-index="{idx}" data-notes="{}">"#,
            escape_html(notes)
        ));

        if let Some(svg_str) = svg {
            slides_html.push_str(r#"<div class="slide-svg-wrap">"#);
            slides_html.push_str(svg_str);
            slides_html.push_str("</div>");
        } else {
            let title = slide.map(|s| s.title.as_str()).unwrap_or("未命名幻灯片");
            let subtitle = slide
                .and_then(|s| s.subtitle.as_deref())
                .unwrap_or("")
                .trim();
            let bullets = slide.map(|s| s.bullets.as_slice()).unwrap_or(&[]);

            slides_html.push_str(&format!(
                r#"<div class="slide-structured" style="background:{bg};color:{fg};">
  <div class="accent-bar" style="background:{accent};"></div>
  <h1>{}</h1>"#,
                escape_html(title)
            ));
            if !subtitle.is_empty() {
                slides_html.push_str(&format!(
                    r#"<p class="subtitle" style="color:{muted};">{}</p>"#,
                    escape_html(subtitle)
                ));
            }
            if !bullets.is_empty() {
                slides_html.push_str("<ul>");
                for b in bullets {
                    slides_html.push_str(&format!(
                        r#"<li><span class="dot" style="background:{accent};"></span><span>{}</span></li>"#,
                        escape_html(b)
                    ));
                }
                slides_html.push_str("</ul>");
            }
            slides_html.push_str(&format!(
                r#"<footer style="color:{muted};"><span>{}</span><span>{} / {}</span></footer></div>"#,
                escape_html(&deck.title),
                idx + 1,
                total
            ));
        }

        slides_html.push_str("</section>\n");
    }

    format!(
        r##"<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<title>{title}</title>
<style>
  * {{ box-sizing: border-box; margin: 0; padding: 0; }}
  html, body {{
    width: 100%;
    height: 100%;
    background: #111318;
    font-family: -apple-system, BlinkMacSystemFont, "SF Pro Text", "PingFang SC", "Hiragino Sans GB", sans-serif;
    color: #F4F4F0;
    overflow: hidden;
  }}
  .deck-stage {{
    width: 100vw;
    height: 100vh;
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 24px 24px 68px;
  }}
  .slide {{
    display: none;
    width: min(1280px, calc(100vw - 48px), calc((100vh - 96px) * 16 / 9));
    aspect-ratio: 16 / 9;
    border-radius: 14px;
    overflow: hidden;
    box-shadow: 0 24px 70px rgba(0, 0, 0, 0.45);
    position: relative;
    background: {bg};
  }}
  .slide.active {{ display: block; }}
  .slide-svg-wrap {{
    width: 100%;
    height: 100%;
    display: flex;
    align-items: center;
    justify-content: center;
  }}
  .slide-svg-wrap svg {{
    width: 100%;
    height: 100%;
    display: block;
  }}
  .slide-structured {{
    width: 100%;
    height: 100%;
    padding: 6.5% 7%;
    display: flex;
    flex-direction: column;
  }}
  .accent-bar {{
    width: 64px;
    height: 5px;
    border-radius: 999px;
    margin-bottom: 22px;
  }}
  .slide-structured h1 {{
    font-size: clamp(24px, 3.2vw, 44px);
    font-weight: 700;
    line-height: 1.22;
    letter-spacing: -0.02em;
  }}
  .slide-structured .subtitle {{
    font-size: clamp(14px, 1.7vw, 22px);
    margin-top: 12px;
    line-height: 1.45;
  }}
  .slide-structured ul {{
    list-style: none;
    margin-top: 28px;
    display: flex;
    flex-direction: column;
    gap: 14px;
    font-size: clamp(14px, 1.65vw, 22px);
    line-height: 1.5;
  }}
  .slide-structured li {{
    display: flex;
    align-items: flex-start;
    gap: 12px;
  }}
  .slide-structured li .dot {{
    width: 8px;
    height: 8px;
    border-radius: 50%;
    margin-top: 0.48em;
    flex-shrink: 0;
  }}
  .slide-structured footer {{
    margin-top: auto;
    display: flex;
    justify-content: space-between;
    font-size: 13px;
    opacity: 0.78;
  }}
  .hud {{
    position: fixed;
    left: 50%;
    bottom: 16px;
    transform: translateX(-50%);
    display: flex;
    align-items: center;
    gap: 10px;
    padding: 7px 14px;
    border-radius: 999px;
    background: rgba(24, 26, 32, 0.88);
    border: 1px solid rgba(255, 255, 255, 0.14);
    backdrop-filter: blur(10px);
    font-size: 12px;
    z-index: 20;
  }}
  .hud button {{
    background: transparent;
    border: 1px solid rgba(255, 255, 255, 0.18);
    color: #F4F4F0;
    border-radius: 999px;
    padding: 4px 10px;
    cursor: pointer;
    font-size: 12px;
  }}
  .hud button:hover {{ background: rgba(255, 255, 255, 0.12); }}
  .hud .counter {{ font-variant-numeric: tabular-nums; opacity: 0.85; min-width: 48px; text-align: center; }}
  .notes-box {{
    position: fixed;
    right: 20px;
    bottom: 66px;
    max-width: 380px;
    padding: 12px 14px;
    border-radius: 12px;
    background: rgba(20, 22, 28, 0.94);
    border: 1px solid rgba(255, 255, 255, 0.14);
    font-size: 12px;
    line-height: 1.55;
    display: none;
    z-index: 20;
  }}
  .notes-box.open {{ display: block; }}

  @page {{
    size: 1280px 720px;
    margin: 0;
  }}
  @media print {{
    html, body {{
      width: 1280px;
      height: auto;
      background: #ffffff;
      overflow: visible;
      -webkit-print-color-adjust: exact !important;
      print-color-adjust: exact !important;
    }}
    .deck-stage {{
      display: block;
      width: 1280px;
      height: auto;
      padding: 0;
    }}
    .slide {{
      display: block !important;
      width: 1280px !important;
      height: 720px !important;
      aspect-ratio: auto;
      border-radius: 0 !important;
      box-shadow: none !important;
      page-break-after: always;
      break-after: page;
      overflow: hidden;
    }}
    .slide:last-child {{
      page-break-after: auto;
      break-after: auto;
    }}
    .hud, .notes-box {{ display: none !important; }}
  }}
</style>
</head>
<body>
  <main class="deck-stage">
    {slides_html}
  </main>
  <div id="notesBox" class="notes-box"></div>
  <nav class="hud" aria-label="演示控制">
    <button type="button" id="prevBtn">← 上一页</button>
    <span class="counter" id="counter">1 / {total}</span>
    <button type="button" id="nextBtn">下一页 →</button>
    <button type="button" id="notesBtn">备注 (N)</button>
    <button type="button" id="fsBtn">全屏 (F)</button>
    <button type="button" id="printBtn">打印 / 存为 PDF</button>
  </nav>
<script>
  const slides = Array.from(document.querySelectorAll('.slide'));
  const counter = document.getElementById('counter');
  const notesBox = document.getElementById('notesBox');
  let cur = 0;
  function show(i) {{
    cur = Math.max(0, Math.min(slides.length - 1, i));
    slides.forEach((s, idx) => s.classList.toggle('active', idx === cur));
    counter.textContent = (cur + 1) + ' / ' + slides.length;
    const note = slides[cur]?.getAttribute('data-notes') || '';
    notesBox.textContent = note ? ('演讲备注：' + note) : '当前页暂无演讲备注';
  }}
  document.getElementById('prevBtn').onclick = () => show(cur - 1);
  document.getElementById('nextBtn').onclick = () => show(cur + 1);
  document.getElementById('notesBtn').onclick = () => notesBox.classList.toggle('open');
  document.getElementById('fsBtn').onclick = () => {{
    if (!document.fullscreenElement) document.documentElement.requestFullscreen?.();
    else document.exitFullscreen?.();
  }};
  document.getElementById('printBtn').onclick = () => window.print();
  window.addEventListener('keydown', (e) => {{
    if (e.key === 'ArrowRight' || e.key === ' ' || e.key === 'PageDown') {{ e.preventDefault(); show(cur + 1); }}
    else if (e.key === 'ArrowLeft' || e.key === 'PageUp') {{ e.preventDefault(); show(cur - 1); }}
    else if (e.key === 'f' || e.key === 'F') {{ document.getElementById('fsBtn').click(); }}
    else if (e.key === 'n' || e.key === 'N') {{ notesBox.classList.toggle('open'); }}
  }});
  show(0);
</script>
</body>
</html>"##,
        title = escape_html(&deck.title),
        bg = escape_html(bg),
        total = total,
    )
}

/// Export presentation to `.pptx`, preserving full SVG vector fidelity when slides contain SVG.
pub fn export_presentation_pptx(path: impl AsRef<Path>, deck: &PresentationModel) -> Result<()> {
    let total = deck
        .slides
        .len()
        .max(deck.svg_slides.as_ref().map(|v| v.len()).unwrap_or(0));
    let has_any_svg = (0..total).any(|idx| slide_svg(deck, idx).is_some());

    if has_any_svg && total > 0 {
        let mut svgs = Vec::with_capacity(total);
        for idx in 0..total {
            if let Some(svg) = slide_svg(deck, idx) {
                svgs.push(svg.to_string());
            } else if let Some(slide) = deck.slides.get(idx) {
                svgs.push(structured_slide_to_svg(slide, deck, idx + 1, total));
            }
        }
        return write_pptx_from_svgs(path, &deck.title, &svgs);
    }

    write_pptx(path, deck)
}

fn find_chromium_binary() -> Option<PathBuf> {
    let candidates = [
        "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
        "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
        "/Applications/Brave Browser.app/Contents/MacOS/Brave Browser",
        "/Applications/Chromium.app/Contents/MacOS/Chromium",
        "/usr/bin/google-chrome",
        "/usr/bin/chromium",
        "/usr/bin/chromium-browser",
    ];
    for c in candidates {
        let p = PathBuf::from(c);
        if p.exists() {
            return Some(p);
        }
    }
    None
}

/// Render an HTML document to a vector-crisp PDF using headless Chrome/Edge/Chromium.
pub fn render_html_to_pdf(html: &str, out_path: impl AsRef<Path>) -> Result<()> {
    let out_path = out_path.as_ref();
    if let Some(parent) = out_path.parent()
        && !parent.as_os_str().is_empty()
    {
        fs::create_dir_all(parent)?;
    }

    let browser = find_chromium_binary().ok_or_else(|| {
        CoreError::Tool(
            "未检测到 Chrome / Edge 浏览器，无法直接渲染 PDF（可先导出为 HTML 后在浏览器中「打印 → 存为 PDF」）".into(),
        )
    })?;

    static COUNTER: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
    let seq = COUNTER.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    let stamp = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let tmp_dir = std::env::temp_dir().join(format!(
        "cr_pdf_export_{}_{}_{}",
        std::process::id(),
        stamp,
        seq
    ));
    fs::create_dir_all(&tmp_dir)?;
    let tmp_html = tmp_dir.join("deck.html");
    let user_data = tmp_dir.join("profile");
    fs::write(&tmp_html, html)?;

    let abs_out = if out_path.is_absolute() {
        out_path.to_path_buf()
    } else {
        std::env::current_dir()?.join(out_path)
    };

    let file_url = format!("file://{}", tmp_html.to_string_lossy());
    let output = Command::new(&browser)
        .args([
            "--headless=new",
            "--disable-gpu",
            "--no-first-run",
            "--no-default-browser-check",
            "--disable-extensions",
            "--no-pdf-header-footer",
            &format!("--user-data-dir={}", user_data.to_string_lossy()),
            &format!("--print-to-pdf={}", abs_out.to_string_lossy()),
            &file_url,
        ])
        .output();

    let _ = fs::remove_dir_all(&tmp_dir);

    let out = output.map_err(|e| CoreError::Tool(format!("启动 PDF 渲染进程失败: {e}")))?;
    if !out.status.success() || !abs_out.exists() {
        let stderr = String::from_utf8_lossy(&out.stderr);
        return Err(CoreError::Tool(format!(
            "PDF 导出失败 (exit {:?}): {}",
            out.status.code(),
            stderr.chars().take(320).collect::<String>()
        )));
    }
    Ok(())
}

/// Export presentation in any supported format (`pptx`, `html`, `markdown`, `pdf`).
pub fn export_presentation(
    deck: &PresentationModel,
    format: PresentationExportFormat,
    out_path: impl AsRef<Path>,
) -> Result<u64> {
    let out_path = out_path.as_ref();
    if let Some(parent) = out_path.parent()
        && !parent.as_os_str().is_empty()
    {
        fs::create_dir_all(parent)?;
    }

    match format {
        PresentationExportFormat::Pptx => export_presentation_pptx(out_path, deck)?,
        PresentationExportFormat::Html => {
            let html = export_presentation_html(deck);
            fs::write(out_path, html)?;
        }
        PresentationExportFormat::Markdown => {
            let md = export_presentation_markdown(deck);
            fs::write(out_path, md)?;
        }
        PresentationExportFormat::Pdf => {
            let html = export_presentation_html(deck);
            render_html_to_pdf(&html, out_path)?;
        }
    }

    let size = fs::metadata(out_path).map(|m| m.len()).unwrap_or(0);
    Ok(size)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample_deck_with_svg() -> PresentationModel {
        let svg1 = r##"<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1280 720"><rect x="0" y="0" width="1280" height="720" fill="#0F172A"/><text x="80" y="160" font-size="48" fill="#F8FAFC">大模型后训练演进</text><text x="80" y="240" font-size="24" fill="#94A3B8">SFT 到 RLVR 的范式跃迁</text></svg>"##.to_string();
        PresentationModel {
            title: "大模型后训练分享".into(),
            theme_bg: "#0F172A".into(),
            theme_accent: "#D97757".into(),
            slides: vec![
                SlideModel {
                    title: "大模型后训练演进".into(),
                    subtitle: Some("SFT 到 RLVR 的范式跃迁".into()),
                    bullets: vec![],
                    notes: Some("开场介绍背景".into()),
                    svg: Some(svg1.clone()),
                },
                SlideModel {
                    title: "核心结论".into(),
                    subtitle: Some("三大关键杠杆".into()),
                    bullets: vec![
                        "高质量验证器决定上限".into(),
                        "长思维链带来推理涌现".into(),
                    ],
                    notes: Some("强调数据飞轮".into()),
                    svg: None,
                },
            ],
            svg_slides: Some(vec![svg1, String::new()]),
        }
    }

    #[test]
    fn export_html_and_markdown_include_all_slides_and_notes() {
        let deck = sample_deck_with_svg();

        let md = export_presentation_markdown(&deck);
        assert!(md.contains("marp: true"));
        assert!(md.contains("# 大模型后训练演进"));
        assert!(md.contains("SFT 到 RLVR 的范式跃迁"));
        assert!(md.contains("- 高质量验证器决定上限"));
        assert!(md.contains("演讲备注"));

        let html = export_presentation_html(&deck);
        assert!(html.contains("<svg"));
        assert!(html.contains("大模型后训练演进"));
        assert!(html.contains("高质量验证器决定上限"));
        assert!(html.contains("@media print"));
        assert!(html.contains("size: 1280px 720px"));
    }

    #[test]
    fn export_pptx_and_pdf_produce_valid_files() {
        use std::io::Read;

        let deck = sample_deck_with_svg();
        let keep_dir = std::env::var("CR_QA_EXPORT_DIR").ok().map(PathBuf::from);
        let base = keep_dir.clone().unwrap_or_else(|| {
            std::env::temp_dir().join(format!("cr_office_export_test_{}", uuid::Uuid::new_v4()))
        });
        fs::create_dir_all(&base).unwrap();

        let pptx_path = base.join("deck.pptx");
        let pptx_size =
            export_presentation(&deck, PresentationExportFormat::Pptx, &pptx_path).unwrap();
        assert!(pptx_size > 1000);
        let bytes = fs::read(&pptx_path).unwrap();
        assert_eq!(&bytes[0..2], b"PK");
        let mut archive = zip::ZipArchive::new(fs::File::open(&pptx_path).unwrap()).unwrap();
        let mut pres_xml = String::new();
        archive
            .by_name("ppt/presentation.xml")
            .expect("ppt/presentation.xml missing")
            .read_to_string(&mut pres_xml)
            .unwrap();
        assert!(pres_xml.contains("rId1") && pres_xml.contains("rId2"));
        let mut slide1_xml = String::new();
        archive
            .by_name("ppt/slides/slide1.xml")
            .expect("ppt/slides/slide1.xml missing")
            .read_to_string(&mut slide1_xml)
            .unwrap();
        assert!(slide1_xml.contains("<p:sp>") && slide1_xml.contains("大模型后训练演进"));
        let mut slide2_xml = String::new();
        archive
            .by_name("ppt/slides/slide2.xml")
            .expect("ppt/slides/slide2.xml missing")
            .read_to_string(&mut slide2_xml)
            .unwrap();
        assert!(slide2_xml.contains("<p:sp>") && slide2_xml.contains("核心结论"));
        assert!(slide2_xml.contains("高质量验证器决定上限"));

        let html_path = base.join("deck.html");
        let html_size =
            export_presentation(&deck, PresentationExportFormat::Html, &html_path).unwrap();
        assert!(html_size > 500);
        let html_str = fs::read_to_string(&html_path).unwrap();
        assert!(html_str.starts_with("<!DOCTYPE html>"));
        assert!(html_str.contains("<svg") && html_str.contains("ArrowRight") && html_str.contains("ArrowLeft"));

        let md_path = base.join("deck.md");
        let md_size =
            export_presentation(&deck, PresentationExportFormat::Markdown, &md_path).unwrap();
        assert!(md_size > 50);
        let md_str = fs::read_to_string(&md_path).unwrap();
        assert!(md_str.starts_with("---\nmarp: true"));
        assert!(md_str.contains("# 大模型后训练演进") && md_str.contains("# 核心结论"));

        if find_chromium_binary().is_some() {
            let pdf_path = base.join("deck.pdf");
            let pdf_size =
                export_presentation(&deck, PresentationExportFormat::Pdf, &pdf_path).unwrap();
            assert!(pdf_size > 1000);
            let pdf_bytes = fs::read(&pdf_path).unwrap();
            assert_eq!(&pdf_bytes[0..5], b"%PDF-");
            let pdf_lossy = String::from_utf8_lossy(&pdf_bytes);
            let page_count = pdf_lossy
                .match_indices("/Type /Page")
                .filter(|&(idx, _)| {
                    !pdf_lossy[idx + "/Type /Page".len()..].starts_with('s')
                })
                .count();
            assert_eq!(page_count, 2, "expected exact 2 PDF pages for 2-slide deck");
        }

        if keep_dir.is_none() {
            let _ = fs::remove_dir_all(&base);
        }
    }

    #[test]
    fn svg_only_deck_markdown_uses_first_text_as_title_and_ignores_textpath() {
        let svg1 = r##"<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1280 720"><defs><path id="p" d="M0,0 L100,100"/></defs><textPath href="#p">ignored</textPath><text x="80" y="140" font-size="44" fill="#111111">季度增长复盘</text><text x="80" y="220" font-size="24" fill="#333333"><tspan>核心指标</tspan><tspan>同比 +42%</tspan></text></svg>"##.to_string();
        let deck = PresentationModel {
            title: "复盘 Deck".into(),
            theme_bg: "#FAF9F5".into(),
            theme_accent: "#D97757".into(),
            slides: Vec::new(),
            svg_slides: Some(vec![svg1]),
        };
        let md = export_presentation_markdown(&deck);
        assert!(md.contains("# 季度增长复盘"), "expected SVG title, got:\n{md}");
        assert!(!md.contains("未命名幻灯片"));
        assert!(md.contains("核心指标 同比 +42%"));
        assert!(!md.contains("ignored"));
    }

    #[test]
    fn is_dark_hex_handles_multibyte_utf8_strings_without_panicking() {
        assert!(!is_dark_hex("深蓝"));
        assert!(!is_dark_hex("#深蓝"));
        assert!(!is_dark_hex("FFFFFF"));
        assert!(is_dark_hex("#111111"));
        assert!(is_dark_hex("000000"));
    }
}
