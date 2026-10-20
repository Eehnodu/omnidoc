import { useCallback, useEffect, useState } from "react";
import { FileDown, X } from "lucide-react";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { inspectDocument, pickDocumentPath, startupPath } from "./api/document";
import { useRecentDocuments } from "./hooks/useRecentDocuments";
import { DocumentInfo } from "./types/document";
import Toolbar from "./component/layout/Toolbar";
import Sidebar from "./component/layout/Sidebar";
import StatusBar from "./component/layout/StatusBar";
import EmptyState from "./component/layout/EmptyState";
import ViewerHost from "./component/viewer/ViewerHost";
import "./styles/app.css";
import "./styles/viewer.css";
import "./styles/flow.css";

function App() {
  const recent = useRecentDocuments();
  const [doc, setDoc] = useState<DocumentInfo | null>(null);
  const [details, setDetails] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);
  const [sidebarOpen, setSidebarOpen] = useState(true);

  const { add: addRecent } = recent;
  const openPath = useCallback(
    async (path: string) => {
      try {
        const info = await inspectDocument(path);
        setDoc(info);
        setDetails([]);
        setError(null);
        addRecent(info);
      } catch (e) {
        setError(String(e));
      }
    },
    [addRecent],
  );

  const openFromDialog = useCallback(async () => {
    const path = await pickDocumentPath();
    if (path) await openPath(path);
  }, [openPath]);

  // 탐색기에서 문서를 열어(연결 프로그램 · 더블클릭) 켜졌으면 그 문서를 바로 연다
  useEffect(() => {
    startupPath()
      .then((path) => {
        if (path) openPath(path);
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
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [openFromDialog]);

  useEffect(() => {
    const unlisten = getCurrentWebview().onDragDropEvent((event) => {
      const { type } = event.payload;
      if (type === "enter" || type === "over") setDragging(true);
      else if (type === "leave") setDragging(false);
      else if (type === "drop") {
        setDragging(false);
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
            <ViewerHost doc={doc} onStatus={setDetails} />
          ) : (
            <EmptyState onOpen={openFromDialog} />
          )}

          {dragging && (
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
    </div>
  );
}

export default App;
