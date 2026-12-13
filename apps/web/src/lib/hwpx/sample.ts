// 테스트/데모용 최소 HWPX 양식 생성기 (관찰일지 샘플)
// 실제 운영에서는 원장님이 한글에서 만든 원 고유 양식(.hwpx)을 온보딩 5단계에서 등록합니다.
import JSZip from "jszip";
import { HWPX_MIMETYPE, escapeXml } from "./hwpx";

const NS =
  'xmlns:ha="http://www.hancom.co.kr/hwpml/2011/app" ' +
  'xmlns:hp="http://www.hancom.co.kr/hwpml/2011/paragraph" ' +
  'xmlns:hs="http://www.hancom.co.kr/hwpml/2011/section" ' +
  'xmlns:hc="http://www.hancom.co.kr/hwpml/2011/core" ' +
  'xmlns:hh="http://www.hancom.co.kr/hwpml/2011/head"';

const XML_DECL = '<?xml version="1.0" encoding="UTF-8" standalone="yes" ?>';

const LANGS = ["HANGUL", "LATIN", "HANJA", "JAPANESE", "OTHER", "SYMBOL", "USER"];

function header(): string {
  const fontfaces = LANGS.map(
    (lang) =>
      `<hh:fontface lang="${lang}" fontCnt="1"><hh:font id="0" face="함초롬바탕" type="TTF" isEmbedded="0"/></hh:fontface>`,
  ).join("");
  const borderSide = (n: string) => `<hh:${n} type="NONE" width="0.1 mm" color="#000000"/>`;
  return `${XML_DECL}<hh:head ${NS} version="1.4" secCnt="1">` +
    `<hh:beginNum page="1" footnote="1" endnote="1" pic="1" tbl="1" equation="1"/>` +
    `<hh:refList>` +
    `<hh:fontfaces itemCnt="7">${fontfaces}</hh:fontfaces>` +
    `<hh:borderFills itemCnt="1"><hh:borderFill id="1" threeD="0" shadow="0" centerLine="NONE" breakCellSeparateLine="0">` +
    `<hh:slash type="NONE" Crooked="0" isCounter="0"/><hh:backSlash type="NONE" Crooked="0" isCounter="0"/>` +
    ["leftBorder", "rightBorder", "topBorder", "bottomBorder"].map(borderSide).join("") +
    `<hh:diagonal type="SOLID" width="0.1 mm" color="#000000"/></hh:borderFill></hh:borderFills>` +
    `<hh:charProperties itemCnt="2">` +
    [0, 1]
      .map(
        (id) =>
          `<hh:charPr id="${id}" height="${id === 1 ? 1600 : 1000}" textColor="#000000" shadeColor="none" useFontSpace="0" useKerning="0" symMark="NONE" borderFillIDRef="1">` +
          `<hh:fontRef hangul="0" latin="0" hanja="0" japanese="0" other="0" symbol="0" user="0"/>` +
          `<hh:ratio hangul="100" latin="100" hanja="100" japanese="100" other="100" symbol="100" user="100"/>` +
          `<hh:spacing hangul="0" latin="0" hanja="0" japanese="0" other="0" symbol="0" user="0"/>` +
          `<hh:relSz hangul="100" latin="100" hanja="100" japanese="100" other="100" symbol="100" user="100"/>` +
          `<hh:offset hangul="0" latin="0" hanja="0" japanese="0" other="0" symbol="0" user="0"/>` +
          (id === 1 ? `<hh:bold/>` : "") +
          `</hh:charPr>`,
      )
      .join("") +
    `</hh:charProperties>` +
    `<hh:tabProperties itemCnt="1"><hh:tabPr id="0" autoTabLeft="0" autoTabRight="0"/></hh:tabProperties>` +
    `<hh:paraProperties itemCnt="1"><hh:paraPr id="0" tabPrIDRef="0" condense="0" fontLineHeight="0" snapToGrid="1" suppressLineNumbers="0" checked="0">` +
    `<hh:align horizontal="JUSTIFY" vertical="BASELINE"/><hh:heading type="NONE" idRef="0" level="0"/>` +
    `<hh:breakSetting breakLatinWord="KEEP_WORD" breakNonLatinWord="KEEP_WORD" widowOrphan="0" keepWithNext="0" keepLines="0" pageBreakBefore="0" lineWrap="BREAK"/>` +
    `<hh:autoSpacing eAsianEng="0" eAsianNum="0"/>` +
    `<hh:margin><hc:intent value="0" unit="HWPUNIT"/><hc:left value="0" unit="HWPUNIT"/><hc:right value="0" unit="HWPUNIT"/><hc:prev value="0" unit="HWPUNIT"/><hc:next value="0" unit="HWPUNIT"/></hh:margin>` +
    `<hh:lineSpacing type="PERCENT" value="160" unit="HWPUNIT"/>` +
    `<hh:border borderFillIDRef="1" offsetLeft="0" offsetRight="0" offsetTop="0" offsetBottom="0" connect="0" ignoreMargin="0"/>` +
    `</hh:paraPr></hh:paraProperties>` +
    `<hh:styles itemCnt="1"><hh:style id="0" type="PARA" name="바탕글" engName="Normal" paraPrIDRef="0" charPrIDRef="0" nextStyleIDRef="0" langID="1042" lockForm="0"/></hh:styles>` +
    `</hh:refList>` +
    `<hh:compatibleDocument targetProgram="HWP201X"><hh:layoutCompatibility/></hh:compatibleDocument>` +
    `<hh:docOption><hh:linkinfo path="" pageInherit="0" footnoteInherit="0"/></hh:docOption>` +
    `</hh:head>`;
}

const SEC_PR =
  `<hp:secPr id="" textDirection="HORIZONTAL" spaceColumns="1134" tabStop="8000" tabStopVal="4000" tabStopUnit="HWPUNIT" outlineShapeIDRef="0" memoShapeIDRef="0" textVerticalWidthHead="0" masterPageCnt="0">` +
  `<hp:grid lineGrid="0" charGrid="0" wonggojiFormat="0"/>` +
  `<hp:startNum pageStartsOn="BOTH" page="0" pic="0" tbl="0" equation="0"/>` +
  `<hp:visibility hideFirstHeader="0" hideFirstFooter="0" hideFirstMasterPage="0" border="SHOW_ALL" fill="SHOW_ALL" hideFirstPageNum="0" hideFirstEmptyLine="0" showLineNumber="0"/>` +
  `<hp:pagePr landscape="WIDELY" width="59528" height="84186" gutterType="LEFT_ONLY">` +
  `<hp:margin header="4252" footer="4252" gutter="0" left="8504" right="8504" top="5668" bottom="4252"/></hp:pagePr>` +
  `</hp:secPr><hp:ctrl><hp:colPr id="" type="NEWSPAPER" layout="LEFT" colCount="1" sameSz="1" sameGap="0"/></hp:ctrl>`;

/** 문단 1개. runs: [텍스트, 굵게여부][] — 일부러 여러 run 으로 쪼개 치환 엔진의 분할 매칭을 검증 */
function para(id: number, runs: Array<[string, boolean?]>, withSecPr = false): string {
  const body = runs
    .map(([t, bold]) => `<hp:run charPrIDRef="${bold ? 1 : 0}"><hp:t>${escapeXml(t)}</hp:t></hp:run>`)
    .join("");
  const sec = withSecPr ? `<hp:run charPrIDRef="0">${SEC_PR}</hp:run>` : "";
  return `<hp:p id="${id}" paraPrIDRef="0" styleIDRef="0" pageBreak="0" columnBreak="0" merged="0">${sec}${body}</hp:p>`;
}

export const SAMPLE_PLACEHOLDERS = ["원명", "반명", "아동명", "관찰일", "교사명", "관찰내용"];

export async function buildSampleHwpx(): Promise<Uint8Array> {
  const section =
    `${XML_DECL}<hs:sec ${NS}>` +
    para(0, [["{{원명}} 영유아 관찰일지", true]], true) +
    para(1, [["반: {{반명}}    아동: "], ["{{아동"], ["명}}"]]) + // 의도적 분할
    para(2, [["관찰일: {{관찰일}}    담임교사: {{교사명}}"]]) +
    para(3, [["[관찰 내용]", true]]) +
    para(4, [["{{관찰내용}}"]]) +
    `</hs:sec>`;
  return packHwpx(
    "관찰일지 샘플",
    section,
    "{{원명}} 영유아 관찰일지\r\n반: {{반명}}    아동: {{아동명}}\r\n관찰일: {{관찰일}}    담임교사: {{교사명}}\r\n[관찰 내용]\r\n{{관찰내용}}\r\n",
  );
}

export const SAMPLE_LEDGER_ROWS = 15;

/** 4대 장부 샘플 양식: 행마다 {{번호N}} {{구입일N}} {{품명N}} {{수량N}} {{단가N}} {{금액N}} (실제 원 양식은 한글 표에 같은 이름으로 입력) */
export async function buildSampleLedgerHwpx(rowCount = SAMPLE_LEDGER_ROWS): Promise<Uint8Array> {
  const lines: string[] = [];
  let id = 0;
  let section = `${XML_DECL}<hs:sec ${NS}>` + para(id++, [["{{원명}} {{장부명}} 대장 ({{기간}})", true]], true);
  section += para(id++, [["번호 | 구입일 | 품명 | 수량 | 단가 | 금액 | 구입처", true]]);
  for (let i = 1; i <= rowCount; i++) {
    const line = `{{번호${i}}} | {{구입일${i}}} | {{품명${i}}} | {{수량${i}}} | {{단가${i}}} | {{금액${i}}} | {{구입처${i}}}`;
    section += para(id++, [[line]]);
    lines.push(line);
  }
  section += para(id++, [["이 쪽 합계: {{쪽합계}}원    총 {{건수}}건 합계: {{합계}}원    ({{쪽}}/{{총쪽}}쪽)"]]);
  section += para(id++, [["작성일: {{작성일}}    원장: {{원장명}} (인)"]]);
  section += `</hs:sec>`;
  return packHwpx("장부 샘플", section, ["{{원명}} {{장부명}} 대장 ({{기간}})", ...lines, "합계: {{합계}}원"].join("\r\n") + "\r\n");
}

async function packHwpx(title: string, section: string, prvText: string): Promise<Uint8Array> {
  const zip = new JSZip();
  zip.file("mimetype", HWPX_MIMETYPE, { compression: "STORE" });
  zip.file(
    "version.xml",
    `${XML_DECL}<hv:HCFVersion xmlns:hv="http://www.hancom.co.kr/hwpml/2011/version" tagetApplication="WORDPROCESSOR" major="5" minor="1" micro="0" buildNumber="1" os="1" xmlVersion="1.4" application="Hancom Office Hangul" appVersion="11, 0, 0, 0"/>`,
  );
  zip.file(
    "META-INF/container.xml",
    `${XML_DECL}<ocf:container xmlns:ocf="urn:oasis:names:tc:opendocument:xmlns:container" xmlns:hpf="http://www.hancom.co.kr/schema/2011/hpf"><ocf:rootfiles><ocf:rootfile full-path="Contents/content.hpf" media-type="application/hwpml-package+xml"/><ocf:rootfile full-path="Preview/PrvText.txt" media-type="text/plain"/></ocf:rootfiles></ocf:container>`,
  );
  zip.file(
    "META-INF/manifest.xml",
    `${XML_DECL}<odf:manifest xmlns:odf="urn:oasis:names:tc:opendocument:xmlns:manifest:1.0"/>`,
  );
  zip.file(
    "Contents/content.hpf",
    `${XML_DECL}<opf:package xmlns:opf="http://www.idpf.org/2007/opf/" version="" unique-identifier="" id="">` +
      `<opf:metadata><opf:title>${escapeXml(title)}</opf:title><opf:language>ko</opf:language></opf:metadata>` +
      `<opf:manifest><opf:item id="header" href="Contents/header.xml" media-type="application/xml"/>` +
      `<opf:item id="section0" href="Contents/section0.xml" media-type="application/xml"/>` +
      `<opf:item id="settings" href="settings.xml" media-type="application/xml"/></opf:manifest>` +
      `<opf:spine><opf:itemref idref="header" linear="yes"/><opf:itemref idref="section0" linear="yes"/></opf:spine></opf:package>`,
  );
  zip.file("Contents/header.xml", header());
  zip.file("Contents/section0.xml", section);
  zip.file(
    "settings.xml",
    `${XML_DECL}<ha:HWPApplicationSetting xmlns:ha="http://www.hancom.co.kr/hwpml/2011/app" xmlns:config="urn:oasis:names:tc:opendocument:xmlns:config:1.0"><ha:CaretPosition listIDRef="0" paraIDRef="0" pos="0"/></ha:HWPApplicationSetting>`,
  );
  zip.file("Preview/PrvText.txt", prvText);
  return zip.generateAsync({ type: "uint8array", compression: "DEFLATE", mimeType: HWPX_MIMETYPE });
}
