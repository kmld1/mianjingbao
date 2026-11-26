//! F38 简历/JD 文件导入：Rust 侧校验文件类型、大小与文本，不执行文件内容。
//!
//! 支持 TXT/Markdown/DOCX/PDF；前端只上传字节与文件名，不获得任意文件系统能力。

use std::io::Read;
use std::path::Path;

use base64::Engine;
use quick_xml::{Reader, escape::resolve_xml_entity, events::Event};
use serde::{Deserialize, Serialize};

use crate::error::AppError;

mod pdf;
pub(crate) use pdf::worker;

const MAX_BYTES: usize = 10 * 1024 * 1024;
const MAX_DOCX_XML_BYTES: u64 = 16 * 1024 * 1024;
const MAX_TEXT_CHARS: usize = 500_000;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ParsedImportFile {
    pub file_name: String,
    pub extension: String,
    pub text: String,
    pub chars: usize,
    pub bytes: usize,
    pub truncated: bool,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ParseImportBytesInput {
    pub file_name: String,
    pub data_base64: String,
}

fn extension_of(file_name: &str) -> Result<String, AppError> {
    let name = Path::new(file_name)
        .file_name()
        .and_then(|name| name.to_str())
        .ok_or_else(|| AppError::validation("文件名无效。"))?;
    if name.chars().count() > 200 {
        return Err(AppError::validation("文件名过长。"));
    }
    let extension = name
        .rsplit_once('.')
        .map(|(_, ext)| ext.to_ascii_lowercase())
        .unwrap_or_default();
    match extension.as_str() {
        "txt" | "md" | "markdown" | "docx" | "pdf" => Ok(extension),
        "doc" => Err(AppError::validation(
            "暂不支持 .doc 老格式，请另存为 .docx 或 PDF 后导入。",
        )),
        _ => Err(AppError::validation(
            "暂不支持该格式，请上传 PDF、DOCX、MD 或 TXT。",
        )),
    }
}

fn clean_name(file_name: &str) -> String {
    Path::new(file_name)
        .file_name()
        .and_then(|name| name.to_str())
        .unwrap_or("imported-file")
        .chars()
        .filter(|ch| ch.is_alphanumeric() || matches!(ch, '.' | '-' | '_' | '(' | ')' | ' '))
        .take(160)
        .collect()
}

fn decode_text(bytes: &[u8]) -> String {
    let utf8 = String::from_utf8_lossy(bytes);
    if !utf8.contains('\u{FFFD}') {
        return utf8.trim_start_matches('\u{FEFF}').trim().to_string();
    }
    let (gbk, _, _) = encoding_rs::GB18030.decode(bytes);
    let candidate = gbk.trim_start_matches('\u{FEFF}').trim();
    if candidate.contains('\u{FFFD}') {
        utf8.trim_start_matches('\u{FEFF}').trim().to_string()
    } else {
        candidate.to_string()
    }
}

/// Extract only the main document part. External relationships are never loaded.
fn parse_docx(bytes: &[u8]) -> Result<String, AppError> {
    let invalid_archive = || AppError::validation("DOCX 文件无法解析。");
    let mut archive =
        zip::ZipArchive::new(std::io::Cursor::new(bytes)).map_err(|_| invalid_archive())?;
    let document = archive
        .by_name("word/document.xml")
        .map_err(|_| AppError::validation("DOCX 缺少正文内容。"))?;
    if document.size() > MAX_DOCX_XML_BYTES {
        return Err(AppError::validation("DOCX 正文超过解压大小限制。"));
    }
    let xml = read_docx_xml(document, MAX_DOCX_XML_BYTES)?;
    let invalid_xml = || AppError::validation("DOCX 正文 XML 无效。");
    let mut reader = Reader::from_reader(xml.as_slice());
    let mut out = String::new();
    let mut in_text = false;
    let mut depth = 0usize;
    loop {
        match reader.read_event().map_err(|_| invalid_xml())? {
            Event::Start(tag) => {
                depth += 1;
                in_text |= tag.local_name().as_ref() == b"t";
            }
            Event::End(tag) => {
                depth = depth.checked_sub(1).ok_or_else(invalid_xml)?;
                match tag.local_name().as_ref() {
                    b"t" => in_text = false,
                    b"p" => out.push('\n'),
                    _ => {}
                }
            }
            Event::Empty(tag) if tag.local_name().as_ref() == b"tab" => out.push('\t'),
            Event::Empty(tag) if tag.local_name().as_ref() == b"br" => out.push('\n'),
            Event::Text(text) if in_text => {
                out.push_str(&text.xml10_content().map_err(|_| invalid_xml())?)
            }
            Event::CData(text) if in_text => {
                out.push_str(&text.xml10_content().map_err(|_| invalid_xml())?)
            }
            Event::GeneralRef(reference) if in_text => {
                if let Some(ch) = reference.resolve_char_ref().map_err(|_| invalid_xml())? {
                    out.push(ch);
                } else {
                    let name = reference.decode().map_err(|_| invalid_xml())?;
                    out.push_str(resolve_xml_entity(&name).ok_or_else(invalid_xml)?);
                }
            }
            Event::DocType(_) => return Err(invalid_xml()),
            Event::Eof if depth != 0 => return Err(invalid_xml()),
            Event::Eof => break,
            _ => {}
        }
    }
    Ok(out.trim().to_string())
}

fn read_docx_xml(reader: impl Read, max_bytes: u64) -> Result<Vec<u8>, AppError> {
    let mut xml = Vec::new();
    reader
        .take(max_bytes + 1)
        .read_to_end(&mut xml)
        .map_err(|_| AppError::validation("DOCX 正文读取失败。"))?;
    if xml.len() as u64 > max_bytes {
        return Err(AppError::validation("DOCX 正文超过解压大小限制。"));
    }
    Ok(xml)
}

fn parse_bytes(file_name: &str, bytes: &[u8]) -> Result<ParsedImportFile, AppError> {
    if bytes.len() > MAX_BYTES {
        return Err(AppError::validation(
            "文件过大，请压缩后重试，或直接复制文本粘贴。",
        ));
    }
    if bytes.is_empty() {
        return Err(AppError::validation("文件为空。"));
    }
    let extension = extension_of(file_name)?;
    let mut text = match extension.as_str() {
        "txt" | "md" | "markdown" => decode_text(bytes),
        "docx" => parse_docx(bytes)?,
        "pdf" => pdf::parse(bytes)?,
        _ => String::new(),
    };
    if text.trim().is_empty() {
        return Err(AppError::validation(if extension == "pdf" {
            "未识别到可复制文本，请复制文字粘贴，或上传可选中文本的 PDF。"
        } else {
            "未识别到可读取文本，请复制文字粘贴后继续。"
        }));
    }
    let truncated = text.chars().count() > MAX_TEXT_CHARS;
    if truncated {
        text = text.chars().take(MAX_TEXT_CHARS).collect();
    }
    Ok(ParsedImportFile {
        file_name: clean_name(file_name),
        extension,
        chars: text.chars().count(),
        bytes: bytes.len(),
        text,
        truncated,
    })
}

pub fn parse_bytes_input(input: &ParseImportBytesInput) -> Result<ParsedImportFile, AppError> {
    if input.file_name.trim().is_empty() {
        return Err(AppError::validation("文件名不能为空。"));
    }
    let encoded = input.data_base64.trim();
    if encoded.len() > MAX_BYTES.div_ceil(3) * 4 {
        return Err(AppError::validation("文件过大。"));
    }
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(encoded)
        .map_err(|_| AppError::validation("文件数据不是有效的 Base64。"))?;
    parse_bytes(&input.file_name, &bytes)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;

    #[test]
    fn reads_only_the_allowed_amount_of_document_xml() {
        assert_eq!(
            read_docx_xml(&b"plain text"[..], 10).unwrap(),
            b"plain text"
        );
        assert!(read_docx_xml(&b"plain text"[..], 9).is_err());
    }

    #[test]
    fn parses_utf8_and_gb18030_text() {
        let utf8 = parse_bytes("简历.txt", "后端工程师\nRust".as_bytes()).unwrap();
        assert_eq!(utf8.text, "后端工程师\nRust");
        let (gbk, _, _) = encoding_rs::GB18030.encode("中文简历");
        let decoded = parse_bytes("简历.md", &gbk).unwrap();
        assert_eq!(decoded.text, "中文简历");
        assert_eq!(decoded.extension, "md");
    }

    #[test]
    fn rejects_unsupported_oversize_and_empty() {
        assert_eq!(
            parse_bytes("resume.doc", b"x").unwrap_err().code,
            "VALIDATION_ERROR"
        );
        assert_eq!(
            parse_bytes("resume.exe", b"x").unwrap_err().code,
            "VALIDATION_ERROR"
        );
        assert_eq!(
            parse_bytes("resume.txt", b"").unwrap_err().code,
            "VALIDATION_ERROR"
        );
        assert_eq!(
            parse_bytes("resume.txt", &vec![b'x'; MAX_BYTES + 1])
                .unwrap_err()
                .code,
            "VALIDATION_ERROR"
        );
    }

    #[test]
    fn extracts_docx_text_nodes_only() {
        let mut buffer = Vec::new();
        {
            let mut writer = zip::ZipWriter::new(std::io::Cursor::new(&mut buffer));
            writer
                .start_file(
                    "word/document.xml",
                    zip::write::SimpleFileOptions::default(),
                )
                .unwrap();
            writer
                .write_all(
                    r#"<?xml version="1.0"?><w:document xmlns:w="x"><w:body>
                    <w:p><w:r><w:t>第一段</w:t></w:r></w:p>
                    <w:p><w:r><w:t xml:space="preserve">第二段 &amp; 证据</w:t></w:r></w:p>
                    </w:body></w:document>"#
                        .as_bytes(),
                )
                .unwrap();
            writer.finish().unwrap();
        }
        let parsed = parse_bytes("resume.docx", &buffer).unwrap();
        assert!(parsed.text.contains("第一段"));
        assert!(parsed.text.contains("第二段 & 证据"));
        assert!(!parsed.text.contains("<w:"));
    }
}
