// HWPX(.hwpx) 치환 엔진 — JSZip 으로 메모리 안에서만 처리 (디스크/DB 기록 없음)
//
// HWPX 는 ZIP 컨테이너입니다:
//   mimetype (반드시 첫 엔트리, 무압축, "application/hwp+zip")
//   Contents/header.xml, Contents/section0.xml ... (본문 XML)
//   Contents/content.hpf (매니페스트), BinData/* (이미지), Preview/PrvText.txt
//
// 양식 작성 규칙: 한글(HWP)에서 치환할 자리에 {{아동명}} 처럼 이중 중괄호로 입력 후 .hwpx 로 저장.
// 한글은 입력 도중 서식/교정 정보 때문에 {{아동명}} 을 여러 <hp:t>/<hp:run> 으로 쪼개 저장하는 경우가
// 있어, 태그가 사이에 끼어 있어도 매칭하고 사이 태그는 순서대로 보존해 XML 구조를 깨뜨리지 않습니다.
import JSZip from "jszip";

export const HWPX_MIMETYPE = "application/hwp+zip";

export interface HwpxImage {
  path: string; // BinData/image1.png
  size: number;
}

export interface HwpxInspectResult {
  placeholders: string[];
  images: HwpxImage[];
  textFiles: string[];
}

export class HwpxError extends Error {}

const TAG = "(?:<[^>]*>)";
const GAP = `(?:\\s|${TAG})*`; // 중괄호 안쪽 공백·태그 허용
const PLACEHOLDER_KEY = /^[^{}<>&"\r\n]{1,60}$/;

function isTextTarget(name: string): boolean {
  return /^Contents\/.+\.xml$/i.test(name) || /^Preview\/PrvText\.txt$/i.test(name);
}

function escapeRegExp(ch: string): string {
  return ch.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function escapeXml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function stripTags(xml: string): string {
  return xml.replace(/<[^>]*>/g, "");
}

function decodeEntities(s: string): string {
  return s
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&");
}

/** 텍스트(태그 제거 후)에서 {{키}} 목록 추출 */
export function findPlaceholders(content: string): string[] {
  const text = decodeEntities(stripTags(content));
  const found = new Set<string>();
  for (const m of text.matchAll(/\{\{\s*([^{}]+?)\s*\}\}/g)) {
    const key = m[1].trim();
    if (PLACEHOLDER_KEY.test(key)) found.add(key);
  }
  return [...found];
}

/** {{key}} 매칭 정규식: 글자 사이사이에 태그가 끼어 있어도 매칭 */
export function buildPlaceholderRegex(key: string): RegExp {
  const chars = [...key].map((c) => escapeXml(c)).map(escapeRegExp);
  const body = chars.join(`${TAG}*`);
  return new RegExp(`\\{${TAG}*\\{${GAP}${body}${GAP}\\}${TAG}*\\}`, "g");
}

function detectParagraphPrefix(xml: string): string | null {
  const m = xml.match(/<([A-Za-z][\w.-]*):t[\s>]/);
  return m ? m[1] : null;
}

/** 값 → XML 안전 문자열 (본문 XML 은 줄바꿈을 <hp:lineBreak/> 로) */
function renderValue(value: string, prefix: string | null): string {
  const lines = value.replace(/\r\n?/g, "\n").split("\n").map(escapeXml);
  if (!prefix) return lines.join("\n");
  return lines.join(`<${prefix}:lineBreak/>`).replace(/\t/g, `<${prefix}:tab/>`);
}

/** XML(또는 텍스트) 1개에 대해 치환 수행, 치환 횟수를 함께 반환 */
export function replaceInXml(
  xml: string,
  values: Record<string, string>,
  opts: { plainText?: boolean } = {},
): { xml: string; count: number } {
  const prefix = opts.plainText ? null : detectParagraphPrefix(xml);
  let count = 0;
  let out = xml;
  for (const [key, raw] of Object.entries(values)) {
    if (!PLACEHOLDER_KEY.test(key)) continue;
    const rendered = opts.plainText
      ? String(raw ?? "").replace(/\r\n?/g, "\n")
      : renderValue(String(raw ?? ""), prefix);
    out = out.replace(buildPlaceholderRegex(key), (match) => {
      count++;
      // 매치 내부에 있던 태그들(</hp:t></hp:run><hp:run ...><hp:t> 등)은 순서대로 보존
      const tags = match.match(/<[^>]*>/g)?.join("") ?? "";
      return rendered + tags;
    });
  }
  return { xml: out, count };
}

const MAX_ENTRIES = 2000;
const MAX_UNCOMPRESSED = 100 * 1024 * 1024;

async function loadHwpx(data: ArrayBuffer | Uint8Array): Promise<JSZip> {
  let zip: JSZip;
  try {
    zip = await JSZip.loadAsync(data);
  } catch {
    throw new HwpxError("HWPX(zip) 파일을 열 수 없습니다. 한글에서 '.hwpx' 형식으로 저장했는지 확인하세요.");
  }
  // 압축 폭탄 방어: 풀었을 때 크기·파일 수 제한 (중앙 디렉터리의 선언 크기 기준)
  const entries = Object.values(zip.files);
  const declared = entries.reduce(
    (n, f) => n + Number((f as unknown as { _data?: { uncompressedSize?: number } })._data?.uncompressedSize ?? 0), 0);
  if (entries.length > MAX_ENTRIES || declared > MAX_UNCOMPRESSED) {
    throw new HwpxError("양식 파일이 너무 큽니다 (압축을 푼 크기 100MB · 파일 2000개 이하).");
  }
  const mt = zip.file("mimetype");
  const mime = mt ? (await mt.async("string")).trim() : "";
  if (mime !== HWPX_MIMETYPE || !zip.file(/^Contents\/section\d+\.xml$/i).length) {
    throw new HwpxError("올바른 HWPX 문서가 아닙니다 (.hwp 구버전 파일은 한글에서 .hwpx 로 다시 저장해 주세요).");
  }
  return zip;
}

export async function inspectHwpx(data: ArrayBuffer | Uint8Array): Promise<HwpxInspectResult> {
  const zip = await loadHwpx(data);
  const placeholders = new Set<string>();
  const textFiles: string[] = [];
  const images: HwpxImage[] = [];
  for (const f of Object.values(zip.files)) {
    if (f.dir) continue;
    if (isTextTarget(f.name)) {
      textFiles.push(f.name);
      // 미리보기 텍스트는 본문과 중복이므로 키 수집은 XML 에서만
      if (f.name.endsWith(".xml")) findPlaceholders(await f.async("string")).forEach((k) => placeholders.add(k));
    } else if (/^BinData\/.+\.(png|jpe?g|bmp|gif)$/i.test(f.name)) {
      images.push({ path: f.name, size: (await f.async("uint8array")).byteLength });
    }
  }
  return { placeholders: [...placeholders], images, textFiles };
}

export interface ImageReplacement {
  target: string; // BinData/image1.png
  data: Uint8Array;
  mime: string; // image/png
}

export interface FillResult {
  data: Uint8Array;
  replaced: number;
  missing: string[]; // 값은 받았지만 문서에 없던 키
}

const MIME_EXT: Record<string, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/jpg": "jpg",
  "image/gif": "gif",
  "image/bmp": "bmp",
};

export async function fillHwpx(
  data: ArrayBuffer | Uint8Array,
  values: Record<string, string>,
  opts: { images?: ImageReplacement[] } = {},
): Promise<FillResult> {
  const zip = await loadHwpx(data);
  let replaced = 0;
  const hit = new Set<string>();

  for (const f of Object.values(zip.files)) {
    if (f.dir || !isTextTarget(f.name)) continue;
    const src = await f.async("string");
    const plainText = !f.name.endsWith(".xml");
    let changed = src;
    for (const [k, v] of Object.entries(values)) {
      const r = replaceInXml(changed, { [k]: v }, { plainText });
      if (r.count > 0) {
        hit.add(k);
        replaced += r.count;
        changed = r.xml;
      }
    }
    if (changed !== src) zip.file(f.name, changed);
  }

  for (const img of opts.images ?? []) {
    await replaceImage(zip, img);
  }

  // mimetype 은 첫 엔트리 + 무압축이어야 한글이 정상 인식
  const mimetype = await zip.file("mimetype")!.async("string");
  zip.file("mimetype", mimetype, { compression: "STORE" });

  const out = await zip.generateAsync({
    type: "uint8array",
    compression: "DEFLATE",
    compressionOptions: { level: 6 },
    mimeType: HWPX_MIMETYPE,
  });
  return { data: out, replaced, missing: Object.keys(values).filter((k) => !hit.has(k)) };
}

async function replaceImage(zip: JSZip, img: ImageReplacement) {
  const target = img.target.replace(/^\/+/, "");
  if (!/^BinData\/[^/]+$/.test(target) || !zip.file(target)) {
    throw new HwpxError(`양식에 '${img.target}' 이미지가 없습니다.`);
  }
  const ext = MIME_EXT[img.mime.toLowerCase()];
  if (!ext) throw new HwpxError("직인 이미지는 PNG/JPG/GIF/BMP 만 지원합니다.");

  const curExt = target.split(".").pop()!.toLowerCase().replace("jpeg", "jpg");
  if (curExt === ext) {
    zip.file(target, img.data);
    return;
  }
  // 확장자가 다르면 파일명을 바꾸고 매니페스트(content.hpf)의 href / media-type 갱신
  const newPath = target.replace(/\.[^.]+$/, `.${ext}`);
  zip.remove(target);
  zip.file(newPath, img.data);
  const hpfFile = zip.file(/^Contents\/content\.hpf$/i)[0];
  if (hpfFile) {
    const hpf = await hpfFile.async("string");
    const updated = hpf.replace(/<([\w:]*item)\b([^>]*)\/?>/g, (tag, _n, attrs: string) => {
      if (!attrs.includes(`href="${target}"`)) return tag;
      return tag
        .replace(`href="${target}"`, `href="${newPath}"`)
        .replace(/media-type="[^"]*"/, `media-type="${img.mime === "image/jpg" ? "image/jpeg" : img.mime}"`);
    });
    zip.file(hpfFile.name, updated);
  }
}
