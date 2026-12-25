# Before the redesign and after removing Ant Design

Both measured on the same computer (Apple M5, 32 GB) with `npm run perf:baseline`, `PERF_IDLE_MINUTES=2`, sample data `busy`. The December baseline came from another computer, so it is not comparable. Other work was running during the second measurement, which can only make it look slower.

| | Before (`df54a41`) | After (`12fad97`) | Target |
|---|---|---|---|
| Overview, first useful data (p75) | 514 ms | 595 ms | < 2,000 ms |
| Integrations, first useful data (p75) | 512 ms | 590 ms | < 2,000 ms |
| Deliveries, first useful data (p75) | 513 ms | 572 ms | < 2,000 ms |
| Overview, sent to the browser | 1,008 kB | 942 kB | |
| Integrations, sent to the browser | 891 kB | 776 kB | |
| Deliveries, sent to the browser | 1,038 kB | 919 kB | |
| Typing in search (p75) | 32 ms | 32 ms | < 100 ms |
| Opening a delivery, response (p75) | 32 ms | 32 ms | < 100 ms |
| Opening a delivery, details usable (p75) | 292 ms | 359 ms | < 500 ms |
| Memory after loading Deliveries | 19.1 MB | 14.0 MB | |
| Memory after opening and closing 100 deliveries | 23.2 MB | 20.7 MB | |

**To follow up:** page elements kept after 100 open/close cycles rose from 6,846 to 11,261. Memory stays lower than before, but each cycle leaves something behind.

The script's page checks were updated to the redesigned Overview, integration list and delivery table.
