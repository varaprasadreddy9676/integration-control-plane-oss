import { DLQManagement } from '../components/DLQManagement';
import { PageTemplate } from '../../../components/common/PageTemplate';

export const DLQRoute = () => {
  return (
    <PageTemplate
      className="dlq-workspace"
      title="Dead letters"
      description="Deliveries that failed: why each one failed, whether it is tried again, and what you can do."
      compact
    >
      <DLQManagement />
    </PageTemplate>
  );
};
