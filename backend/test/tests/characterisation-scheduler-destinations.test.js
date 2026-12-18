'use strict';

jest.mock('../../src/utils/runtime', () => ({ fetch: jest.fn(), AbortController: class { constructor(){this.signal={};} abort(){} }, uuidv4: jest.fn(()=>'trace-test') }));
jest.mock('../../src/config', () => ({ scheduler:{ enabled:true, intervalMs:60000, batchSize:1, concurrency:1 }, security:{} }));
jest.mock('../../src/services/destination-http-client', () => ({ requestFetchForOrg: jest.fn() }));
const mockStatus=jest.fn(); const mockSuccess=jest.fn(); const mockGetSuccessful=jest.fn(); const mockPending=jest.fn(); const mockIntegration=jest.fn();
jest.mock('../../src/data', () => ({ updateScheduledIntegrationStatus:(...a)=>mockStatus(...a), recordDeliverySuccess:(...a)=>mockSuccess(...a), getSuccessfulScheduledExecutions:(...a)=>mockGetSuccessful(...a), getPendingScheduledIntegrations:(...a)=>mockPending(...a), getIntegration:(...a)=>mockIntegration(...a), resetStuckProcessingIntegrations:jest.fn(async()=>0), getSentRecurringIntegrations:jest.fn(async()=>[]), refreshScheduledProcessingHeartbeat:jest.fn(async()=>true) }));
jest.mock('../../src/logger', () => ({ log:jest.fn(), logError:jest.fn() }));
jest.mock('../../src/worker-heartbeat', () => ({ markWorkerRunError:jest.fn(), markWorkerRunStart:jest.fn(), markWorkerRunSuccess:jest.fn(), setWorkerState:jest.fn(), stopWorker:jest.fn() }));
jest.mock('../../src/utils/url-check', () => ({ validateTargetUrl:jest.fn(()=>({valid:true})) }));
jest.mock('../../src/processor/auth-helper', () => ({ buildAuthHeaders:jest.fn(async()=>({})) }));
jest.mock('../../src/services/transformer', () => ({ applyTransform:jest.fn(async(_i,p)=>p) }));
jest.mock('../../src/utils/execution-logger', () => ({ createExecutionLogger:()=>({ start:jest.fn(async()=>{}), addStep:jest.fn(), updateStatus:jest.fn(), success:jest.fn(async()=>{}), fail:jest.fn() }) }));
jest.mock('../../src/services/mongo-change-wakeup', () => ({ createMongoChangeWakeup:()=>({ start(){}, stop(){} }) }));
jest.mock('../../src/mongodb', () => ({ getDbSafe:jest.fn(async()=>({ collection:()=>({ find:()=>({sort(){return this;},limit(){return this;},next:async()=>null}) }) })) }));
jest.mock('../../src/utils/retry-config', () => ({ retryCountOrDefault:jest.fn(()=>0) }));
jest.mock('../../src/services/integration-signing', () => ({ generateSignatureHeaders:jest.fn(()=>({})) }));
jest.mock('../../src/services/scheduler', () => ({ calculateNextOccurrence:jest.fn() }));
jest.mock('../../src/services/appointment-reminders', () => ({ evaluateReminderResponse:jest.fn() }));
jest.mock('../../src/middleware/rate-limiter', () => ({ checkRateLimit:jest.fn(async()=>({allowed:true})) }));
jest.mock('../../src/services/pre-delivery-checks', () => ({ checkBeforeDelivery:jest.fn(async()=>null) }));
jest.mock('../../src/stages/attempt', () => ({ createAttemptStages:()=>({beforeSend:async()=>({proceed:true,headers:{},query:{},body:{}}),afterResponse:async()=>({})}) }));
jest.mock('../../src/stages/redaction', () => ({ effectiveRedaction:jest.fn(()=>({})) }));
jest.mock('../../src/processor/delivery-engine', () => ({ deliverSingleAction:jest.fn() }));
jest.mock('../../src/stages/action-steps', () => ({ enqueueActionsAsSteps:jest.fn() }));
jest.mock('../../src/stages/send-helpers', () => ({ headersObject:x=>x, withQuery:x=>x }));
jest.mock('../../src/stages/delivery-shape', () => ({ deliveryResponse:jest.fn() }));
jest.mock('../../src/stages/migration/legacy-decisions', () => ({ preDeliveryDecision:jest.fn() }));
const { startSchedulerWorker } = require('../../src/processor/scheduler-worker');

describe('scheduler destination position characterization', () => {
  const partnerA={id:'partner-a',name:'A',targetUrl:'https://a.example.test'};
  const partnerB={id:'partner-b',name:'B',targetUrl:'https://b.example.test'};
  const partnerC={id:'partner-c',name:'C',targetUrl:'https://c.example.test'};
  const scheduled={id:'scheduled-1',orgId:9,integrationConfigId:'integration-1',status:'PROCESSING',attemptCount:1,payload:{},eventType:'test.event'};
  beforeEach(() => {
    jest.clearAllMocks();
    mockIntegration.mockResolvedValue({id:'integration-1',isActive:true,actions:[partnerA]});
    mockStatus.mockResolvedValue(true); mockSuccess.mockResolvedValue(undefined);
    mockPending.mockResolvedValue([]);
    mockGetSuccessful.mockResolvedValue({actionIndexes:[],rowSucceeded:false,logId:'log-1'});
  });
  // Current behavior: persisted indexes covering this one-action integration cause SENT recovery without a resend.
  it('marks a one-action occurrence SENT when its successful index is zero', async () => {
    mockPending.mockResolvedValueOnce([scheduled]);
    mockGetSuccessful.mockResolvedValue({actionIndexes:[0],rowSucceeded:false,logId:'log-1'});
    mockIntegration.mockResolvedValue({id:'integration-1',isActive:true,actions:[partnerA]});
    const stop=startSchedulerWorker(); await new Promise(resolve=>setImmediate(resolve)); await stop();
    expect(mockStatus).toHaveBeenCalledWith('scheduled-1','SENT',expect.objectContaining({deliveryLogId:'log-1'}));
  });
  // Current behavior: index coverage is accepted despite the actions having changed since those deliveries.
  it('treats prior indexes as complete for the reordered current actions', async () => {
    mockPending.mockResolvedValueOnce([scheduled]);
    mockGetSuccessful.mockResolvedValue({actionIndexes:[0,1],rowSucceeded:false,logId:'log-1'});
    mockIntegration.mockResolvedValue({id:'integration-1',isActive:true,actions:[partnerB,partnerA]});
    const stop=startSchedulerWorker(); await new Promise(resolve=>setImmediate(resolve)); await stop();
    expect(mockStatus).toHaveBeenCalledWith('scheduled-1','SENT',expect.any(Object));
    expect(require('../../src/processor/delivery-engine').deliverSingleAction).not.toHaveBeenCalled();
  });
  // KNOWN BUG: #16
  test.failing('requires success for the stable destination id before marking SENT', async () => {
    mockPending.mockResolvedValueOnce([scheduled]);
    mockGetSuccessful.mockResolvedValue({actionIndexes:[0,1],successfulDestinationIds:['partner-a'],rowSucceeded:false,logId:'log-1'});
    mockIntegration.mockResolvedValue({id:'integration-1',isActive:true,actions:[partnerB,partnerC]});
    const stop=startSchedulerWorker(); await new Promise(resolve=>setImmediate(resolve)); await stop();
    expect(mockStatus).not.toHaveBeenCalledWith('scheduled-1','SENT',expect.any(Object));
  });
});
