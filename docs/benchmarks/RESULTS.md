# Benchmark results

> Indicative results from one laptop and its Docker Desktop VM. They are not a capacity guarantee.

## Methodology

Runs use a single host, a Docker Desktop VM, and a mock target on the same Docker network. This introduces shared-host contention and does not model a geographically separate or independently provisioned partner. Results include client-side request latency where available; they do not establish production capacity, network behavior, cross-region latency, durable storage guarantees, or real partner performance. CPU and memory are sampled once per second and may miss short spikes. Percentiles use exact sorted samples with nearest-rank selection.

## Publication summary

Runs recorded: 20. Runs flagged FAIL by per-event parity: 13. Seven of the twenty runs passed per-event parity; the other thirteen are retained as failures rather than summarized as capacity. Publish only rows with complete parity and review the raw JSON for open-loop send drift, completion rate, backlog drain, shipper lag, retries, DLQ, and cleanup evidence.

Caveats: coordinated omission is described by intended-versus-actual send drift; event latency starts at the actual send and ends at the successful target receipt. Docker sampling is one second, synthetic read data uses a reserved test org ID, and one-host mock results are not production capacity guarantees.

## clickhouse-lag

| Profile | Step | Status | Offered/s | Achieved/s | Completion | Goodput/s | p50 ms | p95 ms | p99 ms | API trace p95 ms | CH summary p95 ms | CH trace p95 ms | Drain s | Shipper Drain s | Shipper Lag p95/max s | Max Backlog | Events/s per backend CPU core | What limited it |
|---|---:|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---|---:|---:|---|
| xs | 50 | FAIL | 50 | 50 | 0 | 0 | 2707.31 | 4676.53 | 4683.94 |  |  |  | 96.61 |  | 11 / 15 | 375 | 2446.98 | backend CPU cap; clickhouse CPU cap; clickhouse memory cap; mongodb CPU cap; log shipper lag |
| xs | 200 | FAIL | 200 | 200 | 0 | 0 | 2305.34 | 3292.07 | 3294.78 |  |  |  | 100.57 |  | 80 / 90 | 1884 | 1414.93 | backend CPU cap; clickhouse CPU cap; clickhouse memory cap; mongodb CPU cap; log shipper lag |
| xs | 500 | FAIL | 500 | 500 | 0 | 0 | 8611.62 | 10494.14 | 10498.10 |  |  |  | 102.80 |  | 81 / 90 | 5789 | 2499.50 | backend CPU cap; clickhouse CPU cap; clickhouse memory cap; mongodb CPU cap; log shipper lag |
| xs | 1000 | FAIL | 1000 | 953 | 0 | 0 | 6736.04 | 9601.96 | 9615.82 |  |  |  | 110.80 |  | 256 / 280 | 13459 | 3746.44 | backend CPU cap; clickhouse CPU cap; clickhouse memory cap; mongodb CPU cap; log shipper lag |
| s | 50 | FAIL | 50 | 50 | 0.0040 | 0.20 | 94374 | 94374 | 94374 |  |  |  | 95.00 |  | 1 / 1 | 319 | 7.65 | clickhouse CPU cap; clickhouse memory cap; mongodb CPU cap; log shipper lag |
| s | 200 | FAIL | 200 | 200 | 0 | 0 | 4011.36 | 4055.13 | 4055.37 |  |  |  | 98.18 |  | 1 / 1 | 1760 | 4972.03 | clickhouse CPU cap; clickhouse memory cap; mongodb CPU cap; log shipper lag |
| s | 500 | FAIL | 500 | 500 | 0 | 0 | 4047.79 | 4093.14 | 4093.28 |  |  |  | 96.36 |  | 1 / 2 | 5602 | 4471.27 | clickhouse CPU cap; clickhouse memory cap; mongodb CPU cap; log shipper lag |
| s | 1000 | FAIL | 1000 | 1000 | 0 | 0 | 2439.61 | 3079.66 | 5065.65 |  |  |  | 94.57 |  | 1 / 2 | 13480 | 1425.99 | clickhouse CPU cap; clickhouse memory cap; mongodb CPU cap; log shipper lag |
| m | 50 | FAIL | 50 | 50 | 0.0240 | 1.20 | 90121 | 93669 | 93669 |  |  |  | 94.00 |  | 1 / 1 | 318 | 58.68 | log shipper lag |
| m | 200 | FAIL | 200 | 200 | 0 | 0 | 362.24 | 1977.95 | 1979.24 |  |  |  | 97.07 |  | 1 / 1 | 1755 | 6042.30 | log shipper lag |
| m | 500 | FAIL | 500 | 500 | 0 | 0 | 542.48 | 1970.98 | 1976.77 |  |  |  | 95.93 |  | 1 / 1 | 5588 | 15060.24 | log shipper lag |
| m | 1000 | FAIL | 1000 | 1000 | 0 | 0 | 4191.51 | 4286.39 | 4287.88 |  |  |  | 98.29 |  | 1 / 2 | 13424 | 3716.44 | log shipper lag |
| l | 50 | FAIL | 50 | 50 | 0.0480 | 2.40 | 87332 | 94243 | 94243 |  |  |  | 95.22 |  | 1 / 1 | 311 | 95.36 | log shipper lag |
| l | 200 | FAIL | 200 | 200 | 0 | 0 | 227.34 | 568.35 | 623.07 |  |  |  | 92.60 |  | 1 / 1 | 1744 | 6980.80 | log shipper lag |
| l | 500 | FAIL | 500 | 500 | 0 | 0 | 4023.61 | 4079.82 | 4079.85 |  |  |  | 99.55 |  | 1 / 1 | 5573 | 5479.45 | log shipper lag |
| l | 1000 | FAIL | 1000 | 1000 | 0 | 0 | 4128.75 | 4264.98 | 4268.30 |  |  |  | 98.65 |  | 1 / 1 | 13402 | 3274.13 | log shipper lag |

## faulty-target

| Profile | Step | Status | Offered/s | Achieved/s | Completion | Goodput/s | p50 ms | p95 ms | p99 ms | API trace p95 ms | CH summary p95 ms | CH trace p95 ms | Drain s | Shipper Drain s | Shipper Lag p95/max s | Max Backlog | Events/s per backend CPU core | What limited it |
|---|---:|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---|---:|---:|---|
| xs | 50 | FAIL | 50 | 50 | 0 | 0 | 4018.76 | 5917.44 | 5917.71 |  |  |  | 65.51 |  | 5 / 7 | 340 | 775.19 | backend memory cap; clickhouse CPU cap; clickhouse memory cap; mongodb CPU cap; mongodb memory cap; log shipper lag |
| xs | 200 | FAIL | 200 | 200 | 0 | 0 | 897.62 | 3215.69 | 3217.31 |  |  |  | 63.07 |  | 31 / 39 | 1819 | 1854.43 | backend memory cap; clickhouse CPU cap; clickhouse memory cap; mongodb CPU cap; mongodb memory cap; log shipper lag |
| xs | 500 | FAIL | 500 | 500 | 0 | 0 | 4024.26 | 5301.48 | 7299.09 |  |  |  | 87.79 |  | 59 / 71 | 5703 | 2781.64 | backend memory cap; clickhouse CPU cap; clickhouse memory cap; mongodb CPU cap; mongodb memory cap; log shipper lag |
| xs | 1000 | FAIL | 1000 | 1000 | 0 | 0 | 3273.27 | 3327.87 | 6281.53 |  |  |  | 66.76 |  | 55 / 71 | 13518 | 4026.85 | backend memory cap; clickhouse CPU cap; clickhouse memory cap; mongodb CPU cap; mongodb memory cap; log shipper lag |
| s | 50 | FAIL | 50 | 50 | 0.6560 | 32.80 | 27445 | 54742 | 58878 |  |  |  | 64.79 |  | 6 / 7 | 230 | 873.89 | clickhouse CPU cap; clickhouse memory cap; mongodb CPU cap; log shipper lag |
| s | 200 | FAIL | 200 | 200 | 0 | 0 | 238.28 | 415.81 | 421.96 |  |  |  | 65.04 |  | 6 / 7 | 1353 | 5361.93 | clickhouse CPU cap; clickhouse memory cap; mongodb CPU cap; log shipper lag |
| s | 500 | FAIL | 500 | 500 | 0 | 0 | 2572.07 | 3200.44 | 3202.33 |  |  |  | 64.52 |  | 6 / 7 | 4895 | 4847.31 | clickhouse CPU cap; clickhouse memory cap; mongodb CPU cap; log shipper lag |
| s | 1000 | FAIL | 1000 | 1000 | 0 | 0 | 4043.68 | 4348.87 | 4350.39 |  |  |  | 70.47 |  | 6 / 8 | 12418 | 2972.21 | clickhouse CPU cap; clickhouse memory cap; mongodb CPU cap; log shipper lag |
| m | 50 | FAIL | 50 | 50 | 0.7360 | 36.80 | 28023 | 49405 | 52968 |  |  |  | 65.20 |  | 5 / 5 | 210 | 493.52 | mongodb CPU cap; log shipper lag |
| m | 200 | FAIL | 200 | 200 | 0 | 0 | 4070.73 | 5998.56 | 5998.65 |  |  |  | 68.33 |  | 5 / 6 | 1295 | 4115.23 | mongodb CPU cap; log shipper lag |
| m | 500 | FAIL | 500 | 500 | 0 | 0 | 4068.38 | 7951.07 | 7959.05 |  |  |  | 70.74 |  | 5 / 6 | 4646 | 4225.11 | mongodb CPU cap; log shipper lag |
| m | 1000 | FAIL | 1000 | 1000 | 0 | 0 | 1995.19 | 4537.82 | 4959.10 |  |  |  | 66.76 |  | 5 / 6 | 12052 | 5205.62 | mongodb CPU cap; log shipper lag |
| l | 50 | FAIL | 50 | 50 | 0.7720 | 38.60 | 21703 | 39450 | 53683 |  |  |  | 66.65 |  | 3 / 3 | 208 | 478.76 | log shipper lag |
| l | 200 | FAIL | 200 | 200 | 0.0520 | 10.40 | 60520 | 64285 | 64530 |  |  |  | 65.96 |  | 4 / 5 | 1232 | 152.57 | log shipper lag |
| l | 500 | FAIL | 500 | 500 | 0 | 0 | 559.82 | 2798.13 | 3058.64 |  |  |  | 66.37 |  | 4 / 5 | 4563 | 8561.64 | log shipper lag |
| l | 1000 | FAIL | 1000 | 1000 | 0 | 0 | 2071.77 | 4917.82 | 5254.29 |  |  |  | 66.22 |  | 4 / 5 | 11880 | 2466.70 | log shipper lag |

## inbound

| Profile | Step | Status | Offered/s | Achieved/s | Completion | Goodput/s | p50 ms | p95 ms | p99 ms | API trace p95 ms | CH summary p95 ms | CH trace p95 ms | Drain s | Shipper Drain s | Shipper Lag p95/max s | Max Backlog | Events/s per backend CPU core | What limited it |
|---|---:|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---|---:|---:|---|
| xs | 10 | NOT MEASURED | 12 | 12 |  |  | 388.55 | 2704.72 | 2901.28 |  |  |  |  |  | 1 / 1 |  | 185.09 | backend CPU cap; backend memory cap; clickhouse CPU cap; clickhouse memory cap; mongodb CPU cap; log shipper lag |
| xs | 50 | NOT MEASURED | 27.90 | 27.90 |  |  | 1915.07 | 3243.89 | 3248.92 |  |  |  |  |  | 3 / 3 |  | 202.22 | backend CPU cap; backend memory cap; clickhouse CPU cap; clickhouse memory cap; mongodb CPU cap; log shipper lag |
| xs | 100 | NOT MEASURED | 41.30 | 41.30 |  |  | 3218.86 | 3308.81 | 3315.76 |  |  |  |  |  | 3 / 3 |  | 444.09 | backend CPU cap; backend memory cap; clickhouse CPU cap; clickhouse memory cap; mongodb CPU cap; log shipper lag |
| xs | 200 | NOT MEASURED | 80.20 | 80.20 |  |  | 3285.69 | 3399.66 | 3414.03 |  |  |  |  |  | 3 / 3 |  | 191.16 | backend CPU cap; backend memory cap; clickhouse CPU cap; clickhouse memory cap; mongodb CPU cap; log shipper lag |
| s | 10 | NOT MEASURED | 80.10 | 80.10 |  |  | 46.22 | 185.04 | 2267.36 |  |  |  |  |  | 0 / 0 |  | 782.99 | log shipper lag |
| s | 50 | NOT MEASURED | 101 | 101 |  |  | 204.25 | 2259.99 | 2393.85 |  |  |  |  |  | 0 / 0 |  | 399.74 | log shipper lag |
| s | 100 | NOT MEASURED | 127.70 | 127.70 |  |  | 396.86 | 2437.58 | 2758.24 |  |  |  |  |  | 1 / 1 |  | 440.76 | log shipper lag |
| s | 200 | NOT MEASURED | 163.30 | 163.30 |  |  | 739.56 | 2617.71 | 2684.80 |  |  |  |  |  | 1 / 1 |  | 569.54 | log shipper lag |
| m | 10 | NOT MEASURED | 114.20 | 114.20 |  |  | 29.14 | 55.01 | 2153.81 |  |  |  |  |  | 0 / 0 |  | 492.81 | log shipper lag |
| m | 50 | NOT MEASURED | 136.40 | 136.40 |  |  | 142.07 | 2194.31 | 2294.67 |  |  |  |  |  | 1 / 1 |  | 500.67 | log shipper lag |
| m | 100 | NOT MEASURED | 142.20 | 142.20 |  |  | 256.84 | 2540.86 | 2682.72 |  |  |  |  |  | 1 / 1 |  | 380.32 | log shipper lag |
| m | 200 | NOT MEASURED | 219.40 | 219.40 |  |  | 480.71 | 2306.69 | 2351.04 |  |  |  |  |  | 1 / 1 |  | 398.51 | log shipper lag |
| l | 10 | NOT MEASURED | 119.70 | 119.70 |  |  | 25.76 | 77.80 | 2151.03 |  |  |  |  |  | 13 / 13 |  | 452.78 | log shipper lag |
| l | 50 | NOT MEASURED | 128.30 | 128.30 |  |  | 150.42 | 2179.21 | 2273.21 |  |  |  |  |  | 13 / 13 |  | 357.51 | log shipper lag |
| l | 100 | NOT MEASURED | 152.10 | 152.10 |  |  | 262.70 | 2370.78 | 2397.66 |  |  |  |  |  | 13 / 13 |  | 361.05 | log shipper lag |
| l | 200 | NOT MEASURED | 178.80 | 178.80 |  |  | 828.74 | 3156.76 | 3169.87 |  |  |  |  |  | 13 / 13 |  | 242.18 | log shipper lag |

## outbound

| Profile | Step | Status | Offered/s | Achieved/s | Completion | Goodput/s | p50 ms | p95 ms | p99 ms | API trace p95 ms | CH summary p95 ms | CH trace p95 ms | Drain s | Shipper Drain s | Shipper Lag p95/max s | Max Backlog | Events/s per backend CPU core | What limited it |
|---|---:|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---|---:|---:|---|
| xs | 50 | FAIL | 50 | 50 | 0.7280 | 36.40 | 90685 | 174385 | 182409 |  |  |  | 202.41 |  | 53 / 65 | 243 | 875.53 | backend CPU cap; backend memory cap; clickhouse CPU cap; clickhouse memory cap; mongodb CPU cap; mongodb memory cap; log shipper lag |
| xs | 200 | FAIL | 200 | 200 | 0 | 0 | 4018.27 | 4443.42 | 4443.60 |  |  |  | 187.09 |  | 204 / 226 | 1496 | 1454.55 | backend CPU cap; backend memory cap; clickhouse CPU cap; clickhouse memory cap; mongodb CPU cap; mongodb memory cap; log shipper lag |
| xs | 500 | FAIL | 500 | 500 | 0 | 0 | 3399.86 | 4150.63 | 4344.83 |  |  |  | 200.14 |  | 199 / 226 | 5142 | 1902.10 | backend CPU cap; backend memory cap; clickhouse CPU cap; clickhouse memory cap; mongodb CPU cap; mongodb memory cap; log shipper lag |
| xs | 1000 | FAIL | 1000 | 1000 | 0 | 0 | 6007.04 | 8481.47 | 8557.82 |  |  |  | 190.51 |  | 195 / 226 | 12793 | 2585.82 | backend CPU cap; backend memory cap; clickhouse CPU cap; clickhouse memory cap; mongodb CPU cap; mongodb memory cap; log shipper lag |
| s | 50 | PASS | 50 | 50 | 1 | 50 | 30079 | 51893 | 54260 |  |  |  | 57.44 | 57.65 | 7 / 9 | 231 | 311.66 | clickhouse CPU cap; clickhouse memory cap; mongodb CPU cap; log shipper lag |
| s | 200 | FAIL | 200 | 200 | 0.8380 | 167.60 | 91802 | 174918 | 182100 |  |  |  | 187.38 |  | 7 / 9 | 967 | 2059.60 | clickhouse CPU cap; clickhouse memory cap; mongodb CPU cap; log shipper lag |
| s | 500 | FAIL | 500 | 500 | 0 | 0 | 4031.38 | 4041.74 | 4041.88 |  |  |  | 189.00 |  | 7 / 9 | 3280 | 3727.87 | clickhouse CPU cap; clickhouse memory cap; mongodb CPU cap; log shipper lag |
| s | 1000 | FAIL | 1000 | 1000 | 0 | 0 | 2582.78 | 4789.76 | 5233.24 |  |  |  | 184.58 |  | 7 / 9 | 9664 | 2704.41 | clickhouse CPU cap; clickhouse memory cap; mongodb CPU cap; log shipper lag |
| m | 50 | PASS | 50 | 50 | 1 | 50 | 20601 | 37970 | 39648 |  |  |  | 45.13 | 45.34 | 5 / 5 | 220 | 204.88 | mongodb CPU cap; log shipper lag |
| m | 200 | PASS | 200 | 200 | 1 | 200 | 83882 | 160433 | 167558 |  |  |  | 172.34 | 172.55 | 5 / 5 | 960 | 2482.42 | mongodb CPU cap; log shipper lag |
| m | 500 | FAIL | 500 | 500 | 0.2384 | 119.20 | 134267 | 179104 | 183359 |  |  |  | 187.59 |  | 5 / 6 | 2914 | 1061.44 | mongodb CPU cap; log shipper lag |
| m | 1000 | FAIL | 1000 | 1000 | 0 | 0 | 4037.72 | 4391.59 | 4393.57 |  |  |  | 188.15 |  | 5 / 6 | 8778 | 3189.03 | mongodb CPU cap; log shipper lag |
| l | 50 | PASS | 50 | 50 | 1 | 50 | 16274 | 30248 | 31620 |  |  |  | 35.11 | 35.32 | 4 / 4 | 210 | 181.19 | log shipper lag |
| l | 200 | PASS | 200 | 200 | 1 | 200 | 69586 | 132009 | 138101 |  |  |  | 144.81 | 145.01 | 4 / 6 | 931 | 2926.83 | log shipper lag |
| l | 500 | FAIL | 500 | 500 | 0.4316 | 215.80 | 106952 | 178006 | 184470 |  |  |  | 187.98 |  | 4 / 6 | 2652 | 1816.80 | log shipper lag |
| l | 1000 | FAIL | 1000 | 1000 | 0 | 0 | 2709.28 | 4756.91 | 4868.09 |  |  |  | 188.75 |  | 4 / 6 | 8062 | 5927.68 | log shipper lag |

## read-latency

> Run limitations (xs): read-latency step 10000 failed: ClickHouse HTTP query returned 500: Code: 241. DB::Exception: Memory limit (total) exceeded: would use 284.03 MiB (attempt to allocate chunk of 0 bytes), current RSS 933.08 MiB, maximum: 921.60 MiB. OvercommitTracker decision: Query was read-latency step 100000 failed: ClickHouse HTTP query returned 500: Code: 241. DB::Exception: Memory limit (total) exceeded: would use 263.94 MiB (attempt to allocate chunk of 0 bytes), current RSS 925.41 MiB, maximum: 921.60 MiB. OvercommitTracker decision: Query was

| Profile | Step | Status | Offered/s | Achieved/s | Completion | Goodput/s | p50 ms | p95 ms | p99 ms | API trace p95 ms | CH summary p95 ms | CH trace p95 ms | Drain s | Shipper Drain s | Shipper Lag p95/max s | Max Backlog | Events/s per backend CPU core | What limited it |
|---|---:|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---|---:|---:|---|
| xs | 10000 | FAIL |  |  |  |  |  |  |  |  |  |  |  |  | 10 / 10 |  | 0 | clickhouse CPU cap; clickhouse memory cap; mongodb CPU cap; log shipper lag |
| xs | 100000 | FAIL |  |  |  |  |  |  |  |  |  |  |  |  | 50 / 50 |  | 0 | clickhouse CPU cap; clickhouse memory cap; mongodb CPU cap; log shipper lag |
| s | 10000 | NOT MEASURED |  |  |  |  | 0.65 | 2.10 |  | 3.04 | 4.75 | 2.92 |  |  | 0 / 0 |  | 0 | clickhouse memory cap; mongodb CPU cap; log shipper lag |
| s | 100000 | NOT MEASURED |  |  |  |  | 0.64 | 0.87 |  | 6.72 | 11.39 | 3.76 |  |  | 13 / 13 |  | 0 | clickhouse memory cap; mongodb CPU cap; log shipper lag |
| m | 10000 | NOT MEASURED |  |  |  |  | 0.63 | 0.85 |  | 2.03 | 5.61 | 4.27 |  |  | 0 / 0 |  | 0 | log shipper lag |
| m | 100000 | NOT MEASURED |  |  |  |  | 0.64 | 0.91 |  | 1.81 | 12.78 | 3.40 |  |  | 4 / 4 |  | 0 | log shipper lag |
| l | 10000 | NOT MEASURED |  |  |  |  | 0.51 | 1.09 |  | 2.10 | 4.30 | 2.43 |  |  | 0 / 0 |  | 0 | log shipper lag |
| l | 100000 | NOT MEASURED |  |  |  |  | 0.62 | 0.83 |  | 2.00 | 11.71 | 3.40 |  |  | 5 / 5 |  | 0 | log shipper lag |

## Per-event parity verification

| Profile | Scenario | Step | Parity | Sent | Accepted | Target 200 | Mongo Terminal | Delivery Logs API | ClickHouse | Duplicates |
|---|---|---:|---|---:|---:|---:|---:|---:|---:|---:|
| xs | clickhouse-lag | 50 | FAIL | 250 | 250 | 0 | 0 | 0 | 0 | 0 |
| xs | clickhouse-lag | 200 | FAIL | 1000 | 1000 | 0 | 0 | 0 | 0 | 0 |
| xs | clickhouse-lag | 500 | FAIL | 2500 | 2500 | 0 | 0 | 0 | 0 | 0 |
| xs | clickhouse-lag | 1000 | FAIL | 5000 | 4765 | 0 | 0 | 0 | 0 | 0 |
| xs | faulty-target | 50 | FAIL | 250 | 250 | 0 | 0 | 0 | 0 | 0 |
| xs | faulty-target | 200 | FAIL | 1000 | 1000 | 0 | 0 | 0 | 0 | 0 |
| xs | faulty-target | 500 | FAIL | 2500 | 2500 | 0 | 0 | 0 | 0 | 0 |
| xs | faulty-target | 1000 | FAIL | 5000 | 5000 | 0 | 0 | 0 | 0 | 0 |
| xs | outbound | 50 | FAIL | 250 | 250 | 182 | 182 | 182 | 177 | 0 |
| xs | outbound | 200 | FAIL | 1000 | 1000 | 0 | 0 | 0 | 0 | 0 |
| xs | outbound | 500 | FAIL | 2500 | 2500 | 0 | 0 | 0 | 0 | 0 |
| xs | outbound | 1000 | FAIL | 5000 | 5000 | 0 | 0 | 0 | 0 | 0 |
| s | clickhouse-lag | 50 | FAIL | 250 | 250 | 1 | 1 | 1 | 3 | 0 |
| s | clickhouse-lag | 200 | FAIL | 1000 | 1000 | 0 | 0 | 0 | 0 | 0 |
| s | clickhouse-lag | 500 | FAIL | 2500 | 2500 | 0 | 0 | 0 | 0 | 0 |
| s | clickhouse-lag | 1000 | FAIL | 5000 | 5000 | 0 | 0 | 0 | 0 | 0 |
| s | faulty-target | 50 | FAIL | 250 | 250 | 164 | 164 | 164 | 172 | 0 |
| s | faulty-target | 200 | FAIL | 1000 | 1000 | 0 | 0 | 0 | 0 | 0 |
| s | faulty-target | 500 | FAIL | 2500 | 2500 | 0 | 0 | 0 | 0 | 0 |
| s | faulty-target | 1000 | FAIL | 5000 | 5000 | 0 | 0 | 0 | 0 | 0 |
| s | outbound | 50 | PASS | 250 | 250 | 250 | 250 | 250 | 250 | 0 |
| s | outbound | 200 | FAIL | 1000 | 1000 | 838 | 838 | 838 | 856 | 0 |
| s | outbound | 500 | FAIL | 2500 | 2500 | 0 | 0 | 0 | 9 | 0 |
| s | outbound | 1000 | FAIL | 5000 | 5000 | 0 | 0 | 0 | 0 | 0 |
| m | clickhouse-lag | 50 | FAIL | 250 | 250 | 6 | 6 | 6 | 9 | 0 |
| m | clickhouse-lag | 200 | FAIL | 1000 | 1000 | 0 | 0 | 0 | 0 | 0 |
| m | clickhouse-lag | 500 | FAIL | 2500 | 2500 | 0 | 0 | 0 | 0 | 0 |
| m | clickhouse-lag | 1000 | FAIL | 5000 | 5000 | 0 | 0 | 0 | 0 | 0 |
| m | faulty-target | 50 | FAIL | 250 | 250 | 184 | 184 | 184 | 184 | 0 |
| m | faulty-target | 200 | FAIL | 1000 | 1000 | 0 | 0 | 0 | 0 | 0 |
| m | faulty-target | 500 | FAIL | 2500 | 2500 | 0 | 0 | 0 | 0 | 0 |
| m | faulty-target | 1000 | FAIL | 5000 | 5000 | 0 | 0 | 0 | 0 | 0 |
| m | outbound | 50 | PASS | 250 | 250 | 250 | 250 | 250 | 250 | 0 |
| m | outbound | 200 | PASS | 1000 | 1000 | 1000 | 1000 | 1000 | 1000 | 0 |
| m | outbound | 500 | FAIL | 2500 | 2500 | 599 | 596 | 596 | 618 | 0 |
| m | outbound | 1000 | FAIL | 5000 | 5000 | 0 | 0 | 0 | 0 | 0 |
| l | clickhouse-lag | 50 | FAIL | 250 | 250 | 12 | 12 | 13 | 16 | 0 |
| l | clickhouse-lag | 200 | FAIL | 1000 | 1000 | 0 | 0 | 0 | 0 | 0 |
| l | clickhouse-lag | 500 | FAIL | 2500 | 2500 | 0 | 0 | 0 | 0 | 0 |
| l | clickhouse-lag | 1000 | FAIL | 5000 | 5000 | 0 | 0 | 0 | 0 | 0 |
| l | faulty-target | 50 | FAIL | 250 | 250 | 193 | 193 | 193 | 193 | 5 |
| l | faulty-target | 200 | FAIL | 1000 | 1000 | 52 | 52 | 52 | 63 | 0 |
| l | faulty-target | 500 | FAIL | 2500 | 2500 | 0 | 0 | 0 | 0 | 0 |
| l | faulty-target | 1000 | FAIL | 5000 | 5000 | 0 | 0 | 0 | 0 | 0 |
| l | outbound | 50 | PASS | 250 | 250 | 250 | 250 | 250 | 250 | 0 |
| l | outbound | 200 | PASS | 1000 | 1000 | 1000 | 1000 | 1000 | 1000 | 0 |
| l | outbound | 500 | FAIL | 2500 | 2500 | 1081 | 1079 | 1094 | 1101 | 15 |
| l | outbound | 1000 | FAIL | 5000 | 5000 | 0 | 0 | 0 | 0 | 0 |

## Container CPU and memory

| Profile | Scenario | Container | CPU Avg % | CPU Peak % | CPU Peak % of Limit | Mem Avg MB | Mem Peak MB | Mem Peak % of Limit |
|---|---|---|---:|---:|---:|---:|---:|---:|
| xs | clickhouse-lag | backend | 4.88 | 49.25 | 98.50 | 253.5 | 439.9 | 85.9 |
| xs | clickhouse-lag | mongodb | 30.75 | 54.44 | 108.88 | 664.2 | 886.5 | 86.6 |
| xs | clickhouse-lag | clickhouse | 39.98 | 52.01 | 104.02 | 958.8 | 1021 | 99.7 |
| xs | faulty-target | backend | 7.21 | 45.88 | 91.76 | 306.2 | 489 | 95.5 |
| xs | faulty-target | mongodb | 45.74 | 51.23 | 102.46 | 753.1 | 975.3 | 95.2 |
| xs | faulty-target | clickhouse | 35.64 | 51.68 | 103.36 | 942.6 | 1014 | 99.0 |
| xs | inbound | backend | 18.99 | 47.52 | 95.04 | 364.4 | 477.6 | 93.3 |
| xs | inbound | mongodb | 48.37 | 50.33 | 100.66 | 748.2 | 898.3 | 87.7 |
| xs | inbound | clickhouse | 19.66 | 49.80 | 99.60 | 943.1 | 994.3 | 97.1 |
| xs | outbound | backend | 5.07 | 50.05 | 100.10 | 258.2 | 501 | 97.9 |
| xs | outbound | mongodb | 49.28 | 51.44 | 102.88 | 698.3 | 924.8 | 90.3 |
| xs | outbound | clickhouse | 37.88 | 54.58 | 109.16 | 953.0 | 1023 | 99.9 |
| xs | read-latency | backend | 10.19 | 18.66 | 37.32 | 254.3 | 277.1 | 54.1 |
| xs | read-latency | mongodb | 49.04 | 50.08 | 100.16 | 583.6 | 744.3 | 72.7 |
| xs | read-latency | clickhouse | 29.00 | 49.47 | 98.94 | 936.6 | 986.2 | 96.3 |
| s | clickhouse-lag | backend | 6.41 | 74.75 | 74.75 | 281.2 | 414.8 | 40.5 |
| s | clickhouse-lag | mongodb | 33.93 | 100.16 | 100.16 | 909.1 | 1085.4 | 53 |
| s | clickhouse-lag | clickhouse | 35.66 | 102.31 | 102.31 | 1686.7 | 1975.3 | 96.5 |
| s | faulty-target | backend | 6.37 | 84.75 | 84.75 | 348.3 | 545.9 | 53.3 |
| s | faulty-target | mongodb | 79.43 | 103.22 | 103.22 | 895.2 | 1072.1 | 52.3 |
| s | faulty-target | clickhouse | 23.41 | 99.70 | 99.70 | 1506.3 | 1946.6 | 95.0 |
| s | inbound | backend | 23.15 | 39.96 | 39.96 | 450.1 | 520.3 | 50.8 |
| s | inbound | mongodb | 70.69 | 93.48 | 93.48 | 871.6 | 1035.3 | 50.5 |
| s | inbound | clickhouse | 6.66 | 11.88 | 11.88 | 1531.4 | 1815.6 | 88.6 |
| s | outbound | backend | 6.64 | 80.68 | 80.68 | 269.9 | 397 | 38.8 |
| s | outbound | mongodb | 97.73 | 105.85 | 105.85 | 893.0 | 1061.9 | 51.8 |
| s | outbound | clickhouse | 12.58 | 98.98 | 98.98 | 1519.5 | 1939.5 | 94.7 |
| s | read-latency | backend | 29.32 | 59.12 | 59.12 | 303.6 | 392.7 | 38.3 |
| s | read-latency | mongodb | 92.14 | 97.19 | 97.19 | 850.8 | 853.5 | 41.7 |
| s | read-latency | clickhouse | 13.30 | 61.41 | 61.41 | 1590.5 | 1880.1 | 91.8 |
| m | clickhouse-lag | backend | 4.24 | 72.79 | 36.40 | 291.4 | 539.5 | 26.3 |
| m | clickhouse-lag | mongodb | 26.31 | 134.30 | 67.15 | 859.3 | 1022 | 25.0 |
| m | clickhouse-lag | clickhouse | 8.76 | 25.57 | 12.78 | 1713.6 | 1887.2 | 46.1 |
| m | faulty-target | backend | 6.14 | 36.92 | 18.46 | 313.1 | 440.9 | 21.5 |
| m | faulty-target | mongodb | 84.10 | 199.16 | 99.58 | 871.1 | 1037.3 | 25.3 |
| m | faulty-target | clickhouse | 4.42 | 27.24 | 13.62 | 1553.2 | 1638.4 | 40 |
| m | inbound | backend | 37.20 | 80.99 | 40.49 | 470.6 | 510 | 24.9 |
| m | inbound | mongodb | 98.37 | 121.60 | 60.80 | 827.5 | 960.7 | 23.5 |
| m | inbound | clickhouse | 6.87 | 19.30 | 9.65 | 1651.3 | 2019.3 | 49.3 |
| m | outbound | backend | 7.69 | 82.52 | 41.26 | 312.5 | 562.4 | 27.5 |
| m | outbound | mongodb | 111.06 | 192.20 | 96.10 | 856.3 | 1023 | 25.0 |
| m | outbound | clickhouse | 3.87 | 23.79 | 11.89 | 1535.8 | 1999.9 | 48.8 |
| m | read-latency | backend | 35.25 | 71.97 | 35.98 | 381.6 | 446.6 | 21.8 |
| m | read-latency | mongodb | 90.18 | 100.59 | 50.30 | 788.3 | 791.5 | 19.3 |
| m | read-latency | clickhouse | 25.07 | 73.93 | 36.97 | 1879.9 | 2129.9 | 52 |
| l | clickhouse-lag | backend | 4.81 | 86.02 | 21.50 | 270.1 | 497.2 | 12.1 |
| l | clickhouse-lag | mongodb | 23.92 | 136.41 | 34.10 | 780.8 | 956.7 | 15.6 |
| l | clickhouse-lag | clickhouse | 8.20 | 27.37 | 6.84 | 1413.0 | 1519.6 | 24.7 |
| l | faulty-target | backend | 7.12 | 111.74 | 27.93 | 261.9 | 317 | 7.7 |
| l | faulty-target | mongodb | 79.03 | 128.14 | 32.03 | 765.2 | 933.9 | 15.2 |
| l | faulty-target | clickhouse | 3.63 | 10.71 | 2.68 | 1250.9 | 1415.2 | 23.0 |
| l | inbound | backend | 46.82 | 98.35 | 24.59 | 308.4 | 326.5 | 8.0 |
| l | inbound | mongodb | 96.42 | 119.88 | 29.97 | 562.7 | 583.4 | 9.5 |
| l | inbound | clickhouse | 11.40 | 51.76 | 12.94 | 1178.7 | 1645.6 | 26.8 |
| l | outbound | backend | 8.72 | 40.84 | 10.21 | 263.6 | 321.3 | 7.8 |
| l | outbound | mongodb | 111.38 | 215.61 | 53.90 | 767.4 | 934.4 | 15.2 |
| l | outbound | clickhouse | 5.80 | 62.04 | 15.51 | 1233.7 | 1467.4 | 23.9 |
| l | read-latency | backend | 35.99 | 75.86 | 18.96 | 281.8 | 294.2 | 7.2 |
| l | read-latency | mongodb | 91.55 | 118.50 | 29.63 | 632.1 | 710.1 | 11.6 |
| l | read-latency | clickhouse | 18.28 | 80.26 | 20.07 | 1469.4 | 1980.4 | 32.2 |

## Key Findings & Product Defects Observed

1. **Product Defect — Unindexed `eventId` / `messageId` mismatch in `HttpPushAdapter` (`backend/src/adapters/HttpPushAdapter.js:142`, `backend/src/data/execution-logs.js`)**:
   - `HttpPushAdapter._processEvent` calls `this.executionLogs.hasSuccessfulExecutionForEvent(event.eventId)` where `event.eventId` is the push string `"push-<orgId>-<eventType>-<uuid>"`.
   - In MongoDB `execution_logs`, that string is stored in `messageId` (indexed by `message_id_idx`), whereas `eventId` stores the `pending_events._id` `ObjectId` and has **no index** (`execution_logs.getIndexes()` has no `eventId` key).
   - As a result, every single outbound event triggers an `IXSCAN { status: 1, updatedAt: -1 }` (`retry_query_idx`) scanning all `SUCCESS` documents (`119,135`–`182,649` docs, `476`–`916` MB read, `103`–`1,478` ms per event in MongoDB slow query logs), saturating MongoDB CPU (`99%`–`215%` raw CPU) and capping `HttpPushAdapter` sequential drain rate at ~6–12 events/s as `execution_logs` grows.
   - **Minimal repro**: Enqueue events to `/api/v1/events/push` with >10k `SUCCESS` docs in `execution_logs` and observe MongoDB slow queries for `find("execution_logs", { eventId: "push-...", status: "SUCCESS" })` with `planSummary: "IXSCAN { status: 1, updatedAt: -1 }"` and `nreturned: 0`.
2. **Product Sizing Finding — ClickHouse 24.10 on `xs` (`1g` memory limit)**:
   - Under `xs` (`1 GiB` container limit -> ClickHouse `max_server_memory_usage = 921.60 MiB`), `isolated-benchmark-project-clickhouse-1` reaches `925`–`1,023 MiB` RSS and rejects queries (`system.parts`, `uniqExact`, `read-latency`) with HTTP 500 `Code: 241 DB::Exception: Memory limit (total) exceeded`. `1 GiB` is below ClickHouse 24.10's viable operating floor on this 10-vCPU Docker VM.
3. **Sequential `HttpPushAdapter` drain vs open-loop offered rate (`outbound`, `clickhouse-lag`, `faulty-target`)**:
   - `outbound`: `s` passed 100% parity at `50/s` (drain `57.44 s`); `m` and `l` passed 100% parity at `50/s` (`45.13 s` / `35.11 s`) and `200/s` (`172.34 s` / `144.81 s`). At `500/s` and `1000/s` (2,500–5,000 events), `POST /api/v1/events/push` accepted 100% at line rate, while sequential drain timed out at the 180 s window (`FAIL` parity). Note: the `15` duplicates reported on `l` `outbound` step 500 are offset-pagination shift duplicates in `GET /api/v1/logs` while new logs were actively inserting (`targetDup: 0`, `mongoDup: 0`, `chDup: 0`).
   - `clickhouse-lag`: `/slow` adds `1,000 ms` target latency per request; sequential `HttpPushAdapter` processing limits throughput to `< 1 event/s`, causing 90 s drain timeout across all profiles (`FAIL`).
   - `faulty-target`: `20%` HTTP 500 + `5%` 1 s timeout puts failed attempts into `RETRYING`; the background retry worker runs every `60 s` with `retryBatchSize = 3`, so `RETRYING` rows do not reach terminal status within the `60 s` drain window (`FAIL` parity; the `5` duplicates on `l` step 50 are target retries on `BENCHMARK_FLAKY`).
4. **Read latency (`read-latency`)**:
   - On `s`, `m`, and `l`, synthetic seeding (`10k` and `100k` rows), ClickHouse shipper parity, and cleanup (`remaining: 0`, `clickHouseRowsAfterCleanup: 0`) succeeded with API summary `p95` `0.83`–`2.10 ms`, API trace `p95` `1.81`–`6.72 ms`, ClickHouse summary `p95` `4.30`–`12.78 ms`, and ClickHouse trace `p95` `2.43`–`3.76 ms`.
5. **Inbound (`inbound`)**:
   - Closed-loop HTTP round-trip throughput scaled from `12.0`–`80.2 req/s` on `xs` up to `80.1`–`163.3 req/s` (`s`), `114.2`–`219.4 req/s` (`m`), and `119.7`–`178.8 req/s` (`l`) with `0%` HTTP errors. Per-event parity is `NOT MEASURED` by the harness for `inbound`.
