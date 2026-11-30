# Benchmark results

> Indicative results from one laptop and its Docker Desktop VM. They are not a capacity guarantee.

## Methodology

Runs use a single host, a Docker Desktop VM, and a mock target on the same Docker network. This introduces shared-host contention and does not model a geographically separate or independently provisioned partner. Results include client-side request latency where available; they do not establish production capacity, network behavior, cross-region latency, durable storage guarantees, or real partner performance. CPU and memory are sampled once per second and may miss short spikes. Percentiles use exact sorted samples with nearest-rank selection.

## Publication summary

Runs recorded: 0. Runs flagged FAIL by per-event parity: 0. Publish only rows with complete parity and review the raw JSON for open-loop send drift, completion rate, backlog drain, shipper lag, retries, DLQ, and cleanup evidence.

Caveats: coordinated omission is described by intended-versus-actual send drift; event latency starts at the actual send and ends at the successful target receipt. Docker sampling is one second, synthetic read data uses a reserved test org ID, and one-host mock results are not production capacity guarantees.
