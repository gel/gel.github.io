+++
title = "System Design Must Know"
weight = 0
description = "Senior/staff system design interview guide: caching, sharding, consistency, rate limiting, a worked webhook design, capacity estimator, and 10 practice questions."
updated = 2026-12-14
insert_anchor_links = "right"
[extra]
show_toc = true
interactive_prep = true
static_thumbnail = "og/interviews.svg"
+++

Core distributed-systems building blocks, real-world cloud tradeoffs, capacity estimation, and scenario practice questions.

<div class="sd-jump-bar" aria-label="Quick navigation">
  <a href="#1-edge-load-balancing-and-rate-limiting">1. Edge &amp; Rate Limiting</a>
  <a href="#2-caching-patterns-and-failure-modes">2. Caching</a>
  <a href="#3-storage-engines-replication-and-sharding">3. Storage &amp; Sharding</a>
  <a href="#4-consistency-transactions-and-idempotency">4. Consistency &amp; Outbox</a>
  <a href="#5-async-messaging-and-resilience">5. Messaging &amp; Resilience</a>
  <a href="#6-back-of-the-envelope-estimation">6. Capacity Estimator</a>
  <a href="#7-worked-interview-example-webhook-delivery-system">7. Worked Example</a>
  <a class="sd-jump-primary" href="#interactive-practice-lab">Practice Questions (10) &rarr;</a>
</div>

---

## 1. Edge, Load Balancing, and Rate Limiting

Public HTTP traffic typically terminates at a unified edge (DNS → CDN + WAF) before fanning out to static storage, data-plane load balancers, or control-plane API gateways, while private B2B/VPC traffic (e.g., AWS PrivateLink) enters directly via an L4 load balancer.

```mermaid
flowchart LR
    U[Public Clients] --> DNS[GeoDNS / Anycast]
    DNS --> CDN[CDN Edge / CloudFront + WAF]
    CDN -->|Static Assets| OBJ[(Object Storage)]
    CDN -->|Data Plane HTTP| ALB[L7 Load Balancer / ALB]
    ALB --> SVC1[Data-Plane Service A]
    ALB --> SVC2[Data-Plane Service B]

    CDN -->|Control Plane API| APIGW[L7 API Gateway]
    APIGW --> RL[(Redis Rate Limiter)]
    APIGW --> CP[Control-Plane / Serverless]

    PRIV[PrivateLink / Internal] --> NLB[L4 Load Balancer / NLB]
    NLB --> SVC1
```

### Key Building Blocks & Tradeoffs

| Component | How It Works in Practice | Core Tradeoff |
|-----------|--------------------------|---------------|
| **CDN (Pull vs. Push)** | Standard cloud CDNs (**CloudFront, Cloudflare, Fastly**) are strictly **pull CDNs**: you upload to origin (S3/ALB), and edge PoPs pull on first cache miss. True **push CDNs** (e.g., Netflix Open Connect, Akamai NetStorage) pre-stage large predictable files to edge storage ahead of traffic. | Pull CDNs are the default—use content-hashed immutable URLs + **Origin Shield** to collapse cold misses. Push CDNs only pay off for massive predictable catalogs/patches. |
| **L4 vs. L7 Load Balancer** | **L7** (ALB, API Gateway, Envoy) terminates TLS and routes on HTTP path/headers/gRPC streams—use directly for most HTTP workloads. **L4** (NLB) routes on IP/TCP port for PrivateLink, static IPs, or raw TCP/UDP. | Don't stack L4 → L7 by default; only stack them for self-managed L7 fleets (e.g. Kubernetes NLB → Envoy) or AWS PrivateLink/static-IP constraints. |
| **Token Bucket** | Bucket holds up to \\( B \\) tokens refilled at rate \\( r \\). Allows short bursts up to \\( B \\) while bounding average rate to \\( r \\). | Good default for public APIs; execute atomically in Redis via Lua scripts to avoid race conditions across gateway nodes. |
| **Leaky Bucket** | Requests queue and drain at a constant rate. | Smooths downstream load evenly, but delays or rejects legitimate short bursts. |
| **Sliding Window Counter** | Weighted blend of current and previous window counts. | Fixes the **2x boundary spike** of Fixed Window Counters in \\( O(1) \\) memory per key. |

---

## 2. Caching Patterns and Failure Modes

Caching delivers the largest latency and cost win in read-heavy systems—until a hot key expires or a cluster restarts.

```mermaid
flowchart TD
    R[Incoming Read] --> L1[L1 In-Process Cache]
    L1 -->|Miss| L2[L2 Distributed Cache / Redis]
    L2 -->|Miss| SF{In-Process Singleflight / Lock}
    SF -->|1 Leader Fetch| DB[(Primary / Read Replica)]
    DB -->|Populate + Jittered TTL| L2
    L2 --> L1
```

### Read & Write Patterns

- **Cache-Aside (Lazy Loading):** App checks cache first; on miss, reads DB and populates cache. Resilient to cache outages, but suffers cold-start misses and brief staleness until TTL or invalidation.
- **Write-Through:** Writes go to cache and DB synchronously. Strong cache freshness, higher write latency, and caches cold data that may never be read.
- **Write-Behind (Write-Back):** Writes hit cache immediately and flush to DB asynchronously in batches. Maximum write throughput, but risks **data loss** if the cache node crashes before flushing.

### Classic Cache Failure Modes (Interview Favorites)

1. **Cache Stampede (Thundering Herd):** One hot key expires and thousands of concurrent misses slam the DB. **Fix:** singleflight / distributed lock, stale-while-revalidate, probabilistic early refresh, and **TTL jitter**.
2. **Cache Penetration:** Requests for non-existent IDs bypass cache every time and hit the DB. **Fix:** cache negative results (`null` with short TTL) or guard with a **Bloom filter**.
3. **Cache Avalanche:** Many keys share the exact same TTL and expire together (or a Redis shard restarts). **Fix:** randomize TTLs (jitter), multi-tier L1+L2 caching, and circuit breakers on DB fallback.
4. **Hot Key Skew:** One celebrity key saturates a single Redis shard's CPU/NIC. **Fix:** replicate hot keys into local L1 in-process caches with short TTLs (1–5s) or suffix-shard read copies (`key#0..key#k`).

---

## 3. Storage Engines, Replication, and Sharding

Choosing a database is rarely "SQL vs. NoSQL"—it is about access patterns, write amplification, consistency needs, and how data partitions under growth.

```mermaid
flowchart LR
    APP[App Router] --> RING[Consistent Hash Ring + Virtual Nodes]
    RING --> S1[Shard 1 Leader]
    RING --> S2[Shard 2 Leader]
    RING --> S3[Shard 3 Leader]
    S1 -.->|Async Replication| S1R[Shard 1 Follower]
    S2 -.->|Async Replication| S2R[Shard 2 Follower]
    S3 -.->|Async Replication| S3R[Shard 3 Follower]
```

### Storage Engine Tradeoffs

| Dimension | B-Tree (PostgreSQL, InnoDB) | LSM-Tree (RocksDB, Cassandra, ScyllaDB) | Columnar / Row Groups (DuckDB, ClickHouse, Parquet/Iceberg) |
|-----------|-----------------------------|-----------------------------------------|-------------------------------------------------------------|
| **Write path** | In-place 4KB–16KB page updates + WAL | Sequential WAL + in-memory MemTable + immutable SSTable flushes | Bulk batch appends into compressed column chunks with min/max zonemaps |
| **Best for** | Balanced OLTP: point lookups, frequent single-row updates, secondary indexes, ACID | Write-heavy OLTP / KV / time-series: high-throughput ingestion, chat logs, IoT telemetry | OLAP / analytics: scanning millions–billions of rows over a few columns (`SUM`, `GROUP BY`, dashboards) |
| **Watch-out** | Random disk I/O and write amplification under heavy write bursts | Background **compaction** CPU/I/O spikes; point reads rely on **Bloom filters** | Poor fit for high-frequency single-row updates/deletes or sub-ms OLTP point lookups |

In object-storage data lakes, teams typically ingest raw append-only **JSONL/Avro** (row-oriented, easy to append and replay) and compact it into **Parquet/Iceberg** (columnar) for analytical queries.

### Replication & Sharding Essentials

- **Leader-Follower Replication:** Scales reads via async followers, but introduces **replication lag**. Guarantee **Read-Your-Own-Writes** by routing a writer's immediate reads to the leader or tracking a session write LSN/watermark.
- **Sharding Key Selection:** Pick a high-cardinality key aligned with your dominant query pattern (`tenant_id`, `user_id`, `(device_id, day_bucket)`). Avoid monotonically increasing keys (timestamps, auto-increment IDs) with range sharding—they funnel all writes onto the rightmost shard.
- **Consistent Hashing vs. Hash Slots:** Naive `hash(key) % N` remaps roughly \\( \frac{N-1}{N} \\) keys whenever a node joins or leaves. Consistent hashing with **virtual nodes** (100–200 vnodes/host) limits movement to \\( \approx \frac{1}{N} \\) keys (used in Dynamo/Cassandra), while Redis Cluster and sharded SQL routers (Vitess, Citus) often use fixed **hash slots / shard maps** for explicit, controlled rebalancing.

---

## 4. Consistency, Transactions, and Idempotency

In distributed systems, network partitions are inevitable—so you must explicitly choose how your system behaves when nodes cannot talk (**CAP**) and when they can (**PACELC**: latency vs. consistency during normal operation).

```mermaid
sequenceDiagram
    participant C as Client
    participant S as Order Service
    participant DB as PostgreSQL
    participant CDC as CDC / Outbox Relay
    participant K as Kafka
    participant B as Billing Consumer

    C->>S: POST /orders (Idempotency-Key)
    S->>DB: BEGIN TX: Insert Order + Insert Outbox Event
    DB-->>S: COMMIT OK
    S-->>C: 201 Created
    CDC->>DB: Tail WAL / Outbox Table
    CDC->>K: Publish OrderCreated (At-Least-Once)
    K->>B: Deliver OrderCreated
    B->>B: Deduplicate by event_id & Charge Once
```

### Patterns You Must Know Cold

- **Quorum Math (\\( W + R > N \\)):** In leaderless stores (Dynamo/Cassandra), setting \\( W + R > N \\) (e.g., \\( N=3, W=2, R=2 \\)) guarantees overlap on healthy nodes, **not** strict linearizability—sloppy quorums, clock skew (Last-Write-Wins), or partial write failures can still expose stale values. Use consensus (Raft/Paxos) when linearizability is non-negotiable.
- **Avoid Dual Writes (Transactional Outbox):** Never "write to DB, then publish to Kafka" in application code—a crash in between loses the event. Commit both the domain row and an `outbox` event row inside one ACID DB transaction, then relay to the broker via **CDC (Debezium)** or a poller.
- **Sagas over 2PC:** Two-Phase Commit (2PC) holds locks across services and blocks if the coordinator dies. Prefer **Sagas** (sequence of local transactions with **compensating actions** on failure), using **orchestration** for complex multi-step workflows and **choreography** for simple decoupled events.
- **Idempotency Everywhere:** Networks lose ACKs, so retries happen. Require client-generated `Idempotency-Key` headers on mutating APIs and persist processed `event_id`s in consumers to achieve **effectively-once** behavior.

---

## 5. Async Messaging and Resilience

Queues and event logs decouple producers from slow or spiky consumers—but without backpressure and bounded retries, transient blips turn into cascading outages.

```mermaid
flowchart LR
    P[Producers] --> LOG[Partitioned Event Log / Kafka]
    LOG --> CG1[Consumer 1 - Partition 0]
    LOG --> CG2[Consumer 2 - Partition 1]
    CG1 -->|Transient Error| RET[Exponential Backoff + Jitter]
    RET -->|Max Retries Exceeded| DLQ[(Dead-Letter Queue)]
    CG2 --> CB{Circuit Breaker}
    CB -->|Closed| EXT[Downstream Dependency]
    CB -->|Open / Shed Load| FB[Fast Fail / Fallback]
```

### Messaging & Resilience Rules of Thumb

- **Queue vs. Partitioned Log:** Use a work queue (SQS/RabbitMQ) for independent tasks and competing consumers; use a partitioned log (Kafka) when you need **per-key ordering**, **replayability**, and **multiple independent consumer groups**.
- **Partition Ordering:** Kafka guarantees strict order **only within a single partition**, and at most one consumer per group reads a partition at once. Key by entity (`account_id`, `order_id`) and provision partition headroom early.
- **Prevent Retry Storms:** Pair **exponential backoff + full jitter** with a **retry budget** (e.g., retries capped at 10% of normal traffic) and a **circuit breaker** so an overloaded dependency can recover instead of suffering a metastable failure.
- **Isolate Blast Radius:** Apply **bulkheads** (separate thread/connection pools per downstream dependency), strict timeouts, and **Dead-Letter Queues (DLQs)** for poison messages.

---

## 6. Back-of-the-Envelope Estimation

Interviewers do not expect exact math—they expect order-of-magnitude sanity checks that drive architecture choices (memory vs. SSD, single DB vs. sharded, CDN vs. origin).

| Reference | Approximate Value | Interview Shortcut |
|-----------|-------------------|--------------------|
| Seconds in a day | \\( 86{,}400 \approx 10^5 \\) | \\( \text{Avg QPS} \approx \text{Daily Requests} / 10^5 \\) |
| L1 / RAM access | \\( \sim 1\text{ ns} \\) / \\( \sim 100\text{ ns} \\) | In-memory ops are effectively free |
| Redis / intra-AZ RPC | \\( \sim 0.5\text{–}1\text{ ms} \\) | Safe for hot-path lookups |
| NVMe / Cloud EBS read | \\( \sim 0.1\text{ ms} \\) / \\( \sim 0.5\text{–}1\text{ ms} \\) | Local NVMe is sub-ms; network block storage (EBS) adds a network hop |
| Cross-region RTT | \\( \sim 50\text{–}150\text{ ms} \\) | Avoid synchronous cross-region hops on hot path |
| 1M requests/day | \\( \approx 12\text{ QPS} \\) | Peak QPS \\( \approx 3\times \\) to \\( 5\times \\) average |

<div id="sd-capacity-estimator" class="sd-widget" data-widget="estimator">
  <noscript>Enable JavaScript to use the interactive capacity estimator.</noscript>
</div>

---

## 7. Worked Interview Example: Webhook Delivery System

Here is how Sections 1–6 fit together in a real 45-minute senior/staff interview prompt: **“Design a multi-tenant webhook delivery system (like Stripe Webhooks) that reliably delivers 50M events/day to customer HTTPS endpoints.”**

### Step 1: Scope & Back-of-the-Envelope Numbers

- **Functional:** Tenants register HTTPS endpoints + subscribed event types (control plane); internal services emit domain events and the platform delivers them with HMAC signatures, retries, and delivery logs (data plane).
- **Non-functional:** At-least-once delivery, per-tenant isolation (one slow customer endpoint cannot stall others), p99 dispatch latency < 2s when healthy, 30-day delivery audit history.
- **Quick math:**
  - \\( 50\text{M events/day} / 86{,}400 \approx 580\text{ avg QPS} \\); at \\( 5\times \\) burst \\( \approx 2{,}900\text{ peak QPS} \\).
  - At \\( 2\text{ KB} \\) avg payload + metadata: \\( 50\text{M} \times 2\text{ KB} \approx 100\text{ GB/day} \\), or \\( \sim 3\text{ TB} \\) over 30 days.

### Step 2: End-to-End Architecture

```mermaid
flowchart LR
    ADMIN[Tenant Admin] --> APIGW[L7 API Gateway + WAF]
    APIGW --> CFG[Subscription Service]
    CFG --> CFGDB[(Config DB - Postgres)]

    SRC[Producer Service] --> OUT[(Domain DB + Outbox)]
    OUT -->|CDC / Debezium| KAFKA[Kafka - Partitioned by tenant_id]
    KAFKA --> DISP[Delivery Workers]
    DISP -->|Read Cached Subs| REDIS[(Redis L2 + Token Bucket)]
    REDIS -.->|Miss| CFGDB
    DISP -->|HTTPS POST + HMAC + Idempotency-Key| CUST[Customer Endpoint]
    DISP -->|5xx / Timeout| RETRY[Delay Queue - Exp Backoff + Jitter]
    RETRY --> DISP
    RETRY -->|Max Attempts| DLQ[(Dead-Letter Queue)]
    DISP -->|Append Delivery Logs| S3[(S3 JSONL -> Parquet)]
```

### Step 3: Key Tradeoffs to Call Out

1. **Control Plane vs. Data Plane:** Subscription CRUD lives behind an L7 API Gateway backed by PostgreSQL; delivery workers read subscription configs through a short-TTL cache (L1 + Redis) so a config DB blip never halts webhook dispatch.
2. **No Dual Writes:** Producer services commit domain state + an `outbox` row in one ACID transaction; CDC streams events into Kafka partitioned by `tenant_id`.
3. **Noisy-Neighbor Isolation:** Enforce a per-tenant **Token Bucket** (e.g., max in-flight/QPS per endpoint), strict short HTTP connect/read timeouts (e.g., 5s), and a **per-endpoint circuit breaker** that pauses failing endpoints after sustained errors instead of clogging shared worker pools.
4. **Retries, DLQ & Idempotency:** Failed deliveries move to tiered delay queues with **exponential backoff + full jitter** (e.g., 1m → 5m → 30m → 2h up to 24h), then into a **DLQ** for manual replay. Every request includes a stable `event_id` (`Idempotency-Key`) and HMAC-SHA256 signature so receivers safely deduplicate retries.
5. **Delivery Logs at Scale:** Stream raw delivery attempts as append-only **JSONL** to S3 and compact into **Parquet/Iceberg** for 30-day tenant search/analytics instead of bloating the transactional PostgreSQL database.

---

## Interactive Practice Lab

Work through 10 senior/staff-level system design scenarios. Filter by topic, use hints if you get stuck, check your answer for per-option tradeoff analysis, and expand the **Interviewer Follow-up** to practice defending your design under pressure.

<div id="sd-practice-lab" class="sd-widget" data-widget="practice-lab">
  <noscript>Enable JavaScript to use the interactive practice questions and feedback.</noscript>
</div>

---

### Apply These Concepts to Full Designs

- [Agent Orchestration](@/interviews/4-system-design/1_agent_orchestration.md)
- [TinyURL & Streaming Median](@/interviews/4-system-design/2_tinyurl_and_median_stream.md)
- [Design YouTube](@/interviews/4-system-design/3_design_youtube.md)
- [Three Laws That Explain Why Software Organizations Break](@/blog/2026-12-24-three-laws-software-organizations-break.md)
