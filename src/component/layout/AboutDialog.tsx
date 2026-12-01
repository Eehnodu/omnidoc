import { useEffect, useRef, useState } from "react";
import { X } from "lucide-react";
import { version } from "../../../package.json";
import { NOTICES } from "../../legal/notices";

/**
 * omnidoc 정보 — 상태 표시줄의 버전을 누르면 연다.
 * 한컴 HWP 공개 문서의 저작권 조항은 이 고지를 제품의 사용자 인터페이스 · 매뉴얼 · 도움말 · 소스에 모두 적으라고 한다
 * (사용자 결정 2026-12-01: 화면 · README · 소스 모두). 문구를 바꾸지 않는다.
 */
export const HANCOM_NOTICE = "본 제품은 한글과컴퓨터의 글 문서 파일(.hwp) 공개 문서를 참고하여 개발하였습니다.";

export default function AboutDialog({ onClose }: { onClose: () => void }) {
  const ref = useRef<HTMLButtonElement>(null);
  useEffect(() => ref.current?.focus(), []);
  const [full, setFull] = useState(false);
  // MPL 2.0 파일 (한글 97 문자 표) 의 소스 — 실행 형태로 배포하면서 소스를 받을 곳을 알리는 대신 앱 안에서 그대로 보인다
  const [mplSource, setMplSource] = useState<string | null>(null);
  const showMpl = async () => setMplSource((await import("../../lib/legacy/hwp3code.ts?raw")).default);
  return (
    <div className="dialog-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="dialog about" role="dialog" aria-label="omnidoc 정보" onKeyDown={(e) => e.key === "Escape" && onClose()}>
        <div className="dialog__head">
          <span>omnidoc 정보</span>
          <button className="dialog__close" aria-label="닫기" onClick={onClose}>
            <X size={16} />
          </button>
        </div>
        <div className="dialog__body about__body">
          <p className="about__name">
            omnidoc <span>{version}</span>
          </p>
          <p>{HANCOM_NOTICE}</p>
          <h4>서드파티</h4>
          <ul>
            {NOTICES.map((n) => (
              <li key={n.name}>{n.name}</li>
            ))}
          </ul>
          <div className="about__links">
            <button className="about__link" onClick={() => setFull((v) => !v)}>
              {full ? "라이선스 전문 접기" : "라이선스 전문 보기"}
            </button>
            <button className="about__link" onClick={() => (mplSource ? setMplSource(null) : void showMpl())}>
              {mplSource ? "한글 97 문자 표 소스 접기" : "한글 97 문자 표 소스 보기 (MPL 2.0)"}
            </button>
          </div>
          {full && (
            <div className="about__legal">
              {NOTICES.map((n) => (
                <section key={n.name}>
                  <h5>{n.name}</h5>
                  <p>{n.use}</p>
                  <pre>{n.text}</pre>
                </section>
              ))}
            </div>
          )}
          {mplSource && <pre className="about__legal about__source">{mplSource}</pre>}
        </div>
        <div className="dialog__foot">
          <button ref={ref} className="dialog__btn dialog__btn--primary" onClick={onClose}>
            닫기
          </button>
        </div>
      </div>
    </div>
  );
}
