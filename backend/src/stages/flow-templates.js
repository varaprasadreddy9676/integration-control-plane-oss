'use strict';

const { validateLifecycleConfig } = require('../services/lifecycle-config');

const URL_INPUTS = {
  whatsappUrl: { name: 'whatsappUrl', label: 'WhatsApp target URL', type: 'url', required: true },
  smsUrl: { name: 'smsUrl', label: 'SMS target URL', type: 'url', required: true },
  sendUrl: { name: 'sendUrl', label: 'Reminder target URL', type: 'url', required: true },
};
const EVENT_TYPE_INPUT = { name: 'eventType', label: 'Appointment change event', type: 'eventType', required: true };

function send(id, name, url) {
  return {
    id, name, hook: 'after_delivery', effect: 'observe',
    runner: { type: 'send', config: { target: { url, method: 'POST', body: '{{ event }}' } } },
  };
}

function wait(id, window) {
  return {
    id, name: 'Wait for the send window', hook: 'after_delivery', effect: 'observe',
    runner: { type: 'wait', config: { window: { ...window, timezone: 'org', onOutside: 'delay' } } },
  };
}

function condition(id, expression, then, otherwise) {
  return {
    id, name: 'Choose the next step', hook: 'after_delivery', effect: 'observe',
    runner: { type: 'condition', config: { if: expression, then, else: otherwise } },
  };
}

const definitions = [
  {
    id: 'whatsapp-sms-fallback',
    name: 'WhatsApp then SMS fallback',
    description: 'Send WhatsApp, wait for the permitted send window, then send SMS if the first send failed.',
    inputs: [URL_INPUTS.whatsappUrl, URL_INPUTS.smsUrl],
    build: ({ whatsappUrl, smsUrl }) => ({
      name: 'WhatsApp then SMS fallback', direction: 'OUTBOUND',
      resourceType: 'appointment', subjectExtraction: { mode: 'PATHS', paths: { appointmentId: 'appointment.id' } },
      lifecycleRules: [],
      stages: [
        send('whatsapp', 'Send WhatsApp', whatsappUrl),
        wait('smsWindow', { start: '09:00', end: '20:00' }),
        condition('fallback', 'ctx.stages.whatsapp.output.deliveryStatus === "FAILED"', 'continue', 'skip_rest'),
        send('sms', 'Send SMS fallback', smsUrl),
      ],
    }),
  },
  {
    id: 'reminder-quiet-hours',
    name: 'Reminder with quiet hours',
    description: 'Hold a reminder until the local daytime send window, then deliver it.',
    inputs: [URL_INPUTS.sendUrl],
    build: ({ sendUrl }) => ({
      name: 'Reminder with quiet hours', direction: 'OUTBOUND',
      resourceType: 'appointment', subjectExtraction: { mode: 'PATHS', paths: { appointmentId: 'appointment.id' } },
      lifecycleRules: [],
      stages: [
        wait('quietHours', { start: '09:00', end: '20:00' }),
        send('reminder', 'Send reminder', sendUrl),
      ],
    }),
  },
  {
    id: 'cancel-on-appointment-change',
    name: 'Cancel reminders when appointment changes',
    description: 'Send the reminder and cancel pending reminders when its appointment changes.',
    inputs: [URL_INPUTS.sendUrl, EVENT_TYPE_INPUT],
    build: ({ sendUrl, eventType }) => ({
      name: 'Cancel reminders when appointment changes', direction: 'OUTBOUND',
      resourceType: 'appointment', subjectExtraction: { mode: 'PATHS', paths: { appointmentId: 'appointment.id' } },
      lifecycleRules: [{ eventTypes: [eventType], action: 'CANCEL_PENDING', matchKeys: ['appointmentId'] }],
      stages: [send('reminder', 'Send reminder', sendUrl)],
    }),
  },
];

const byId = new Map(definitions.map((definition) => [definition.id, definition]));

function listFlowTemplates() {
  return definitions.map(({ build, ...template }) => template);
}

function buildFlowTemplate(id, inputs = {}) {
  const definition = byId.get(id);
  if (!definition) throw new Error('Unknown flow template');
  for (const field of definition.inputs) {
    if (field.required && !inputs[field.name]) {
      throw Object.assign(new Error(`${field.label} is required`), { statusCode: 400 });
    }
  }
  const integration = definition.build(inputs);
  const lifecycle = validateLifecycleConfig(integration);
  if (!lifecycle.valid) throw Object.assign(new Error(lifecycle.error), { statusCode: 400 });
  return { templateId: id, integration };
}

module.exports = { listFlowTemplates, buildFlowTemplate };
