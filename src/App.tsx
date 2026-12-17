import { useCallback, useEffect, useRef, useState } from "react";
import { FileDown, X } from "lucide-react";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { listen } from "@tauri-apps/api/event";
import { ask } from "@tauri-apps/plugin-dialog";
import { inspectDocument, pickDocumentPath, startupPath } from "./api/document";
import { useRecentDocuments } from "./hooks/useRecentDocuments";
import { DocumentInfo } from "./types/document";
import Toolbar from "./component/layout/Toolbar";
import Sidebar from "./component/layout/Sidebar";
import StatusBar from "./component/layout/StatusBar";
import EmptyState from "./component/layout/EmptyState";
import ViewerHost from "./component/viewer/ViewerHost";
import { PasswordHost } from "./component/common/PasswordDialog";
import ConvertDialog from "./component/convert/ConvertDialog";
import "./styles/app.css";
import "./styles/viewer.css";
import "./styles/flow.css";

/** 저장하지 않은 고침을 버리고 계속할지 묻는다 */
async function confirmDiscard(): Promise<boolean> {
  return ask("저장하지 않은 고친 내용이 있어요.\n저장하지 않고 계속할까요? (Ctrl+S로 저장할 수 있어요)", {
    title: "omnidoc",
    kind: "warning",
    okLabel: "저장하지 않음",
    cancelLabel: "취소",
  });
}

function App() {
  const recent = useRecentDocuments();
  const [doc, setDoc] = useState<DocumentInfo | null>(null);
  const [details, setDetails] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);
  const [sidebarOpen, setSidebarOpen] = useState(true);

  // 지금 문서에 저장하지 않은 고침이 있나 (편집 뷰어가 알려 준다)
  const dirty = useRef(false);
  const onModified = useCallback((m: boolean) => {
    dirty.current = m;
  }, []);

  const { add: addRecent } = recent;
  const openPath = useCallback(
    async (path: string, force = false, shell = false) => {
      if (!force && dirty.current && !(await confirmDiscard())) return;
      dirty.current = false;
      try {
        const info = await inspectDocument(path);
        setDoc(shell ? { ...info, launch: "shell" } : info);
        setDetails([]);
        setError(null);
        addRecent(info);
      } catch (e) {
        setError(String(e));
      }
    },
    [addRecent],
  );

  /** 새 통합 문서 (아직 파일 없음: 저장하면 경로를 고른다) */
  const newCount = useRef(1);
  const newWorkbook = useCallback(async () => {
    if (dirty.current && !(await confirmDiscard())) return;
    dirty.current = false;
    const name = `통합 문서${newCount.current++}.xlsx`;
    setDoc({ path: "", name, format: "xlsx", kind: "sheet", size: 0 });
    setDetails([]);
    setError(null);
  }, []);

  /** 새 프레젠테이션 (빈 16:9 한 장. 저장하면 경로를 고른다) */
  const newPresentation = useCallback(async () => {
    if (dirty.current && !(await confirmDiscard())) return;
    dirty.current = false;
    const name = `프레젠테이션${newCount.current++}.pptx`;
    setDoc({ path: "", name, format: "pptx", kind: "slide", size: 0 });
    setDetails([]);
    setError(null);
  }, []);

  const openFromDialog = useCallback(async () => {
    const path = await pickDocumentPath();
    if (path) await openPath(path);
  }, [openPath]);

  // 파일 변환 창. 열려 있으면 끌어다 놓은 파일은 변환 목록으로 간다
  const [converting, setConverting] = useState(false);
  const dropTarget = useRef<((paths: string[]) => void) | null>(null);
  const setDropTarget = useCallback((add: ((paths: string[]) => void) | null) => {
    dropTarget.current = add;
  }, []);

  // 탐색기에서 문서를 열어(연결 프로그램 · 더블클릭) 켜졌으면 그 문서를 바로 연다
  useEffect(() => {
    startupPath()
      .then((path) => {
        if (path) openPath(path, false, true);
      })
      .catch(() => undefined);
    // 처음 한 번만
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "o") {
        e.preventDefault();
        openFromDialog();
      }
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === "n") {
        e.preventDefault();
        newWorkbook();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [openFromDialog, newWorkbook]);

  // 앱이 켜져 있을 때 탐색기에서 다른 문서를 열면 이 창에서 연다
  useEffect(() => {
    const unlisten = listen<string>("open-path", (event) => openPath(event.payload, false, true));
    return () => {
      unlisten.then((fn) => fn());
    };
  }, [openPath]);

  // 창을 닫을 때도 저장하지 않은 고침이 있으면 묻는다
  useEffect(() => {
    const unlisten = getCurrentWindow().onCloseRequested(async (event) => {
      if (dirty.current && !(await confirmDiscard())) event.preventDefault();
    });
    return () => {
      unlisten.then((fn) => fn());
    };
  }, []);

  useEffect(() => {
    const unlisten = getCurrentWebview().onDragDropEvent((event) => {
      const { type } = event.payload;
      if (type === "enter" || type === "over") setDragging(true);
      else if (type === "leave") setDragging(false);
      else if (type === "drop") {
        setDragging(false);
        if (dropTarget.current) return dropTarget.current(event.payload.paths);
        const [first] = event.payload.paths;
        if (first) openPath(first);
      }
    });
    return () => {
      unlisten.then((fn) => fn());
    };
  }, [openPath]);

  return (
    <div className="app">
      <Toolbar
        doc={doc}
        sidebarOpen={sidebarOpen}
        onToggleSidebar={() => setSidebarOpen((v) => !v)}
        onOpen={openFromDialog}
        onConvert={() => setConverting(true)}
        // 표시(dirty)는 그대로 둔다 — 업데이트가 실패하면 고친 내용을 계속 지켜야 한다.
        // 설치는 창 닫기 요청을 거치지 않고 앱을 끝내므로 다시 묻지 않는다 (Windows: 설치 파일을 띄운 뒤 exit)
        confirmLeave={async () => !dirty.current || (await confirmDiscard())}
      />

      <div className="app__main">
        <Sidebar
          open={sidebarOpen}
          items={recent.items}
          activePath={doc?.path ?? null}
          onSelect={openPath}
          onRemove={recent.remove}
          onClear={recent.clear}
        />

        <main className="workspace">
          {error && (
            <div className="banner banner--error" role="alert">
              <span>{error}</span>
              <button className="icon-button icon-button--ghost" onClick={() => setError(null)}>
                <X size={16} />
              </button>
            </div>
          )}

          {doc ? (
            <ViewerHost doc={doc} onStatus={setDetails} onModified={onModified} onReopen={(path) => openPath(path, true)} onNew={newWorkbook} />
          ) : (
            <EmptyState onOpen={openFromDialog} onNew={newWorkbook} onNewSlides={newPresentation} onConvert={() => setConverting(true)} />
          )}

          {dragging && !converting && (
            <div className="drop-overlay">
              <div className="drop-overlay__card">
                <FileDown size={32} strokeWidth={1.75} />
                <span>놓으면 문서가 열립니다</span>
              </div>
            </div>
          )}
        </main>
      </div>

      <StatusBar doc={doc} details={details} />
      {converting && <ConvertDialog onClose={() => setConverting(false)} onDropTarget={setDropTarget} />}
      <PasswordHost />
    </div>
  );
}

export default App;
