import React from "react";

interface State {
  error: Error | null;
}

export class ErrorBoundary extends React.Component<
  { children: React.ReactNode },
  State
> {
  state: State = { error: null };

  static getDerivedStateFromError(error: Error): State {
    return { error };
  }

  render() {
    if (this.state.error) {
      return (
        <div
          style={{
            width: "100%",
            height: "100%",
            display: "flex",
            flexDirection: "column",
            alignItems: "center",
            justifyContent: "center",
            background: "var(--bg)",
            color: "var(--text)",
            padding: 32,
            textAlign: "center",
          }}
        >
          <h1 style={{ fontFamily: "var(--font-serif)", fontSize: 38, margin: "0 0 10px" }}>
            Something went wrong
          </h1>
          <p style={{ color: "var(--text-muted)", maxWidth: 520, margin: "0 0 22px", fontSize: 14 }}>
            {this.state.error.message || "Unexpected render error"}
          </p>
          <button
            className="btn-primary"
            onClick={() => {
              this.setState({ error: null });
              window.location.reload();
            }}
          >
            Reload Alder
          </button>
        </div>
      );
    }
    return this.props.children;
  }
}
