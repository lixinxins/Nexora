import { Component } from 'react'
export class AppErrorBoundary extends Component {
  state = { hasError: false, error: null }
  static getDerivedStateFromError(error) {
    return { hasError: true, error }
  }
  componentDidCatch(error, info) {
    console.error('[Nexora Error]', error, info)
  }
  render() {
    if (this.state.hasError) {
      if (this.props.active === false) return null
      return (
        this.props.fallback ?? (
          <div role="alert" className="error-boundary">
            <h2>组件渲染出错</h2>
            <pre>{this.state.error?.message}</pre>
            <button onClick={() => this.setState({ hasError: false, error: null })}>重试</button>
          </div>
        )
      )
    }
    return this.props.children
  }
}
