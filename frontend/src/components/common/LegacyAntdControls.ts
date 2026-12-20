// Transitional boundary for controls whose current behavior still depends on Ant Design.
// Replace exports with Astryx-backed adapters as each component reaches parity.
export {
  App,
  AutoComplete,
  Avatar,
  Badge,
  Breadcrumb,
  Card,
  Col,
  Collapse,
  ConfigProvider,
  DatePicker,
  Descriptions,
  Drawer,
  Dropdown,
  Flex,
  Grid,
  List,
  message,
  Modal,
  notification,
  Pagination,
  Popconfirm,
  Popover,
  Progress,
  Result,
  Row,
  Segmented,
  Skeleton,
  Spin,
  Statistic,
  Steps,
  Table,
  TimePicker,
  Timeline,
  Upload,
  theme,
} from 'antd';

export { Form } from './form';
export type { FormInstance } from './form';
export { LegacyDivider as Divider } from './adapters/Divider';
export { LegacyTooltip as Tooltip } from './adapters/Tooltip';
export { LegacySwitch as Switch } from './adapters/Switch';
export { LegacyCheckbox as Checkbox } from './adapters/Checkbox';
export { LegacyRadio as Radio } from './adapters/Radio';
export { LegacyInputNumber as InputNumber } from './adapters/InputNumber';
export { LegacyInput as Input } from './adapters/Input';
export { LegacySelect as Select } from './adapters/Select';
export { LegacySpace as Space } from './LegacySpace';

export type {
  Breakpoint,
  CollapseProps,
  MenuProps,
  RadioChangeEvent,
  TableColumnsType,
  TablePaginationConfig,
  TableProps,
  ThemeConfig,
  UploadFile,
} from 'antd';
export type { NamePath } from 'antd/es/form/interface';
export type { ColumnType } from 'antd/es/table';
export type { Breakpoint as ResponsiveBreakpoint } from 'antd/es/_util/responsiveObserver';
