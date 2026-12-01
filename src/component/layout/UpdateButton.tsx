import { useEffect, useRef, useState } from "react";
import { Download, RefreshCw } from "lucide-react";
import { check, Update } from "@tauri-apps/plugin-updater";
import { relaunch } from "@tauri-apps/plugin-process";
import { ask, message } from "@tauri-apps/plugin-dialog";

interface Props {
  /** 저장하지 않은 고침이 있으면 버려도 되는지 묻는다 (설치하면 앱이 꺼지므로) */
  confirmLeave: () => Promise<boolean>;
}

type State =
  | { kind: "idle" }
  | { kind: "checking" }
  | { kind: "available"; update: Update }
  | { kind: "downloading"; percent: number | null };

/**
 * 앱 안 업데이트.
 * 켜고 몇 초 뒤 GitHub 릴리스의 latest.json 을 조용히 확인해 새 버전이 있으면 버튼을 띄우고,
 * 평소에는 작은 '업데이트 확인' 버튼으로 직접 확인한다. 받은 설치 파일은 앱에 든 공개 키로 서명을 확인한 뒤 설치한다.
 */
export default function UpdateButton({ confirmLeave }: Props) {
  const [state, setState] = useState<State>({ kind: "idle" });
  // 설치 확인 · 받기가 겹치지 않게 (버튼을 빠르게 두 번 눌러도 한 번만)
  const busy = useRef(false);

  // 켜고 3초 뒤 한 번 조용히 확인 (실패는 알리지 않는다).
  // StrictMode 는 효과를 두 번 돌리며 첫 타이머를 정리하므로 남는 것은 하나다
  useEffect(() => {
    const t = window.setTimeout(() => {
      check()
        .then((u) => {
          if (u) setState((s) => (s.kind === "idle" ? { kind: "available", update: u } : s));
        })
        .catch(() => undefined);
    }, 3000);
    return () => window.clearTimeout(t);
  }, []);

  const install = async (u: Update) => {
    if (busy.current) return;
    busy.current = true;
    try {
      const yes = await ask(`새 버전 ${u.version} 이 있어요. (지금 ${u.currentVersion})\n\n설치하면 앱이 꺼졌다가 다시 켜집니다.`, {
        title: "omnidoc 업데이트",
        kind: "info",
        okLabel: "지금 설치",
        cancelLabel: "나중에",
      });
      if (!yes || !(await confirmLeave())) return;
      let total = 0;
      let got = 0;
      let shown = -1;
      setState({ kind: "downloading", percent: null });
      try {
        await u.downloadAndInstall((e) => {
          if (e.event === "Started") total = e.data.contentLength ?? 0;
          if (e.event === "Progress" && total > 0) {
            got += e.data.chunkLength;
            const percent = Math.min(100, Math.round((got / total) * 100));
            // 조각마다가 아니라 숫자가 바뀔 때만 다시 그린다
            if (percent !== shown) {
              shown = percent;
              setState({ kind: "downloading", percent });
            }
          }
        });
        // Windows 는 설치 단계에서 앱이 저절로 꺼지고, macOS 는 여기서 다시 켠다
        await relaunch();
      } catch (e) {
        setState({ kind: "available", update: u });
        await message(`업데이트를 설치하지 못했어요.\n${String(e)}`, { title: "omnidoc 업데이트", kind: "error" });
      }
    } finally {
      busy.current = false;
    }
  };

  const checkNow = async () => {
    if (busy.current) return;
    setState({ kind: "checking" });
    let u: Update | null;
    try {
      u = await check();
    } catch (e) {
      setState({ kind: "idle" });
      await message(`업데이트를 확인하지 못했어요. 잠시 뒤 다시 해 보세요.\n${String(e)}`, { title: "omnidoc 업데이트", kind: "error" });
      return;
    }
    if (u) {
      setState({ kind: "available", update: u });
      await install(u);
    } else {
      setState({ kind: "idle" });
      await message("최신 버전을 쓰고 있어요.", { title: "omnidoc 업데이트", kind: "info" });
    }
  };

  if (state.kind === "available") {
    return (
      <button className="button button--primary button--sm toolbar__update" onClick={() => install(state.update)} title="새 버전 설치">
        <Download size={14} />
        업데이트 {state.update.version}
      </button>
    );
  }
  if (state.kind === "downloading") {
    return (
      <button className="button button--sm toolbar__update" disabled>
        <Download size={14} />
        받는 중{state.percent === null ? "…" : ` ${state.percent}%`}
      </button>
    );
  }
  return (
    <button className="icon-button toolbar__update" onClick={checkNow} disabled={state.kind === "checking"} title="업데이트 확인" aria-label="업데이트 확인">
      <RefreshCw size={15} className={state.kind === "checking" ? "spin" : undefined} />
    </button>
  );
}
