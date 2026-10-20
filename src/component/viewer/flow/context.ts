/** 흐름 문서를 그리는 컴포넌트들이 함께 쓰는 컨텍스트 (모듈끼리 서로 불러도 같은 객체가 되도록 따로 둔다) */
import { createContext } from "react";
import { FlowDocument } from "../../../types/flow";

/** 스타일 표 · 이미지는 문서 전체가 공유하므로 컨텍스트로 내려준다. */
export const FlowContext = createContext<FlowDocument | null>(null);

/** 지금 그리는 쪽의 번호. 자동 번호(쪽 번호)가 쓴다. */
export const PageNumberContext = createContext(1);
/** 문서 전체 쪽 수 (전체 쪽 수 필드) */
export const TotalPagesContext = createContext(1);

/** 각주 · 미주 객체 → 번호. 문서 전체에서 차례대로 매긴다. */
export const NoteNumberContext = createContext<Map<object, number>>(new Map());

/**
 * 지금 그리는 개체(표 · 도형)의 편집 경로 "문단경로/개체번호". 개체 안 문단(글상자 등)이 자기 경로를 만들 때 쓴다.
 * 편집할 수 없는 곳(머리말 · 쪽 기준 도형 · 재기용 화면)은 null.
 */
export const ObjectPathContext = createContext<string | null>(null);
