import { InputNumber as AntdInputNumber } from 'antd';

// Astryx 0.7.17 has no numeric input control. Keep Ant Design's numeric
// parsing, precision, bounds, and addon behavior intact until one exists.
export const LegacyInputNumber = AntdInputNumber;
