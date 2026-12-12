+++
title = "System Design Must Know"
weight = 0
description = "Interactive senior/staff system design interview prep: core distributed systems concepts, architecture diagrams, capacity estimator, and scenario practice questions with feedback."
updated = 2026-12-12
insert_anchor_links = "right"
[extra]
show_toc = true
interactive_prep = true
+++

A practical field guide to the core building blocks that show up in almost every senior and staff system design interview. Use the quick-jump bar below to review concepts and architecture diagrams, sanity-check numbers with the capacity estimator, or jump straight into the interactive practice lab.

<div class="sd-jump-bar" aria-label="Quick navigation">
  <a href="#1-edge-load-balancing-and-rate-limiting">1. Edge &amp; Rate Limiting</a>
  <a href="#2-caching-patterns-and-failure-modes">2. Caching</a>
  <a href="#3-storage-engines-replication-and-sharding">3. Storage &amp; Sharding</a>
  <a href="#4-consistency-transactions-and-idempotency">4. Consistency &amp; Outbox</a>
  <a href="#5-async-messaging-and-resilience">5. Messaging &amp; Resilience</a>
  <a href="#6-back-of-the-envelope-estimation">6. Capacity Estimator</a>
  <a class="sd-jump-primary" href="#interactive-practice-lab">Practice Questions (10) &rarr;</a>
</div>

---

## 1. Edge, Load Balancing, and Rate Limiting

Every high-scale system starts by terminating traffic near the user, shedding abuse early, and routing healthy requests to stateless compute tiers.

```mermaid
flowchart LR
    U[Clients] --> DNS[GeoDNS / Anycast]
    DNS --> CDN[CDN Edge + Origin Shield]
    CDN -->|Static / Cache Hit| OBJ[(Object Storage)]
    CDN -->|Dynamic API| L4[L4 Load Balancer]
    L4 --> L7[L7 API Gateway]
    L7 --> RL[(Redis Rate Limiter)]
    L7 --> SVC1[Stateless Service A]
    L7 --> SVC2[Stateless Service B]
```

### Key Building Blocks & Tradeoffs

| Component | What to Say in Interviews | Core Tradeoff |
|-----------|---------------------------|---------------|
| **Pull vs. Push CDN** | Pull CDN caches on first miss (best for dynamic/long-tail traffic with content-hashed immutable URLs). Push CDN pre-uploads known hot assets. | Pull adds first-miss latency (mitigate with **Origin Shield**); Push wastes edge storage on cold assets. |
| **L4 vs. L7 Load Balancer** | **L4** routes on IP/TCP port (ultra-low latency, high throughput). **L7** terminates TLS and routes on HTTP path, headers, or cookies. | Production stacks often pair L4 in front of L7 (or Envoy/NGINX) for both scale and smart routing. |
| **Token Bucket** | Bucket holds up to \\( B \\) tokens refilled at rate \\( r \\). Allows short bursts up to \\( B \\) while bounding average rate to \\( r \\). | Best default for public APIs; implement atomically in Redis via Lua scripts. |
| **Leaky Bucket** | Requests queue and drain at a constant rate. | Smooths downstream traffic perfectly, but rejects or delays legitimate short bursts. |
| **Sliding Window Counter** | Weighted blend of current and previous window counts. | Fixes the **2x boundary spike** of Fixed Window Counters in \\( O(1) \\) memory per key. |

---

## 2. Caching Patterns and Failure Modes

Caching delivers the largest latency and cost win in read-heavy systems—until a hot key expires or a cluster restarts.

```mermaid
flowchart TD
    R[Incoming Read] --> L1[L1 In-Process Cache]
    L1 -->|Miss| L2[L2 Distributed Cache / Redis]
    L2 -->|Miss| SF{Request Coalescing / Singleflight}
    SF -->|1 Leader Request| DB[(Primary / Read Replica)]
    SF -->|Concurrent Callers Wait| L2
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

| Dimension | B-Tree (PostgreSQL, InnoDB) | LSM-Tree (RocksDB, Cassandra, ScyllaDB) |
|-----------|-----------------------------|-----------------------------------------|
| **Write path** | In-place 4KB–16KB page updates + WAL | Sequential WAL + in-memory MemTable + immutable SSTable flushes |
| **Strength** | Fast point lookups, predictable read latency, rich secondary indexes & ACID | Massive sequential write throughput, high compression |
| **Watch-out** | Random disk I/O and write amplification under heavy write bursts | Background **compaction** CPU/I/O spikes; point reads rely on **Bloom filters** |

### Replication & Sharding Essentials

- **Leader-Follower Replication:** Scales reads via async followers, but introduces **replication lag**. Guarantee **Read-Your-Own-Writes** by routing a writer's immediate reads to the leader or tracking a session write LSN/watermark.
- **Sharding Key Selection:** Pick a high-cardinality key aligned with your dominant query pattern (`tenant_id`, `user_id`, `(device_id, day_bucket)`). Avoid monotonically increasing keys (timestamps, auto-increment IDs) with range sharding—they funnel all writes onto the rightmost shard.
- **Consistent Hashing + Virtual Nodes:** Naive `hash(key) % N` remaps roughly \\( \frac{N-1}{N} \\) keys whenever a node joins or leaves. Consistent hashing moves only \\( \approx \frac{1}{N} \\) keys, and **virtual nodes** (100–200 vnodes per physical host) smooth out key skew and spread failover traffic evenly.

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
| NVMe SSD random read | \\( \sim 0.1\text{ ms} \\) | \\( \sim 10{,}000+ \\) IOPS per modern volume |
| Cross-region RTT | \\( \sim 50\text{–}150\text{ ms} \\) | Avoid synchronous cross-region hops on hot path |
| 1M requests/day | \\( \approx 12\text{ QPS} \\) | Peak QPS \\( \approx 3\times \\) to \\( 5\times \\) average |

<div id="sd-capacity-estimator" class="sd-widget" data-widget="estimator">
  <noscript>Enable JavaScript to use the interactive capacity estimator.</noscript>
</div>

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
