/**
 * 文件附件处理：读取文本、抽取 PDF 文字、把图片转为可保存/展示的 data URL。
 *
 * DeepSeek 当前是纯文本模型：文本/PDF 可抽出文字交给它分析；图片只能保存与查看，
 * 无法被分析。
 */

import * as pdfjsLib from "pdfjs-dist";
import pdfWorkerUrl from "pdfjs-dist/build/pdf.worker.min.mjs?url";

pdfjsLib.GlobalWorkerOptions.workerSrc = pdfWorkerUrl;

/** 单张图片的最大体积（localStorage 容量有限，控制在 1.5MB）。 */
export const MAX_IMAGE_BYTES = 1.5 * 1024 * 1024;

/** 一张已读入的图片附件（data URL，可直接 <img src> 展示）。 */
export interface ImageAttachment {
  name: string;
  dataUrl: string;
}

export type FileKind = "text" | "pdf" | "image" | "other";

/** 判断文件类别（按 MIME + 扩展名）。 */
export function classifyFile(file: File): FileKind {
  const name = file.name.toLowerCase();
  if (file.type.startsWith("image/") || /\.(png|jpe?g|gif|webp)$/.test(name)) return "image";
  if (file.type === "application/pdf" || name.endsWith(".pdf")) return "pdf";
  if (file.type.startsWith("text/") || /\.(txt|md|markdown|csv|json|log)$/.test(name)) return "text";
  return "other";
}

/** 从 PDF 抽取纯文本（逐页拼接）。 */
async function extractPdfText(file: File): Promise<string> {
  const data = await file.arrayBuffer();
  const pdf = await pdfjsLib.getDocument({ data }).promise;
  const parts: string[] = [];
  for (let i = 1; i <= pdf.numPages; i += 1) {
    const page = await pdf.getPage(i);
    const content = await page.getTextContent();
    const line = content.items.map((it) => ("str" in it ? it.str : "")).join(" ");
    parts.push(line);
  }
  return parts.join("\n").replace(/\n{3,}/g, "\n\n").trim();
}

/**
 * 读取文本类或 PDF 文件的文字内容。其它类型返回空串。可选 `maxChars` 截断。
 */
export async function extractText(file: File, maxChars = 8000): Promise<string> {
  const kind = classifyFile(file);
  let text = "";
  if (kind === "text") text = await file.text();
  else if (kind === "pdf") text = await extractPdfText(file);
  text = text.trim();
  return text.length > maxChars ? `${text.slice(0, maxChars)}…（内容过长已截断）` : text;
}

/** 把图片读成 data URL（超过 {@link MAX_IMAGE_BYTES} 抛错）。 */
export function readImage(file: File): Promise<ImageAttachment> {
  if (file.size > MAX_IMAGE_BYTES) {
    return Promise.reject(new Error("图片过大（请控制在 1.5MB 以内）"));
  }
  return new Promise<ImageAttachment>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve({ name: file.name, dataUrl: String(reader.result) });
    reader.onerror = () => reject(reader.error ?? new Error("读取图片失败"));
    reader.readAsDataURL(file);
  });
}
