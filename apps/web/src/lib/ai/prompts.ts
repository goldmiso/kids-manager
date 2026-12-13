// 업무별 프롬프트 템플릿

export interface ObservationInput {
  childName: string;
  className?: string;
  keywords: string;
  date?: string;
}

export const OBSERVATION_SYSTEM =
  "당신은 대한민국 어린이집 보육교사의 관찰일지 작성을 돕는 보조자입니다. " +
  "표준보육과정·누리과정의 5개 영역(신체운동·건강, 의사소통, 사회관계, 예술경험, 자연탐구) 관점에서 " +
  "객관적 사실 중심으로, 부정적 낙인 표현 없이, 존댓말이 아닌 서술체(~하였다/~보였다)로 작성합니다. " +
  "교사가 준 키워드에 없는 사건을 지어내지 마세요.";

export function buildObservationPrompt(i: ObservationInput): string {
  return [
    `아동: ${i.childName}`,
    i.className ? `반: ${i.className}` : null,
    i.date ? `관찰일: ${i.date}` : null,
    `교사 메모(키워드): ${i.keywords}`,
    "",
    "위 메모를 바탕으로 관찰일지 본문을 작성하세요.",
    "형식: [관찰 내용] 3~5문장, 빈 줄, [발달 평가] 관련 영역과 함께 2~3문장, 빈 줄, [지원 계획] 1~2문장.",
    "머리말·인사말·마크다운 기호 없이 본문만 출력하세요.",
  ]
    .filter((l) => l !== null)
    .join("\n");
}
