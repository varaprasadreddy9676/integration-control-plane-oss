import type { SchemaField } from '../../../../services/stages-api';

const STATUS_DECISION_FIELD = /status|otherwise|donewhen|expectstatus/i;

/** Keep answer interpretation out of the way while an HTTP step fetches values. */
export const splitGetValueFields = (fields: SchemaField[]) => ({
  request: fields.filter((field) => !STATUS_DECISION_FIELD.test(`${field.name} ${field.label}`)),
  decision: fields.filter((field) => STATUS_DECISION_FIELD.test(`${field.name} ${field.label}`)),
});
