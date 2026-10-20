import { Component, ReactNode } from "react";
import { AlertTriangle } from "lucide-react";

interface State {
  error: Error | null;
}

/**
 * 뷰어에서 그리기 오류가 나도 앱 화면 전체가 비지 않게 막는다.
 * (편집 중 오류면 다시 그리기를 눌러 이어 갈 수 있다. 문서 상태는 뷰어 안에 있어 새로 그리면 처음부터)
 */
export default class ViewerBoundary extends Component<{ children: ReactNode }, State> {
  state: State = { error: null };

  static getDerivedStateFromError(error: Error): State {
    return { error };
  }

  componentDidCatch(error: Error) {
    console.error("뷰어 오류", error);
  }

  render() {
    if (!this.state.error) return this.props.children;
    return (
      <div className="viewer-message viewer-message--error">
        <AlertTriangle size={22} />
        <span>문서를 그리다 문제가 생겼어요: {this.state.error.message}</span>
        <button className="dialog__btn" onClick={() => this.setState({ error: null })}>
          다시 그리기
        </button>
      </div>
    );
  }
}
