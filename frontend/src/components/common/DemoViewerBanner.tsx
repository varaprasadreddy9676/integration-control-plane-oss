import { InlineNotice as Notice } from './InlineNotice';
import { useAuth } from '../../app/auth-context';

export function DemoViewerBanner() {
  const { user } = useAuth();
  if (user?.role !== 'VIEWER' || user.isDemo !== true) return null;
  return (
    <div className="console-margin-bottom-4">
      <Notice
        type="info"
        message="You're exploring a read-only demo."
        action={<a href="/#quickstart">Install your own in 10 minutes →</a>}
      />
    </div>
  );
}
