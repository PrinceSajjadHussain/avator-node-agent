import { Component, type ErrorInfo, type ReactNode } from "react";

interface Props {
  children: ReactNode;
}
interface State {
  hasError: boolean;
}

/** Catches WebGL/render failures in the avatar canvas so they don't blank the whole app. */
export class AvatarErrorBoundary extends Component<Props, State> {
  state: State = { hasError: false };

  static getDerivedStateFromError(): State {
    return { hasError: true };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error("[aera] avatar stage crashed:", error, info.componentStack);
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="flex h-full w-full flex-col items-center justify-center gap-2 rounded-[inherit] bg-void-2/60 px-4 text-center">
          <span className="text-2xl text-err">◆</span>
          <p className="font-mono text-[0.65rem] uppercase tracking-widest text-ink-faint">
            Avatar view crashed
          </p>
          <p className="max-w-[16rem] text-xs text-ink-dim">
            Your graphics driver or browser couldn't render the 3D face. Chat still works below.
          </p>
        </div>
      );
    }
    return this.props.children;
  }
}
