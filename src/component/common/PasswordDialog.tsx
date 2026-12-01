import { useEffect, useRef, useState } from "react";
import { X } from "lucide-react";

/**
 * 암호 입력 창 — 어디서든 `askPassword(...)` 로 부르고, App 에 한 번 둔 <PasswordHost /> 가 그린다.
 * 취소하면 null. (Tauri 웹뷰에서는 window.prompt 를 쓸 수 없다)
 */
type Request = { id: number; title: string; message: string; error?: string; resolve: (v: string | null) => void };
let nextId = 1;
// 창이 열린 사이 다른 문서가 암호를 물으면 줄을 세운다 (앞의 요청을 덮어 끝나지 않게 하지 않는다 — 검토 지적)
const queue: Request[] = [];
let wake: (() => void) | null = null;

export function askPassword(title: string, message: string, error?: string): Promise<string | null> {
  return new Promise((resolve) => {
    if (!wake) return resolve(null);
    queue.push({ id: nextId++, title, message, error, resolve });
    wake();
  });
}

export function PasswordHost() {
  const [, setTick] = useState(0);
  useEffect(() => {
    wake = () => setTick((t) => t + 1);
    return () => {
      wake = null;
    };
  }, []);
  const req = queue[0];
  if (!req) return null;
  const done = (v: string | null) => {
    queue.shift();
    req.resolve(v);
    setTick((t) => t + 1);
  };
  return <PasswordDialog key={req.id} req={req} onDone={done} />;
}

function PasswordDialog({ req, onDone }: { req: Request; onDone: (v: string | null) => void }) {
  const [value, setValue] = useState("");
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => input.current?.focus(), []);
  return (
    <div className="dialog-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onDone(null)}>
      <div
        className="dialog"
        role="dialog"
        aria-label={req.title}
        onKeyDown={(e) => {
          e.stopPropagation();
          if (e.key === "Escape") onDone(null);
          // Enter 는 입력 칸에서만 '열기' — 단추에 초점이 있으면 그 단추가 눌린다 (취소에서 Enter 가 열기가 되던 것 — 검토 지적)
          if (e.key === "Enter" && e.target === input.current) {
            e.preventDefault();
            onDone(value);
          }
        }}
      >
        <div className="dialog__head">
          <span>{req.title}</span>
          <button className="dialog__close" aria-label="닫기" onClick={() => onDone(null)}>
            <X size={16} />
          </button>
        </div>
        <div className="dialog__body">
          <p style={{ margin: "0 0 10px" }}>{req.message}</p>
          <input ref={input} type="password" className="dialog__input" value={value} onChange={(e) => setValue(e.target.value)} aria-label="암호" autoComplete="off" />
          {req.error && <p style={{ margin: "8px 0 0", color: "var(--danger, #d33)" }}>{req.error}</p>}
        </div>
        <div className="dialog__foot">
          <button className="dialog__btn" onClick={() => onDone(null)}>
            취소
          </button>
          <button className="dialog__btn dialog__btn--primary" onClick={() => onDone(value)}>
            열기
          </button>
        </div>
      </div>
    </div>
  );
}
