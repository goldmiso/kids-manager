import { describe, expect, it } from "vitest";
import JSZip from "jszip";
import { XMLValidator } from "fast-xml-parser";
import { fillHwpx, findPlaceholders, inspectHwpx, replaceInXml, HwpxError } from "@/lib/hwpx/hwpx";
import { buildSampleHwpx, SAMPLE_PLACEHOLDERS } from "@/lib/hwpx/sample";

const PNG_1x1 = Uint8Array.from(
  atob("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=="),
  (c) => c.charCodeAt(0),
);

async function sectionXml(data: Uint8Array) {
  const zip = await JSZip.loadAsync(data);
  return zip.file("Contents/section0.xml")!.async("string");
}

describe("placeholder 추출/치환", () => {
  it("태그로 쪼개진 {{키}} 도 찾는다", () => {
    const xml = '<hp:p><hp:run><hp:t>{{아동</hp:t></hp:run><hp:run><hp:t>명}} / {{ 반명 }}</hp:t></hp:run></hp:p>';
    expect(findPlaceholders(xml).sort()).toEqual(["반명", "아동명"]);
  });

  it("쪼개진 자리표시자 치환 시 사이 태그를 보존해 XML 이 유효하다", () => {
    const xml = '<r xmlns:hp="x"><hp:p><hp:run><hp:t>아동: {{아</hp:t></hp:run><hp:run><hp:t>동명}}!</hp:t></hp:run></hp:p></r>';
    const { xml: out, count } = replaceInXml(xml, { 아동명: "김하늘" });
    expect(count).toBe(1);
    expect(out).toBe('<r xmlns:hp="x"><hp:p><hp:run><hp:t>아동: 김하늘</hp:t></hp:run><hp:run><hp:t>!</hp:t></hp:run></hp:p></r>');
    expect(XMLValidator.validate(out)).toBe(true);
  });

  it("특수문자는 이스케이프, 줄바꿈은 <hp:lineBreak/>", () => {
    const xml = '<r xmlns:hp="x"><hp:t>{{내용}}</hp:t></r>';
    const { xml: out } = replaceInXml(xml, { 내용: 'A&B <tag> "q"\n둘째 줄 $1' });
    expect(out).toContain("A&amp;B &lt;tag&gt; &quot;q&quot;<hp:lineBreak/>둘째 줄 $1");
    expect(XMLValidator.validate(out)).toBe(true);
  });

  it("같은 키 여러 번 모두 치환", () => {
    const { count } = replaceInXml("<a>{{x}} {{x}}</a>", { x: "1" });
    expect(count).toBe(2);
  });
});

describe("HWPX 파일 처리 (샘플 양식)", () => {
  it("샘플 양식 검사: mimetype·자리표시자", async () => {
    const data = await buildSampleHwpx();
    const r = await inspectHwpx(data);
    expect(r.placeholders.sort()).toEqual([...SAMPLE_PLACEHOLDERS].sort());
    const zip = await JSZip.loadAsync(data);
    for (const name of ["Contents/header.xml", "Contents/section0.xml", "Contents/content.hpf", "META-INF/container.xml"]) {
      expect(XMLValidator.validate(await zip.file(name)!.async("string")), name).toBe(true);
    }
  });

  it("값 채우기 → 모든 XML 유효, 자리표시자 남지 않음, mimetype 첫 엔트리·무압축", async () => {
    const values = {
      원명: "초록나라어린이집", 반명: "햇살반", 아동명: "김하늘", 관찰일: "2026-12-13", 교사명: "이바다",
      관찰내용: "블록으로 높은 탑을 쌓았다.\n친구에게 블록을 양보하였다.", 없는키: "x",
    };
    const r = await fillHwpx(await buildSampleHwpx(), values);
    expect(r.missing).toEqual(["없는키"]);
    expect(r.replaced).toBeGreaterThanOrEqual(6);

    const xml = await sectionXml(r.data);
    expect(XMLValidator.validate(xml)).toBe(true);
    expect(xml).not.toMatch(/\{\{/);
    expect(xml).toContain("김하늘");
    expect(xml).toContain("탑을 쌓았다.<hp:lineBreak/>친구에게");

    const zip = await JSZip.loadAsync(r.data);
    const prv = await zip.file("Preview/PrvText.txt")!.async("string");
    expect(prv).toContain("김하늘");
    expect(prv).not.toContain("<hp:lineBreak/>");

    // ZIP 로컬 헤더 직접 확인: 첫 엔트리 이름=mimetype, 압축방식=0(STORE)
    const dv = new DataView(r.data.buffer, r.data.byteOffset);
    expect(dv.getUint32(0, true)).toBe(0x04034b50);
    expect(dv.getUint16(8, true)).toBe(0);
    const nameLen = dv.getUint16(26, true);
    expect(new TextDecoder().decode(r.data.slice(30, 30 + nameLen))).toBe("mimetype");
  });

  it("직인 이미지 교체 (확장자 변경 시 매니페스트 갱신)", async () => {
    const zip = await JSZip.loadAsync(await buildSampleHwpx());
    zip.file("BinData/image1.jpg", new Uint8Array([0xff, 0xd8, 0xff]));
    const hpf = await zip.file("Contents/content.hpf")!.async("string");
    zip.file("Contents/content.hpf", hpf.replace("</opf:manifest>", '<opf:item id="image1" href="BinData/image1.jpg" media-type="image/jpeg" isEmbeded="1"/></opf:manifest>'));
    const withImg = await zip.generateAsync({ type: "uint8array" });

    expect((await inspectHwpx(withImg)).images.map((i) => i.path)).toEqual(["BinData/image1.jpg"]);

    const r = await fillHwpx(withImg, {}, { images: [{ target: "BinData/image1.jpg", data: PNG_1x1, mime: "image/png" }] });
    const out = await JSZip.loadAsync(r.data);
    expect(out.file("BinData/image1.jpg")).toBeNull();
    expect(await out.file("BinData/image1.png")!.async("uint8array")).toEqual(PNG_1x1);
    const newHpf = await out.file("Contents/content.hpf")!.async("string");
    expect(newHpf).toContain('href="BinData/image1.png" media-type="image/png"');
    expect(XMLValidator.validate(newHpf)).toBe(true);
  });

  it("존재하지 않는 직인 자리 → HwpxError", async () => {
    await expect(fillHwpx(await buildSampleHwpx(), {}, { images: [{ target: "BinData/none.png", data: PNG_1x1, mime: "image/png" }] }))
      .rejects.toBeInstanceOf(HwpxError);
  });

  it("HWPX 가 아닌 파일 거부", async () => {
    await expect(inspectHwpx(new TextEncoder().encode("hello"))).rejects.toBeInstanceOf(HwpxError);
    const z = new JSZip();
    z.file("mimetype", "application/zip");
    await expect(inspectHwpx(await z.generateAsync({ type: "uint8array" }))).rejects.toBeInstanceOf(HwpxError);
  });
});

describe("압축 폭탄 방어", () => {
  it("풀었을 때 100MB 넘는 양식은 열기 전에 거절", async () => {
    const zip = new JSZip();
    zip.file("mimetype", "application/hwp+zip", { compression: "STORE" });
    zip.file("Contents/section0.xml", "<a/>");
    zip.file("BinData/big.bin", new Uint8Array(101 * 1024 * 1024)); // 0 으로 채워져 압축하면 아주 작음
    const data = await zip.generateAsync({ type: "uint8array", compression: "DEFLATE" });
    expect(data.byteLength).toBeLessThan(1024 * 1024);
    await expect(inspectHwpx(data)).rejects.toThrow(/너무 큽니다/);
  }, 30_000);
});
