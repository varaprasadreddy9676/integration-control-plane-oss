'use strict';

jest.mock('../../src/utils/runtime', () => ({ fetch: jest.fn(), AbortController: class { constructor(){this.signal={};} abort(){} }, uuidv4: jest.fn(()=>'trace-test') }));
jest.mock('../../src/config', () => ({ scheduler:{ enabled:true, intervalMs:60000, batchSize:1, concurrency:1 }, security:{} }));
jest.mock('../../src/services/destination-http-client', () => ({ requestFetchForOrg: jest.fn() }));
const mockStatus=jest.fn(); const mockSuccess=jest.fn(); const mockGetSuccessful=jest.fn(); const mockPending=jest.fn(); const mockIntegration=jest.fn();
jest.mock('../../src/data', () => ({ checkCircuitState:jest.fn(async()=>({isOpen:false})), recordDeliveryFailure:jest.fn(async()=>{}), updateScheduledIntegrationStatus:(...a)=>mockStatus(...a), recordDeliverySuccess:(...a)=>mockSuccess(...a), getSuccessfulScheduledExecutions:(...a)=>mockGetSuccessful(...a), getPendingScheduledIntegrations:(...a)=>mockPending(...a), getIntegration:(...a)=>mockIntegration(...a), resetStuckProcessingIntegrations:jest.fn(async()=>0), getSentRecurringIntegrations:jest.fn(async()=>[]), refreshScheduledProcessingHeartbeat:jest.fn(async()=>true) }));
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

describe('scheduler completion compares destination ids', () => {
  const partnerA={id:'act_aaaaaaaaaaaa',name:'A',targetUrl:'https://a.example.test'};
  const partnerB={id:'act_bbbbbbbbbbbb',name:'B',targetUrl:'https://b.example.test'};
  const partnerC={id:'act_cccccccccccc',name:'C',targetUrl:'https://c.example.test'};
  const scheduled={id:'scheduled-1',orgId:9,integrationConfigId:'integration-1',status:'PROCESSING',attemptCount:1,payload:{},eventType:'test.event'};
  const { deliverSingleAction } = require('../../src/processor/delivery-engine');
  const sent = () => deliverSingleAction.mock.calls.map((call) => call[1]);
  const run = async () => { const stop=startSchedulerWorker(); await new Promise(resolve=>setImmediate(resolve)); await new Promise(resolve=>setImmediate(resolve)); await stop(); };
  const done = (...executions) => mockGetSuccessful.mockResolvedValue({ executions, rowSucceeded:false, logId:'log-1' });
  beforeEach(() => {
    jest.clearAllMocks();
    mockIntegration.mockResolvedValue({id:'integration-1',isActive:true,actions:[partnerA]});
    mockStatus.mockResolvedValue(true); mockSuccess.mockResolvedValue(undefined);
    mockPending.mockResolvedValue([]);
    mockPending.mockResolvedValueOnce([scheduled]);
    deliverSingleAction.mockResolvedValue({ status: 'SUCCESS' });
    mockGetSuccessful.mockResolvedValue({executions:[],rowSucceeded:false,logId:'log-1'});
  });
  it('marks a one-destination occurrence SENT when that destination succeeded', async () => {
    done({ actionId: partnerA.id, actionIndex: 0 });
    await run();
    expect(mockStatus).toHaveBeenCalledWith('scheduled-1','SENT',expect.objectContaining({deliveryLogId:'log-1'}));
    expect(sent()).toEqual([]);
  });
  it('marks SENT when every destination succeeded, wherever they sit now', async () => {
    done({ actionId: partnerA.id, actionIndex: 0 }, { actionId: partnerB.id, actionIndex: 1 });
    mockIntegration.mockResolvedValue({id:'integration-1',isActive:true,actions:[partnerB,partnerA]});
    await run();
    expect(mockStatus).toHaveBeenCalledWith('scheduled-1','SENT',expect.any(Object));
    expect(sent()).toEqual([]);
  });
  it('requires success for each destination id: a removed destination does not stand in for the ones that are left', async () => {
    done({ actionId: partnerA.id, actionIndex: 0 }, { actionId: partnerB.id, actionIndex: 1 });
    mockIntegration.mockResolvedValue({id:'integration-1',isActive:true,actions:[partnerB,partnerC]});
    await run();
    // Marked SENT only after C was actually sent: the removed destination A did not count for it.
    expect(sent()).toEqual([partnerC]);
  });
  it('after a reorder, sends only the destination that has not succeeded', async () => {
    done({ actionId: partnerA.id, actionIndex: 0 });
    mockIntegration.mockResolvedValue({id:'integration-1',isActive:true,actions:[partnerB,partnerA]});
    await run();
    expect(sent()).toEqual([partnerB]);
  });
  it('old records without ids resolve when there is one destination', async () => {
    done({ actionIndex: 0 });
    await run();
    expect(mockStatus).toHaveBeenCalledWith('scheduled-1','SENT',expect.any(Object));
  });
  it('old records without ids and two destinations: nothing is sent, the occurrence is held with the reason', async () => {
    done({ actionIndex: 0 });
    mockIntegration.mockResolvedValue({id:'integration-1',isActive:true,actions:[partnerB,partnerA]});
    await run();
    expect(sent()).toEqual([]);
    expect(mockStatus).toHaveBeenCalledWith('scheduled-1','FAILED',expect.objectContaining({errorMessage:'Destination changed since this delivery: review before sending'}));
  });
  it('old records with a unique name and an unchanged URL resolve', async () => {
    done({ actionIndex: 0, actionName: 'A', targetUrl: partnerA.targetUrl }, { actionIndex: 1, actionName: 'B', targetUrl: partnerB.targetUrl });
    mockIntegration.mockResolvedValue({id:'integration-1',isActive:true,actions:[partnerB,partnerA]});
    await run();
    expect(mockStatus).toHaveBeenCalledWith('scheduled-1','SENT',expect.any(Object));
  });
});
