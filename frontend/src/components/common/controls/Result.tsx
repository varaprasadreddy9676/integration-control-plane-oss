import type { ReactNode } from 'react';
import { Icon as GatewayIcon } from '../Icon';
import './result.css';

export interface ResultProps {
  status: 'error';
  title: ReactNode;
  subTitle?: ReactNode;
  /** Buttons under the text. */
  extra?: ReactNode;
}

export const Result = ({ status, title, subTitle, extra }: ResultProps) => (
  <div className="ui-result" data-status={status}>
    <GatewayIcon name="CloseCircleFilled" className="ui-result-icon" aria-hidden="true" />
    <h2 className="ui-result-title">{title}</h2>
    {subTitle && <div className="ui-result-subtitle">{subTitle}</div>}
    {extra && <div className="ui-result-extra">{extra}</div>}
  </div>
);
