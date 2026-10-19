import { useCallback, useEffect, useState } from "react";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { inspectDocument, pickDocumentPath } from "./api/document";
import { DocumentInfo } from "./types/document";
import ViewerHost from "./component/viewer/ViewerHost";
import "./App.css";

function App() {
  const [doc, setDoc] = useState<DocumentInfo | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);

  const openPath = useCallback(async (path: string) => {
    try {
      setDoc(await inspectDocument(path));
      setError(null);
    } catch (e) {
      setError(String(e));
    }
  }, []);

  const openFromDialog = async () => {
    const path = await pickDocumentPath();
    if (path) await openPath(path);
  };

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
    <div className={`app${dragging ? " dragging" : ""}`}>
      <header className="toolbar">
        <strong className="brand">omnidoc</strong>
        <button onClick={openFromDialog}>열기</button>
        {doc && <span className="muted">{doc.name}</span>}
      </header>

      {error && <div className="error">{error}</div>}

      <main className="workspace">
        {doc ? (
          <ViewerHost doc={doc} />
        ) : (
          <div className="empty">
            <p>문서를 여기로 끌어다 놓거나 [열기]를 누르세요.</p>
            <p className="muted">HWP · HWPX · DOCX · DOC · XLSX · XLS · PPTX · PPT · PDF · CSV · TXT · MD</p>
          </div>
        )}
      </main>
    </div>
  );
}

export default App;
