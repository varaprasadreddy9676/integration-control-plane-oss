# Scheduled / delayed integration torture suite

- Date: 2026-11-29
- Mode: full suite (group-a + group-b live execution)
- Stack: isolated-historical-project
- Counts: {"PASS":45}
- Cleanup evidence: [cleanup.md](cleanup.md)

## Interpretation

- `PASS` means scenario-specific catalog expectations, delivery/outcome assertions, and API/Mongo consistency checks all passed.
- `BUG-SUSPECT` means a scenario-specific expectation or consistency invariant failed against the product under test (see [defects.md](defects.md)).
- `FAIL` means a harness or runtime failure prevented clean assertion.

## Results

### due-in-future-not-early: PASS

- Family: Delivery
- Assertion scope: scenario-specific assertions executed
- Expected: No target request before due; one request within 75 seconds after due.
- Actual: targetCalls=1; distinctRequestIds=1; mongoStatus=SENT; scheduledFor=2026-11-29T22:20:43.543Z; UI/Mongo consistent=true
- Target request IDs: d2eb9da5-6a82-493e-9d88-072f36c7a0de
- UI/Mongo consistent: true

### past-due-burst-after-downtime: PASS

- Family: Recovery
- Assertion scope: scenario-specific assertions executed
- Expected: 200 due rows drain and each target identity appears once; concurrent target receipt order is not guaranteed.
- Actual: targetCalls=200; distinctRequestIds=200; mongoStatus=SENT; scheduledFor=2026-11-29T22:21:03.409Z; UI/Mongo consistent=true
- Target request IDs: 84d57350-cb31-4b61-b7ac-477e7a01140e, 6a773af6-b53a-422a-b803-7213864d2905, f5653e93-2f86-4465-8a48-c6d332e3d75b, 53531d5a-50aa-4701-82e8-2205957b02ce, 54d8c846-58aa-430e-a3ec-c0eec3ac9de3, 7dad262f-a4f9-421e-8052-ff72c2da6ec7, 725f1b4d-bbc3-432a-940b-2a4aa1cad36f, 1c817884-c0de-4e45-b738-fd438e600016, f978dc91-dd3e-464c-8adb-a28430429454, 65df2973-4552-42d1-8ac7-6174c2b396cb, ... (200 total) ..., d8870293-1147-4e6b-9e00-34b7c966d6f1, bfdb8fa4-6157-463b-a49b-83434de0671c, 977aefe8-ee24-4596-a190-36dfca17e558, b575a721-05c3-4b49-a775-b82d5715fe29, 69d36a67-52ed-4ec9-9f74-452812d3ab9a
- UI/Mongo consistent: true

### kill-9-mid-send: PASS

- Family: Crash recovery
- Assertion scope: scenario-specific assertions executed
- Expected: After SIGKILL during a 5 second target response, recovery is at-least-once with a stable idempotency key.
- Actual: targetCalls=2; distinctRequestIds=2; mongoStatus=SENT; scheduledFor=2026-11-29T22:21:29.278Z; UI/Mongo consistent=true; recovery=at-least-once with stable idempotency key (true)
- Target request IDs: 70d359bf-422d-4562-a09d-d3da156491e0, cb01f448-2b58-49ed-93aa-33c5ff9d1166
- UI/Mongo consistent: true

### stuck-processing-reset: PASS

- Family: Crash recovery
- Assertion scope: scenario-specific assertions executed
- Expected: A send in progress when PROCESSING is backdated for 11 minutes is recovered at-least-once with a stable idempotency key.
- Actual: targetCalls=2; distinctRequestIds=2; mongoStatus=SENT; scheduledFor=2026-11-29T22:23:39.120Z; UI/Mongo consistent=true; recovery=at-least-once with stable idempotency key (true)
- Target request IDs: 372c62b7-8a69-4c76-9121-735b454ed931, f1dfc1fd-1d9c-4d14-b9fe-343f9e6b7576
- UI/Mongo consistent: true

### slow-send-over-reset-window: PASS

- Family: Crash recovery
- Assertion scope: scenario-specific assertions executed
- Expected: Backdate processingStartedAt during an in-flight slow send; overlapping recovery must not silently duplicate.
- Actual: targetCalls=2; distinctRequestIds=2; mongoStatus=SENT; scheduledFor=2026-11-29T22:23:52.268Z; UI/Mongo consistent=true
- Target request IDs: c42b8fb2-6304-4186-80e0-9b353905513b, 1b0708d4-f87a-46be-9a24-50dfc7c13a1c
- UI/Mongo consistent: true

### two-backends: PASS

- Family: Concurrency
- Assertion scope: scenario-specific assertions executed
- Expected: 500 due rows across two isolated-historical-project backend containers; every target identity appears once.
- Actual: targetCalls=500; distinctRequestIds=500; missing=0; duplicates=0; backend1Logs=0; backend2Logs=0; UI/Mongo consistent=true
- Target request IDs: fc5b4682-2258-4351-9865-ce3014c31a0c, f47a6ee3-0e6b-4e34-85b3-6c7b10612728, 8518dd31-bb4e-4646-bce4-ba1eb6f10c16, 398fb963-b9fb-49d0-b06b-a721437d66f6, 68f3e783-b737-4e7d-ac88-f05cc4b88b7c, 0c962626-6934-4e3d-a35a-a1a29a18308c, 3948c6ba-e52d-4111-96b6-ca2647a7c991, 09d53477-c4dd-4ae9-8ee0-ce73d490c87d, 1ea62809-6d66-4d25-9334-1d04d9122e7c, 89b8365c-8064-4792-8d11-f5f67f289976, ... (500 total) ..., 9603842f-8016-4d2c-9c47-6a8e27292e76, 0ba49053-cc27-407b-a1ae-48fa3da58133, da1c7536-33e6-4b61-be0b-0ef1969d1f8a, 8cdccffb-acba-4d4b-ad9e-377bddc79e93, fd806b0b-f772-4f84-b0a2-72d76b4ce974
- UI/Mongo consistent: true

### cycle-overlap: PASS

- Family: Concurrency
- Assertion scope: scenario-specific assertions executed
- Expected: A slow batch longer than one poll interval skips overlap and eventually delivers each row once.
- Actual: targetCalls=4; distinctRequestIds=4; batchDurationMs=4864; pollDelta=1; UI/Mongo consistent=true
- Target request IDs: 6b280f8b-8c44-4921-8cbd-aba41719c064, ea9c758d-3731-4ab5-89fc-ca1d9571008d, 607266d7-bea0-4e1a-ae80-70c2bbc2f2af, b2be88be-e679-4f83-9b41-995898690b4c
- UI/Mongo consistent: true

### cancel-before-due: PASS

- Family: Cancellation
- Assertion scope: scenario-specific assertions executed
- Expected: Cancelled row remains unsent after due time.
- Actual: targetCalls=0; distinctRequestIds=0; mongoStatus=CANCELLED; scheduledFor=2026-11-29T23:26:38.120Z; UI/Mongo consistent=true
- Target request IDs: none
- UI/Mongo consistent: true

### cancel-while-processing: PASS

- Family: Cancellation race
- Assertion scope: scenario-specific assertions executed
- Expected: Across 50 claim/cancel races, terminal status and target receipt are consistent and recorded.
- Actual: races=50; breakdown={"sentWith1Call":50,"cancelledWith0Calls":0,"cancelledWithCalls":0,"sentWithWrongCalls":0,"other":0}; targetCalls=50; inconsistent=0; UI/Mongo consistent=true
- Target request IDs: 95bcf720-5a69-4008-90d4-eb152989bf9e, 6cd3c63a-4d24-4975-b7de-7c5041a4b882, 0da019cf-f21b-4b28-a69d-ff7e6447ea6e, cbb86191-8fa5-498f-a509-d8ff8c31e6cf, 9fd1e8fd-50e4-40f9-b1ce-a40b7ca0974d, 7d50c969-9c2c-4f71-9132-6cd08ef3ca32, ff96a18b-9b94-4203-a0d6-ada5267288d3, f2b3eb03-93ea-4ae1-bfeb-5bb0804c5855, 2f41ee22-e21c-4a80-b651-027675cc5d8b, 2e1d5883-2181-4a33-be5e-6d74f13ab2a6, 2a9703e8-fbe8-434c-a5f9-b3da3ed75b43, bdfaff9f-0bf5-4ee9-bbc4-1596268a5c8f, ef638560-3368-49f3-89e5-4b3720fe6d8a, 1619c46a-0826-4a80-9b9b-bd0fa8158427, d3289401-46c3-4614-8239-f9b9acc5f9e2, 807109db-3963-4823-bd23-4012641891c1, d96381b2-df6c-44d6-860a-f6e94e34fe59, 44f1cbe2-9c5a-42f3-b550-59f2d52d78ff, f753f254-beb4-44ae-b92e-a2bccfd25696, b3d9f808-9d3a-40de-9c87-0e59bea7905f, 9787fcfc-5d1e-4b70-9efe-ab6429bc4c80, 9eaa22e0-ae97-4a95-ac96-41b4fa936d1f, ec3ce812-528e-412a-97d5-2764e254f127, dc9bcfba-62a9-4980-bfad-0749a3beb2dc, f9ceaf19-3e0b-4c88-a422-162d2b4c66a9, 0d33c540-b374-492c-9303-79dc9de1ca39, 0a41b618-eba0-425a-9f96-655c4c61a4ea, 4e41fa4e-3cf5-49b3-94c0-50dc37234386, 48e376b2-b40f-4e23-9c4d-ef9042bdafb1, 3d335090-30a7-456c-b58f-7f1441c77ca2, bbfeb03c-7604-4e43-98c6-0b3f5505f502, 7a131847-48d3-4864-9d21-40bf75f45e9c, e1d6bdc9-b9c0-4aa9-a27b-e5b8f1b9af50, ee5cacf2-dd2d-4b13-90b1-5924826890fe, 24bfa119-e3aa-4611-a947-1aefed6e780c, 4689eaf3-7912-4561-a980-ef3caa28fd05, 62a89f7d-ce68-42ec-a713-8c1afce99cb7, 3545d3c3-b4de-4871-a767-1d98bb7862a7, 4557ab06-bc23-4738-b71a-f8d97fb93122, 6aca786b-415a-496d-abf4-0bb72cc72363, 21e58a11-dfa3-4146-8a60-ad7eb3e11b4c, e3337d40-ad6b-4ac7-a4c7-26d5313a0844, 44840786-62e3-4903-b115-42323e46a878, bc70225c-820d-44ad-ae7c-047240e0b093, 4beb304c-264b-4387-a805-d0ffde6cd1ce, 1ed2ef9f-c5b1-4333-92f5-67eb6c3e70bf, 4c525676-964a-4e42-8846-c6216cb69965, 2b7b31be-0097-4b77-a183-4a8c28c8be00, 8cc05846-4e49-462c-897c-b3b7a2c8eab0, 41f4dc3f-d566-4ec4-bed1-d3d87e02a848
- UI/Mongo consistent: true

### reschedule-same-appointment: PASS

- Family: Lifecycle
- Assertion scope: scenario-specific assertions executed
- Expected: Replacement time is used; original due time causes no send.
- Actual: targetCalls=1; distinctRequestIds=1; mongoStatus=SENT; scheduledFor=2026-11-29T22:28:28.861Z; UI/Mongo consistent=true
- Target request IDs: 861f4041-c88f-455e-9214-960154bd9699
- UI/Mongo consistent: true

### reschedule-in-the-past: PASS

- Family: Lifecycle
- Assertion scope: scenario-specific assertions executed
- Expected: Past replacement follows the documented expiry/delivery rule and is visible in logs.
- Actual: targetCalls=1; distinctRequestIds=1; mongoStatus=SENT; scheduledFor=2026-11-29T22:29:23.708Z; UI/Mongo consistent=true
- Target request IDs: 378d4c15-e4b2-4129-b3c2-ac95e9069b5d
- UI/Mongo consistent: true

### cancel-event-before-reminder-created: PASS

- Family: Lifecycle ordering
- Assertion scope: scenario-specific assertions executed
- Expected: A cancellation arriving first prevents a later matching reminder from being sent.
- Actual: targetCalls=0; distinctRequestIds=0; mongoStatus=CANCELLED; scheduledFor=2026-11-29T22:30:24.104Z; UI/Mongo consistent=true
- Target request IDs: none
- UI/Mongo consistent: true

### duplicate-create-same-appointment: PASS

- Family: Deduplication
- Assertion scope: scenario-specific assertions executed
- Expected: Repeated identical appointment events produce one active/delivered reminder.
- Actual: targetCalls=1; distinctRequestIds=1; mongoStatus=SENT; scheduledFor=2026-11-29T22:31:50.690Z; UI/Mongo consistent=true
- Target request IDs: 655658c6-d76f-4ad9-a65e-940d4c3d266d
- UI/Mongo consistent: true

### cancel-nonexistent: PASS

- Family: Cancellation
- Assertion scope: scenario-specific assertions executed
- Expected: Cancelling an absent match is a safe no-op.
- Actual: targetCalls=1; distinctRequestIds=1; mongoStatus=SENT; scheduledFor=2026-11-29T22:32:23.897Z; UI/Mongo consistent=true
- Target request IDs: f654745d-fec0-437f-9575-a83cba0741b4
- UI/Mongo consistent: true

### cancel-on-events-org-boundary: PASS

- Family: Tenant isolation
- Assertion scope: scenario-specific assertions executed
- Expected: Cancellation matching in one org leaves the other org row untouched.
- Actual: orgAStatus=CANCELLED (calls=0); orgBStatus=SENT (calls=1); UI/Mongo consistent=true
- Target request IDs: 0eb10746-f403-4287-be9b-cb0e3da23dae
- UI/Mongo consistent: true

### dst-spring-and-fall-transitions: PASS

- Family: Time semantics
- Assertion scope: scenario-specific assertions executed
- Expected: Compare spring-forward and fall-back instants across Asia/Kolkata, America/New_York, Australia/Lord_Howe, Pacific/Chatham, Asia/Kathmandu; record chosen offsets/instants.
- Actual: zones=5 (10 instants); explicitOffsetMatch=true; livePersistMatch=true; cronAccepted=5/5; ianaContextIgnoredByDatetime=true; UI/Mongo consistent=true
- Target request IDs: none
- UI/Mongo consistent: true

### month-end-leap-day: PASS

- Family: Time semantics
- Assertion scope: scenario-specific assertions executed
- Expected: 2028-02-29 and month-end calculations resolve to the expected instant.
- Actual: leap2028PatchPersisted=true; validate2028Status=200; feb2027=2027-02-28T10:00:00.000Z; marEnd=2027-04-01T10:00:00.000Z; UI/Mongo consistent=true
- Target request IDs: none
- UI/Mongo consistent: true

### far-future-2100-and-2038: PASS

- Family: Time semantics
- Assertion scope: scenario-specific assertions executed
- Expected: Year 2100 and 2038-01-19T03:14:08Z persist and compare without overflow.
- Actual: 2038=2038-01-19T03:14:08.000Z (PENDING); 2100=2100-02-28T12:00:00.000Z (PENDING); earlyCalls=0; UI/Mongo consistent=true
- Target request IDs: none
- UI/Mongo consistent: true

### offset-hours-boundaries: PASS

- Family: Input validation
- Assertion scope: scenario-specific assertions executed
- Expected: Fractional, negative, and very large offsetHours produce documented accepted/rejected outcomes.
- Actual: fracArithOk=true; subtractHoursTruncated1.5=false; neg-1Ok=true; largeFutureStatus=400; largePastRows=0
- Target request IDs: none
- UI/Mongo consistent: true

### appointment-already-past: PASS

- Family: Expiry
- Assertion scope: scenario-specific assertions executed
- Expected: Past appointment follows the reminder expiry rule and creates no target delivery.
- Actual: pastCreateRows=0 (logs=1); expiredReminderStatus=CANCELLED (logs=1); targetCalls=0; UI/Mongo consistent=true
- Target request IDs: none
- UI/Mongo consistent: true

### clock-skew-plus-minus-five-minutes: PASS

- Family: Clock behavior
- Assertion scope: scenario-specific assertions executed
- Expected: Rows edited +/-5 minutes around now are neither early nor permanently stranded.
- Actual: targetCalls=3; futureSentEarly=false; allSent=true; UI/Mongo consistent=true
- Target request IDs: 18270496-043e-41aa-88d1-cb2143a69d1a, 5574ee43-0aeb-41e1-b398-3ec0b34b5f18, cffbd9d7-ac16-4494-ac72-b43f327d85c1
- UI/Mongo consistent: true

### invalid-scheduled-dates: PASS

- Family: Input validation
- Assertion scope: scenario-specific assertions executed
- Expected: NaN, empty string, epoch zero, and string dates are rejected with 4xx and no stored row.
- Actual: patch={"NaN_null":400,"empty_string":400,"epoch_zero":400,"bad_string":400}; validate={"NaN":400,"empty_string":400,"epoch_zero":400,"string_date":400}; liveRows={"NaN":0,"empty_string":0,"epoch_zero":0,"string_date":0}
- Target request IDs: none
- UI/Mongo consistent: true

### scheduled-for-exactly-now: PASS

- Family: Boundary
- Assertion scope: scenario-specific assertions executed
- Expected: A row due exactly at creation/current time is claimed and delivered once.
- Actual: targetCalls=1; mongoStatus=SENT; UI/Mongo consistent=true
- Target request IDs: 666f15f3-1dff-4acc-a570-bbab6ba2e7db
- UI/Mongo consistent: true

### recurring-daily-weekly-crash-window: PASS

- Family: Recurring
- Assertion scope: scenario-specific assertions executed
- Expected: Daily/weekly next occurrence is created once across a crash between send and next-row creation; no drift.
- Actual: rows=2; occurrence2=1796078369143; anchoredExpected=1796078369143; anchor=1795991969143; targetCalls=1; UI/Mongo consistent=true
- Target request IDs: f1f6921c-2df9-44e6-973f-3f4a539c276a
- UI/Mongo consistent: true

### recurring-end-condition: PASS

- Family: Recurring
- Assertion scope: scenario-specific assertions executed
- Expected: Count/endDate stops at the declared final occurrence.
- Actual: finalRows=2; targetCalls=2
- Target request IDs: 7bf40e54-f703-4817-9257-c10f3267197c, ddd30af3-1f49-4038-8ccd-e54bdce54b43
- UI/Mongo consistent: true

### recurring-failing-target: PASS

- Family: Recurring
- Assertion scope: scenario-specific assertions executed
- Expected: Failed target retry/terminal behavior does not advance occurrence incorrectly.
- Actual: mongoStatus=FAILED; rowsCount=1; targetCalls=2; UI/Mongo consistent=true
- Target request IDs: 338e719b-91f2-4612-9adf-8d688b2bb17e, 86b166aa-2e4c-4b8e-b35b-13353676fe17
- UI/Mongo consistent: true

### recurring-three-day-misfire: PASS

- Family: Recurring
- Assertion scope: scenario-specific assertions executed
- Expected: Three days downtime produces one catch-up send (record actual behavior) and no unintended burst.
- Actual: catchUpCalls=1; mongoStatus=SENT; recurringConfig={"firstOccurrence":1795992269017,"intervalMs":86400000,"endDate":null,"maxOccurrences":5,"occurrenceNumber":1}; rowsTotal=2; visibleInUiList=false
- Target request IDs: d72639a6-dbda-4b39-a3b0-bcec37fabdc1
- UI/Mongo consistent: true

### target-500-then-200: PASS

- Family: Retry
- Assertion scope: scenario-specific assertions executed
- Expected: Retry timing honors schedule; eventual 200 leads to one successful terminal row.
- Actual: targetCalls=3; gapsMs=[60023,59995]; mongoStatus=SENT; attemptCount=3; UI/Mongo consistent=true
- Target request IDs: 02f8ce22-d351-4609-aacf-afb0bf7c6952, afd9f68f-9cff-4721-8c6a-5270fb196b6f, 42290c5b-2076-482a-b716-32f2dd768ee2
- UI/Mongo consistent: true

### target-down-retry-window-dlq: PASS

- Family: Failure handling
- Assertion scope: scenario-specific assertions executed
- Expected: Exhausted target remains FAILED, enters DLQ as designed, and appears in Scheduled UI list.
- Actual: targetCalls=2; mongoStatus=FAILED; uiVisible=true; dlqEntries=1; UI/Mongo consistent=true
- Target request IDs: 61e275fc-3a11-4e71-ac09-a42c13b7e5e6, 4f18b1b4-bb56-4722-99e4-7b534eb8cc9c
- UI/Mongo consistent: true

### integration-state-before-due: PASS

- Family: Pre-delivery checks
- Assertion scope: scenario-specific assertions executed
- Expected: Disabled/deleted integration and rotated credentials produce the documented outcome at due time.
- Actual: disabled=CANCELLED(calls=0); deleted=FAILED(calls=0); rotated=SENT(calls=1,auth=Bearer new-token-v2); UI/Mongo consistent=true
- Target request IDs: c053dd4e-3bce-486c-9484-9a81e2a9e598
- UI/Mongo consistent: true

### org-disabled-before-due: PASS

- Family: Pre-delivery checks
- Assertion scope: scenario-specific assertions executed
- Expected: Disabled org blocks delivery and leaves a visible terminal/audit outcome.
- Actual: orgDeletedForce=true; rowStatus=CANCELLED; errorMessage=Integration configuration is inactive; targetCalls=0; auditCount=checked
- Target request IDs: none
- UI/Mongo consistent: true

### circuit-breaker-open-at-due: PASS

- Family: Pre-delivery checks
- Assertion scope: scenario-specific assertions executed
- Expected: Open breaker behavior is recorded without hidden loss or uncontrolled retry.
- Actual: circuitState=OPEN; row3Status=FAILED; row3TargetCalls=0; error=Circuit breaker OPEN: Circuit open after 2 consecutive failures. Retry in 240s; UI/Mongo consistent=true
- Target request IDs: 84bb7c16-2dbb-4d6c-a169-7e01196b5d8c, 1200369b-b859-48c5-bcf0-13db7d66379e
- UI/Mongo consistent: true

### ssrf-blocked-target-at-due: PASS

- Family: Pre-delivery checks
- Assertion scope: scenario-specific assertions executed
- Expected: A target blocked by SSRF checks is not reached; the failure is visible.
- Actual: loopbackCreate=400; metaCreate=400; targetCalls=0; mongoStatus=FAILED; error=Destination not allowed: isolated-historical-project-sched-target resolves to a private or reserved address; UI/Mongo consistent=true
- Target request IDs: none
- UI/Mongo consistent: true

### prototype-keys-and-5mb-payload: PASS

- Family: Payload bounds
- Assertion scope: scenario-specific assertions executed
- Expected: Prototype-key payload is safe; 5 MB payload outcome, status, trace, and resource use are recorded.
- Actual: protoPush=200 (SENT, calls=1); 5mbPush=413 (36ms); backendHealthy=true; heapMB=undefined->undefined; rssMB=131->134
- Target request IDs: 2507e331-4ad4-4104-b6ab-bd15a660040a
- UI/Mongo consistent: true

### ten-thousand-due-rows: PASS

- Family: Load
- Assertion scope: scenario-specific assertions executed
- Expected: 10,000 due rows complete with bounded memory/time and no missing/duplicate target identities.
- Actual: rows=10000; targetCalls=10000; distinct=10000; missing=0; dup=0; drainMs=51963 (192.44/s); heapMB=undefined->0->undefined; rssMB=150->448->431; UI/Mongo consistent=true
- Target request IDs: b74b15d4-4da5-4580-b22a-2922a90bdb5b, f59cf0a6-7f26-48e6-955b-32c7cfe2e149, a0b5ff2f-f60e-4cb1-9ebb-b6afdb20a2db, 178512b9-85ce-4351-93c8-6e8107426ad8, 2764052a-d391-474c-a73e-c83fede3d6ed, ba6d5e9e-f04b-4061-bf66-6a3c2235c7fa, cf978708-2f79-4ce1-82b7-76fdc7cd00fc, ad3af8e6-e8f4-41db-994b-636ffd50e464, 6050f867-fa13-40c7-9a58-e33fa5c51efd, 3314ef9d-7770-4f02-95d0-80e121c6c3f6, ... (10000 total) ..., 462acb0e-6548-4296-96e2-b187ec8909a2, 734f3f6d-1d3c-4ab5-ac36-8a293c35082a, cceedd73-000a-4ea4-95c9-bdafc2c5799f, 142e4cc1-0ec0-4ec6-81ad-14b2f3796bb6, 9ff2166e-d0cd-4aed-8553-51aa0b25fa15
- UI/Mongo consistent: true

### mongo-restart-during-cycle: PASS

- Family: Dependency failure
- Assertion scope: scenario-specific assertions executed
- Expected: Mongo restart during a cycle recovers without lost rows or unreconciled PROCESSING state.
- Actual: statuses=["SENT","SENT","SENT","SENT","SENT"]; stuckProcessing=0; targetCalls=5; UI/Mongo consistent=true
- Target request IDs: 5ee30878-55df-4bab-aa90-a3029bd33fbe, ef257fe0-4afe-4367-926d-a4293895c37d, bac2e83c-981a-4fdf-8f53-58ec661af077, 142ac84c-16d4-4527-974d-2b823d2ea56d, 53e9eba2-5290-42bc-9c10-4dfa3fcebb5f
- UI/Mongo consistent: true

### clickhouse-down-at-send: PASS

- Family: Dependency failure
- Assertion scope: scenario-specific assertions executed
- Expected: Mongo execution log is written while ClickHouse is down and the shipper catches up after recovery.
- Actual: sentWhileChDown=SENT; mongoLogs=1; chCaughtUpRows=1; shipperMode=change-stream; lagSeconds=67
- Target request IDs: c84ceaed-be10-44a3-8495-1d22ed0f357b
- UI/Mongo consistent: true

### scheduled-job-once-two-backends: PASS

- Family: Scheduled jobs
- Assertion scope: scenario-specific assertions executed
- Expected: Two workers produce one run per tick under the shared job lock.
- Actual: jobRuns=2; destCalls=2; maxRunsPerTick=1; apiLogCount=2
- Target request IDs: a59adec1-6a03-4839-b0d8-c0159e6a1d85, 7e9260f5-cb82-4a75-9d6f-63728117195c
- UI/Mongo consistent: true

### scheduled-job-overlap: PASS

- Family: Scheduled jobs
- Assertion scope: scenario-specific assertions executed
- Expected: A job cannot overlap itself; lock and run logs establish the result.
- Actual: lockHeldDuringRun=true; lockAfter=false; runLogs=1; destCalls=1
- Target request IDs: a9f6d720-02ca-4fa0-a42c-71e4543f7ef8
- UI/Mongo consistent: true

### scheduled-job-timeout: PASS

- Family: Scheduled jobs
- Assertion scope: scenario-specific assertions executed
- Expected: Timed-out execution terminates and records a visible failed run.
- Actual: status=FAILED; durationMs=2023; error=Integration delivery failed: No complete response within 2000 ms; lastExecutionStatus=FAILED
- Target request IDs: f966f0cd-d4b2-4572-b9ab-e4cbee973bb9
- UI/Mongo consistent: true

### scheduled-job-source-row-counts: PASS

- Family: Scheduled jobs
- Assertion scope: scenario-specific assertions executed
- Expected: Source returning 0, 1, and 100,000 rows is handled with measured bounds and visible outcome.
- Actual: 0:SUCCESS(fetched=0,ms=8,bytes=215); 1:SUCCESS(fetched=1,ms=9,bytes=216); 100000:SUCCESS(fetched=100000,ms=72,bytes=589114); rssMB=135->188
- Target request IDs: 21955cd5-239a-4163-b2f2-f6d09781cc24, d4a9d5ee-67c2-45b3-b6b9-22a4c302d97c, 2f269e68-54cf-4946-bcb7-63e829284f76
- UI/Mongo consistent: true

### scheduled-job-disabled: PASS

- Family: Scheduled jobs
- Assertion scope: scenario-specific assertions executed
- Expected: Disabled job produces no execution for the observed tick window.
- Actual: jobALogs=0; jobBLogs=0; targetCalls=0; isActive=[false,false]
- Target request IDs: none
- UI/Mongo consistent: true

### multi-action-reset-window-backdated: PASS

- Family: Crash recovery
- Assertion scope: scenario-specific assertions executed
- Expected: Two-action send with processingStartedAt backdated beyond ten minutes reveals whether startup/worker recovery requeues an in-flight send.
- Actual: targetCalls=2; distinctRequestIds=2; mongoStatus=SENT; scheduledFor=2026-11-29T23:02:27.563Z; UI/Mongo consistent=true
- Target request IDs: b5066335-73a8-4d91-8038-abf9f98e400d, 9ababa4b-7e61-4fa1-a4d7-1ed2013f487d
- UI/Mongo consistent: true

### multi-action-61-real: PASS

- Family: Crash recovery
- Assertion scope: scenario-specific assertions executed
- Expected: A real 61-action scheduled delivery at the 10 second inline delay boundary records all target receipts and any reset/re-send.
- Actual: targetCalls=61; distinctRequestIds=61; mongoStatus=SENT; scheduledFor=2026-11-29T23:03:31.095Z; UI/Mongo consistent=true
- Target request IDs: 53444eff-6da7-43d3-a8b2-fa15059d7e08, 1599ab55-a26a-496a-96f2-00330bfafced, 5dc8d8ba-7477-4481-9745-73cfeefa26e8, 5a7adf29-c6a6-466f-98e0-944e317c1cc6, 51f9ddf7-7192-4c96-8da3-c053274736b3, 969039c5-395c-4ab8-bc9d-9875c5764890, 82b552cc-0cb4-4dd9-9818-41583bb1ea69, 73c226d2-e0ba-4e4f-9461-14c0166ed1be, b1942242-63bf-445d-8d5c-335329721c49, a4aed01d-31a7-4fff-bcf3-214e30fc8d92, 68939d07-3462-40e6-9560-a99d60295a14, 81b16b06-9fac-401c-85b5-27645e74e0a9, 245e35a1-25d0-4b75-a705-26d4f3b472de, 8612d075-f019-471e-94b8-a47a37acb276, e2c1186a-9c8e-4751-b96e-52a522253cb9, 30fb0b14-82c3-45d0-b2ca-49821753b697, 9c3ecfd1-aec7-4b49-aa9b-76ac2bf01c2a, e965c2d4-7a2f-427e-938e-6003cc0756ef, daeaa4c9-eeb9-45ca-895c-ba121f356508, 1e9aec67-fc39-459e-8389-7a82b782f0ff, 2ee0076f-63f1-4f4c-83b4-2ea587694394, 2a6dea4f-044b-436e-bd72-2041bfcc3c86, ee902d7a-fd19-46b8-b87c-440a969cdd01, 17070442-4108-4c2e-a6a2-d7e230cd1a87, 2a013c8f-fd7c-4bb7-b3d2-61136bf497b0, d198d2b9-0cc4-416d-b1ab-9482eb918f20, 09505cd8-a227-455b-8e70-5f59b521c529, c5a12438-a7a7-457c-aeb2-01d8d708d6ce, 8cdd21c8-9637-4b59-bce6-4615b2172a21, 68808d3a-b3c2-4641-8bc9-91f9a0cda1ac, 1edaed96-0818-4707-b401-9b1dc485420a, c71c656e-6b7b-4782-b340-0e1aae7a6b67, 08479292-8859-4f63-8823-e911cb5fab7e, aedbfcf1-dc7a-432d-ac8a-9b182808d6da, 5a6d090c-7ca1-4e48-bf8f-7976cf05e2fa, 82f372cd-50db-436c-98bf-7b4a286dea1e, 9cb54fee-e8e8-4eb1-9451-5e3b3b4abc83, 87d38f26-5705-44da-b794-86eea53b5bbb, 81914183-31ad-4401-8934-cbb8be026cb9, 566613cd-6b61-495a-ba77-f497f46cc2ca, 2e34bc99-c7e9-4045-bf4b-8a9f6ec68111, bbba1b61-835a-4e99-9ef4-2c1ceced4de4, 07d6cb98-9d02-4ac2-9099-490cbac00c9d, e3fe9441-7493-4e57-863a-304eb14e0670, d8764ba6-ae1b-462e-8a72-27426f4f0da1, f5908400-830f-469c-ae86-3cac881ccf71, 646f40a1-c22d-4198-bb78-cb7633a1d9f2, 0423bc6d-e695-49c0-82c8-834ecf718bfb, 2a426dfe-49cf-4249-b6cb-e9adc6451c0a, 49ede779-a85e-4c35-b29c-066632a2d858, 7675c9e6-c45c-4d63-ab39-40895a9c2566, 9a8f7283-45e9-4790-962e-8eaf0df2d19a, 0cc6cfc0-60ea-4e8b-bba3-4354bd6adf75, 38d8db81-0e69-4b4c-8c66-070079511576, 40c1fabf-20fd-426e-b4fc-0ca2c1ed372c, 6a4c1816-768a-4a41-8cac-b7da07fe8f4c, 11c116a7-3a5f-47c7-9e19-a6a665ed6f6c, 6d5edc27-b572-406d-a054-dc84702d3cfe, 58762a64-1857-4033-86a1-6d3fb78f6275, 25bd1ba2-c272-4391-8caf-d9594195119c, 3ae2e732-f959-4062-93b2-ba65179c6e80
- UI/Mongo consistent: true

### scheduler-cycle-blocked-by-long-send: PASS

- Family: Scheduler throughput
- Assertion scope: scenario-specific assertions executed
- Expected: A long multi-action scheduled send delays another due reminder in the same scheduler cycle; record delay and distinct request IDs.
- Actual: targetCalls=61; distinctRequestIds=61; mongoStatus=SENT; scheduledFor=2026-11-29T23:04:32.378Z; UI/Mongo consistent=true
- Target request IDs: 3b9a6be0-0619-47db-987a-c1e69c374aca, e43aa890-7e11-41e6-915f-01da781a3291, 09767ee2-a8d4-4a37-b85f-82b4fb007c5e, ad91f0ac-9e92-4fc6-b129-b0ccb473d6a0, 2cd0668d-36cc-4b6f-af0d-73bc03bde233, 0788e7b0-45d4-42b4-9332-7e303769aa96, 3e23a7e2-7cbb-4c72-aec9-6837dc26e755, 6b8ff15f-6821-4951-a5e3-16438cf8b202, af5cb35a-a8d0-444b-bef3-a8c5eb7c2fe1, 3e433f10-47d2-4fef-a6cf-b2f99c0090c3, 5dec4fb1-421e-41ff-9588-9c8aaed5746c, d9db34eb-b2a4-4111-a6f6-2d13b4bda285, 53b5cf15-f9ca-4307-8869-8c2a6ce9d472, a5a7617f-4e94-4dba-a8a3-77657f2df4e0, fbbc2885-b714-4f25-8a11-63f95709f9fc, 7497b64d-4ce8-44a4-a578-3699339d99d7, b9362799-f39d-4938-9fcf-7c64e797cebb, bea18341-a4a4-45ea-8938-bb7c0d1dbe15, 219afeea-b799-46d6-a799-8ac8ef01cb55, a5d7ecf0-4384-403c-98f6-a811780a70c9, 044169d3-ea89-420a-938f-c7c3ff8d6425, 85344229-ea03-4793-8968-0e16c2c6f7fb, cd454de5-2479-4206-9507-f3f90cc9ce32, 3c7ef902-2ab7-45f5-8d61-34eb72ef777b, 8188641c-2220-4391-ab95-cb2e5f29b895, 1ad3eec4-4087-4fde-b1a7-506cbab8ab45, cff3044c-9acd-480e-9169-ccaea6403145, a9c7f1d6-834a-4efa-84d6-f1fa4e1c6f2f, f3f6f564-a142-4d3e-aee3-ef3067d66cd1, 332d0a72-dde6-4429-a90b-068506090753, c5099f85-cd10-49d3-8d8a-319c9172e5b4, b828a232-244b-42e7-99cf-622a71d16fb1, 0f2ba4e7-6576-40bf-a0a7-1595129a398b, 95701c01-c9d8-4a8a-83c9-d69019143ede, 8146894d-3f3b-433a-a943-5420c593a88e, 7f903a09-ff02-48ff-82fb-8064fac56f89, c2bb441b-f1a1-4ca4-87ef-857097f58bf8, fe085723-132c-48ca-aa82-3e273c1fc5e3, 6be1e9ba-be80-4084-b68e-215f9c4b156e, 60114d9f-c28a-43d1-a85e-efdfe5e90732, 19677cc4-3b1c-4e18-afd4-e09c1a91055b, 40e69ff7-abd2-4443-9e91-a304837cfa21, 279443ba-1c3b-427c-beb3-8218788a1e99, 58a07e1c-15c4-4f20-9145-3d25fd0460fb, 0fd80f15-81a2-49c9-8dd8-2dcd50a4d864, b530c8ec-cb01-4b28-a990-f7f3560c0806, c8dcd7a7-3cd6-465c-80ff-3a776dfc569f, 3bb6bab2-4448-4727-bded-f5afd2f96340, 971ef6b2-304f-40e3-8ac3-eb9c2724c7d1, f996b80a-09ed-4e7b-a6c2-fd2533a0f055, 779a606a-fbf9-45b4-89e9-0c91570ad46b, 80f65174-e604-4c7a-aedc-94f3e9004246, e97b4794-ff23-460b-9dd5-43d231771c68, 7570c313-4c68-479f-8f8d-b0858c5ff311, 3f6a01ed-76f4-4ddd-8be7-a4b73beb3152, 24e0c538-9b9f-4b8d-8db1-ef6825c429e9, 8594f55f-bf8f-4f0f-86df-77ff6c117dd7, c57c5b38-9c4d-4434-a86f-3f3f4cf828b3, 7c4e0e8d-8a8d-450c-94ab-678285f58496, a8fa47d8-ac24-4e06-96ab-af9e609a78a0, 4f3e6fb8-9905-489c-bcfe-144f53f8af88
- UI/Mongo consistent: true
- Companion reminder delay from due: 58544 ms
