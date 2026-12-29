import React from 'react';
import { Result, Collapse } from '@/components/common/controls';
import { logError } from '../../utils/error-logger';
import { Button } from './LegacyButton';
import { Typography } from './LegacyTypography';
import { withBasePath } from '../../utils/base-path';

const { Paragraph, Text } = Typography;
const { Panel } = Collapse;

interface Props {
  children: React.ReactNode;
  /** When this changes, for example the page address, the failed content is tried again. */
  resetKey?: string;
}

interface State {
  hasError: boolean;
  error?: Error;
  errorInfo?: React.ErrorInfo;
}

export class ErrorBoundary extends React.Component<Props, State> {
  constructor(props: Props) {
    super(props);
    this.state = { hasError: false };
  }

  static getDerivedStateFromError(error: Error): State {
    return { hasError: true, error };
  }

  componentDidCatch(error: Error, errorInfo: React.ErrorInfo) {
    console.error('React Error Boundary caught error:', error, errorInfo);

    // Store error info for display in development mode
    this.setState({ errorInfo });

    logError(
      error,
      {
        componentStack: errorInfo.componentStack,
        type: 'react_error',
        errorBoundary: true,
      },
      'ui_error' // Category: UI/React component error
    );
  }

  componentDidUpdate(previous: Props) {
    if (this.state.hasError && previous.resetKey !== this.props.resetKey) {
      this.setState({ hasError: false, error: undefined, errorInfo: undefined });
    }
  }

  handleReset = () => {
    this.setState({ hasError: false, error: undefined, errorInfo: undefined });
    window.location.reload();
  };

  handleGoHome = () => {
    this.setState({ hasError: false, error: undefined, errorInfo: undefined });
    // Use the configured Vite base path so the recovery link works for root and sub-path builds.
    window.location.href = withBasePath('/dashboard', import.meta.env.BASE_URL);
  };

  render() {
    if (this.state.hasError) {
      const isDevelopment = import.meta.env.DEV;

      return (
        <div role="alert" aria-live="assertive" aria-atomic="true" className="console-error-boundary">
          <div className="console-error-boundary-content">
            <Result
              status="error"
              title="Something went wrong"
              subTitle={
                isDevelopment && this.state.error
                  ? this.state.error.message
                  : 'This page could not be shown. Deliveries are not affected. Refresh the page; if it happens again, tell your administrator what you were doing.'
              }
              extra={[
                <Button type="primary" key="refresh" onClick={this.handleReset}>
                  Refresh Page
                </Button>,
                <Button key="home" onClick={this.handleGoHome}>
                  Go to Dashboard
                </Button>,
              ]}
            />

            {isDevelopment && (this.state.error || this.state.errorInfo) && (
              <div className="console-error-boundary-details">
                <Collapse>
                  <Panel header="Error Details (Development Mode Only)" key="1">
                    {this.state.error && (
                      <div className="console-error-boundary-section">
                        <Text strong>Error Message:</Text>
                        <Paragraph className="console-error-boundary-code">{this.state.error.message}</Paragraph>
                      </div>
                    )}

                    {this.state.error?.stack && (
                      <div className="console-error-boundary-section">
                        <Text strong>Stack Trace:</Text>
                        <Paragraph className="console-error-boundary-code console-error-boundary-stack">
                          {this.state.error.stack}
                        </Paragraph>
                      </div>
                    )}

                    {this.state.errorInfo?.componentStack && (
                      <div>
                        <Text strong>Component Stack:</Text>
                        <Paragraph className="console-error-boundary-code console-error-boundary-stack">
                          {this.state.errorInfo.componentStack}
                        </Paragraph>
                      </div>
                    )}
                  </Panel>
                </Collapse>
              </div>
            )}
          </div>
        </div>
      );
    }

    return this.props.children;
  }
}
