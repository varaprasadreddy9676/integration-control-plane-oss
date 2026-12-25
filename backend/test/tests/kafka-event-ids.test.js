'use strict';

jest.mock('kafkajs', () => ({ Kafka: jest.fn() }));
jest.mock('../../src/logger', () => ({ log: jest.fn(), logError: jest.fn() }));

const { KafkaEventSource } = require('../../src/adapters/KafkaEventSource');

describe('ids of Kafka events that carry none', () => {
  const read = (topic, partition, offset, body = {}) => new KafkaEventSource({ orgId: 7, topic })
    ._readMessage(topic, partition, { offset, value: Buffer.from(JSON.stringify({ orgId: 7, eventType: 'E', payload: {}, ...body })) });

  it('differ between partitions and topics, and stay the same for the same message', () => {
    const events = [read('a', 0, '5'), read('a', 1, '5'), read('b', 0, '5')];
    expect(new Set(events.map((event) => event.id)).size).toBe(3);
    expect(new Set(events.map((event) => event.eventId)).size).toBe(3);
    expect(read('a', 1, '5')).toMatchObject({ id: events[1].id, eventId: events[1].eventId, legacyEventId: 'kafka-7-E-5' });
  });

  it('are not made up when the message has its own', () => {
    const event = read('a', 0, '5', { id: 'x', eventId: 'y' });
    expect(event).toMatchObject({ id: 'x', eventId: 'y' });
    expect(event).not.toHaveProperty('legacyEventId');
  });
});
