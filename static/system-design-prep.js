(function (root, factory) {
  if (typeof module === "object" && module.exports) {
    module.exports = factory();
  } else {
    root.SystemDesignPrep = factory();
  }
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";

  const STORAGE_KEY = "gelstudio.sd_must_know.v1";

  const QUESTIONS = [
    {
      id: "sd-cache-stampede",
      topic: "Caching",
      difficulty: "Senior",
      prompt:
        "A celebrity profile key expires in Redis during a traffic spike, causing 40,000 concurrent requests to miss cache and hammer the primary PostgreSQL database simultaneously. What is the most direct fix for this failure mode?",
      hint:
        "This is a cache stampede (thundering herd) on a single hot key. Think about how to ensure only one request rebuilds the key while others wait or receive slightly stale data.",
      options: [
        {
          id: "a",
          text: "Increase the PostgreSQL max_connections limit to 50,000 so every cache miss can query concurrently.",
          rationale:
            "Raising DB connection limits worsens lock contention and memory exhaustion; PostgreSQL degrades severely with tens of thousands of active connections."
        },
        {
          id: "b",
          text: "Use request coalescing (singleflight) or a distributed mutex with stale-while-revalidate and jittered TTLs.",
          rationale:
            "Correct. Coalescing ensures only one worker recomputes the hot key from the DB while concurrent callers share the result (or read slightly stale data), and jittered TTLs prevent synchronized expirations."
        },
        {
          id: "c",
          text: "Switch the cache eviction policy from LRU to FIFO so hot keys stay in memory longer.",
          rationale:
            "Eviction policy does not stop TTL expiration; FIFO would actually evict hot keys sooner than LRU/LFU."
        },
        {
          id: "d",
          text: "Replace cache-aside with write-behind caching on the profile update endpoint.",
          rationale:
            "Write-behind changes how writes flush to the DB, not how concurrent readers behave when a hot key expires."
        }
      ],
      correctId: "b",
      explanation:
        "When a hot key expires under high concurrency, every miss triggers a redundant DB query (cache stampede). Request coalescing (singleflight per app instance + distributed lock or probabilistic early refresh) collapses 40,000 DB hits into 1, while TTL jitter prevents mass simultaneous expiry.",
      followUpQuestion:
        "Interviewer follow-up: What if the singleflight request itself fails or times out?",
      followUpAnswer:
        "Bound the rebuild with a short timeout and lease TTL on the distributed lock, serve a bounded stale copy if available, and fall back to a circuit breaker so waiting callers fail fast instead of piling up goroutines/threads."
    },
    {
      id: "sd-rate-limiter-burst",
      topic: "Scaling & Edge",
      difficulty: "Core",
      prompt:
        "You are designing a public API gateway with a limit of 100 requests/minute per API key. Product wants to allow short bursts (up to 20 requests in 1 second) while preventing clients from sending 200 requests across a 2-second boundary between two minute windows. Which algorithm fits best?",
      hint:
        "Fixed Window Counter suffers from the 2x boundary burst problem. Compare Token Bucket vs Leaky Bucket vs Sliding Window.",
      options: [
        {
          id: "a",
          text: "Fixed Window Counter keyed by api_key + current_minute.",
          rationale:
            "Fixed Window Counter allows 100 requests at 00:59 and 100 at 01:00 (200 in 2 seconds), directly violating the boundary requirement."
        },
        {
          id: "b",
          text: "Leaky Bucket with a constant drain rate and burst capacity of 1.",
          rationale:
            "A strict leaky bucket smooths traffic to a constant rate and rejects the legitimate 20-request short burst product asked for."
        },
        {
          id: "c",
          text: "Token Bucket (bucket capacity 20, steady refill rate 100/min) or Sliding Window Counter.",
          rationale:
            "Correct. Token Bucket caps instantaneous bursts at bucket capacity (20) while sustaining an average of 100/min without fixed-boundary double spikes; Sliding Window Counter also eliminates the 2x boundary spike with O(1) memory per key."
        },
        {
          id: "d",
          text: "Round-robin load balancing across 4 API servers with in-memory per-server counters.",
          rationale:
            "Local per-server counters fail to enforce a global limit across nodes unless synchronized in a shared store like Redis (using atomic Lua scripts)."
        }
      ],
      correctId: "c",
      explanation:
        "Token Bucket naturally separates burst tolerance (bucket size = 20) from sustained rate (refill = 100/min) and is trivial to implement atomically in Redis with a small Lua script. Sliding Window Counter similarly prevents the fixed-window 2x boundary spike with minimal memory.",
      followUpQuestion:
        "Interviewer follow-up: How do you avoid race conditions when 10 gateway nodes check the same Redis key concurrently?",
      followUpAnswer:
        "Execute the read-refill-decrement check inside a single Redis Lua script (atomic single-threaded execution on the shard). For extreme scale, batch token leases locally (e.g., grab 5 tokens at a time) accepting minor over-admission."
    },
    {
      id: "sd-consistent-hashing",
      topic: "Storage & Sharding",
      difficulty: "Core",
      prompt:
        "A distributed cache cluster has 10 nodes using naive modulo hashing (hash(key) % N). When 1 node crashes and N drops to 9, roughly what fraction of keys remap to different nodes, and how does consistent hashing with virtual nodes solve this?",
      hint:
        "In modulo hashing, almost every integer mod 10 differs from mod 9. In consistent hashing, only the segment owned by the failed node moves.",
      options: [
        {
          id: "a",
          text: "About 10% of keys remap; consistent hashing reduces this to 0%.",
          rationale:
            "With hash(key) % N, changing N from 10 to 9 remaps ~90% of keys, not 10%. And consistent hashing cannot achieve 0% remapping when a node dies—its keys must move somewhere."
        },
        {
          id: "b",
          text: "Roughly ~90% of keys remap; consistent hashing with virtual nodes limits remapping to ~1/N (~10%) and spreads that load evenly across surviving nodes.",
          rationale:
            "Correct. Consistent hashing moves only keys owned by the removed node (~1/N), and virtual nodes distribute those keys across all remaining nodes instead of overloading a single clockwise neighbor."
        },
        {
          id: "c",
          text: "Roughly 50% of keys remap; consistent hashing avoids hashing keys altogether by using a central lookup table.",
          rationale:
            "Consistent hashing still hashes both keys and nodes onto a ring; modulo remapping for N=10->9 is ~90%, not 50%."
        },
        {
          id: "d",
          text: "Only keys ending in 9 remap; virtual nodes are only needed for SQL databases.",
          rationale:
            "Almost all keys remap under modulo change (e.g. 11%10=1 vs 11%9=2), and virtual nodes are critical in caches and NoSQL rings (Dynamo, Cassandra) to prevent uneven load."
        }
      ],
      correctId: "b",
      explanation:
        "Modulo hashing couples key placement to cluster size N, causing a catastrophic cache miss storm (~(N-1)/N keys remapped) on any node addition or removal. Consistent hashing limits movement to ~1/N keys, and virtual nodes (e.g. 100-200 vnodes per physical host) smooth out skew and spread failover load.",
      followUpQuestion:
        "Interviewer follow-up: What if one specific key is 100x hotter than all other keys on the ring?",
      followUpAnswer:
        "Virtual nodes balance key count, not hot-key traffic. Mitigate hot keys with local L1 caching, read replicas for that shard, or key salting (e.g. key#0..key#k) for high-fanout reads/counters."
    },
    {
      id: "sd-read-your-writes",
      topic: "Consistency & Distributed Systems",
      difficulty: "Senior",
      prompt:
        "After a user updates their display name, the POST succeeds, but the immediate page reload reads from an asynchronous read replica that lags by 300ms and shows the old name. Which design best guarantees Read-Your-Own-Writes without sending all global traffic to the primary?",
      hint:
        "You only need strong freshness for the user who just wrote (or for a short window after their write), not for every unrelated reader.",
      options: [
        {
          id: "a",
          text: "Convert all read replicas to synchronous replication across every region.",
          rationale:
            "Global synchronous replication destroys write latency and availability whenever any replica slows down or partitions."
        },
        {
          id: "b",
          text: "Route a user's own profile reads to the primary (or track a session write LSN/timestamp and only read from replicas caught up to that LSN).",
          rationale:
            "Correct. Either route the writer's reads to primary for a short window (e.g., 5s after write) or pass the commit LSN/watermark in the session so a replica serves the read only if replica_lsn >= write_lsn."
        },
        {
          id: "c",
          text: "Add a 2-second sleep() in the frontend after every POST request.",
          rationale:
            "Artificial sleeps hurt UX and still break whenever replication lag exceeds 2 seconds during load spikes."
        },
        {
          id: "d",
          text: "Disable read replicas and serve all read and write queries from the primary DB.",
          rationale:
            "Removing read replicas sacrifices read scalability unnecessarily when only a tiny fraction of reads immediately follow a user's own write."
        }
      ],
      correctId: "b",
      explanation:
        "Read-Your-Writes consistency only constrains the writer's own subsequent reads. Routing self-reads (or writes within a short recency window) to the primary, or using monotonic LSN/watermark checks against replicas, preserves read scalability while eliminating jarring stale-UI bugs.",
      followUpQuestion:
        "Interviewer follow-up: What if the user edits on mobile and immediately opens the web app?",
      followUpAnswer:
        "Store the user's last-write timestamp or LSN in a fast shared store (like Redis keyed by user_id with a short TTL) rather than a browser-only cookie, so cross-device reads also honor Read-Your-Writes."
    },
    {
      id: "sd-transactional-outbox",
      topic: "Consistency & Distributed Systems",
      difficulty: "Senior",
      prompt:
        "An Order Service writes an order row to PostgreSQL and then publishes an OrderCreated event to Kafka. If the pod crashes right between the DB commit and the Kafka publish, downstream billing never runs. What is the standard production pattern to prevent this dual-write bug?",
      hint:
        "Avoid coordinating two separate systems in application code. Write both state and event atomically inside a single database transaction.",
      options: [
        {
          id: "a",
          text: "Publish to Kafka first, and only insert into PostgreSQL if Kafka acknowledges.",
          rationale:
            "Reversing the order creates the opposite dual-write bug: if PostgreSQL fails or crashes after Kafka acks, billing charges for an order that doesn't exist."
        },
        {
          id: "b",
          text: "Use the Transactional Outbox pattern (commit order + outbox row in one DB transaction, relay via CDC/Debezium to Kafka) plus idempotent consumers.",
          rationale:
            "Correct. Both rows commit atomically in PostgreSQL; a CDC relay guarantees at-least-once delivery to Kafka, and idempotent consumers safely ignore duplicates."
        },
        {
          id: "c",
          text: "Wrap the PostgreSQL insert and Kafka produce call in a try/catch with 3 retries.",
          rationale:
            "In-process retries do not survive a process crash, OOM kill, or pod eviction right after the DB commit."
        },
        {
          id: "d",
          text: "Use UDP multicast from the Order Service directly to the Billing Service.",
          rationale:
            "UDP provides no delivery guarantee, ordering, or durability and makes data loss far worse."
        }
      ],
      correctId: "b",
      explanation:
        "Dual writes across a database and a message broker cannot be made atomic with application-level retries. The Transactional Outbox pattern leverages single-database ACID transactions, paired with Change Data Capture (CDC) or a poller and idempotent downstream consumers to achieve reliable effectively-once processing.",
      followUpQuestion:
        "Interviewer follow-up: Why do downstream consumers still need idempotency if the Outbox uses a DB transaction?",
      followUpAnswer:
        "The relay can publish an event to Kafka and crash before marking the outbox row sent (or before committing its CDC offset), causing redelivery. Idempotency keys (e.g., unique event_id table or natural order_id constraint) ensure duplicates are no-ops."
    },
    {
      id: "sd-kafka-partitioning",
      topic: "Messaging & Reliability",
      difficulty: "Core",
      prompt:
        "You use Kafka to process bank account ledger events. Strict ordering is required per account_id, and you need horizontal scaling across 12 consumer instances in one consumer group. How should you configure partitions and message keys?",
      hint:
        "Kafka guarantees ordering strictly within a single partition, and at most one consumer per group reads a given partition at a time.",
      options: [
        {
          id: "a",
          text: "Use 1 partition total and attach all 12 consumers to it for parallel processing.",
          rationale:
            "In a Kafka consumer group, a single partition can only be assigned to 1 consumer; the other 11 consumers sit completely idle."
        },
        {
          id: "b",
          text: "Use >= 12 partitions (e.g., 12 or 24) and partition messages by account_id as the message key.",
          rationale:
            "Correct. Hashing account_id routes every event for the same account to the same partition (preserving per-account order), while >= 12 partitions allow all 12 consumers to run in parallel."
        },
        {
          id: "c",
          text: "Use 12 partitions with random round-robin partitioning so all consumers stay evenly loaded.",
          rationale:
            "Round-robin spreads one account's events across different partitions, breaking per-account ordering (a withdrawal could process before a deposit)."
        },
        {
          id: "d",
          text: "Use 12 separate topics, one per consumer, and broadcast every event to all topics.",
          rationale:
            "Broadcasting duplicates work 12x and breaks single-consumer ownership of an account."
        }
      ],
      correctId: "b",
      explanation:
        "Kafka orders messages strictly within a partition, not across a topic. Keying by account_id preserves per-account sequence, and having at least as many partitions as consumers (often a multiple like 24 or 48 for future scaling) lets all 12 consumers work concurrently.",
      followUpQuestion:
        "Interviewer follow-up: What happens if you later double the partition count from 12 to 24?",
      followUpAnswer:
        "Default hash(key) % num_partitions changes which partition an account_id maps to, risking temporary out-of-order delivery while old partitions drain. Plan partition headroom early or pause/drain during repartitioning."
    },
    {
      id: "sd-lsm-vs-btree",
      topic: "Storage & Sharding",
      difficulty: "Senior",
      prompt:
        "You are designing a high-throughput IoT telemetry ingestion system receiving 500,000 time-ordered sensor writes/second with occasional range queries by (device_id, timestamp). Which storage engine architecture is naturally better suited for this write-heavy workload?",
      hint:
        "Compare random in-place 4KB page updates on disk (B-Tree) vs sequential append-only writes + MemTable + SSTables (LSM-Tree).",
      options: [
        {
          id: "a",
          text: "B-Tree storage engine with secondary indexes on every sensor column.",
          rationale:
            "B-Trees perform in-place random page writes and update every secondary index synchronously, causing heavy write amplification under 500k writes/sec."
        },
        {
          id: "b",
          text: "LSM-Tree storage engine (e.g., Cassandra/RocksDB/ScyllaDB) partitioned by device_id + time bucket and clustered by timestamp.",
          rationale:
            "Correct. LSM-Trees convert random writes into sequential WAL + MemTable appends and periodic sorted SSTable flushes, sustaining massive write throughput while keeping per-device time ranges contiguous."
        },
        {
          id: "c",
          text: "Store every sensor reading as an individual file in S3 object storage.",
          rationale:
            "500k individual S3 PUTs/sec is extremely expensive, high-latency, and awful for range queries (small-file problem); object storage requires batching/Parquet."
        },
        {
          id: "d",
          text: "Single-node in-memory hash map with no write-ahead log.",
          rationale:
            "A hash map does not support efficient time-range scans and loses all telemetry on crash without durability."
        }
      ],
      correctId: "b",
      explanation:
        "LSM-Trees excel at write-heavy workloads because writes append sequentially to a WAL and an in-memory sorted MemTable, then flush as immutable SSTables. Partitioning by (device_id, day_bucket) prevents unbounded partition growth while clustering by timestamp makes range reads fast.",
      followUpQuestion:
        "Interviewer follow-up: What is the main operational downside of LSM-Trees that you must watch in production?",
      followUpAnswer:
        "Compaction overhead and read amplification. Background compaction consumes CPU and disk I/O (causing p99 latency spikes if throttled poorly), and point reads may check multiple SSTables unless accelerated by Bloom filters."
    },
    {
      id: "sd-quorum-math",
      topic: "Consistency & Distributed Systems",
      difficulty: "Staff",
      prompt:
        "A leaderless Dynamo-style key-value store uses replication factor N = 3 with W = 2 and R = 2. Why can a read STILL occasionally return stale data even though W + R > N?",
      hint:
        "Strict quorum overlap guarantees at least one node in R overlaps with W—but consider sloppy quorums, concurrent writes, or partial write failures.",
      options: [
        {
          id: "a",
          text: "Because W + R must be strictly greater than 2N for any overlap to exist.",
          rationale:
            "By the pigeonhole principle, W + R > N (here 2 + 2 = 4 > 3) already guarantees at least one overlapping replica in a fixed set of N nodes."
        },
        {
          id: "b",
          text: "Sloppy quorums (hinted handoff), concurrent writes with clock skew (LWW), or a failed write that persisted on 1 replica before timing out can still expose stale values.",
          rationale:
            "Correct. W + R > N is necessary for overlap on healthy replicas, not sufficient for linearizability: sloppy quorums write to fallback nodes, concurrent LWW writes can drop updates under NTP skew, and partial writes leave replicas divergent until read-repair/anti-entropy runs."
        },
        {
          id: "c",
          text: "Because N = 3 is an odd number; quorums only guarantee strong consistency when N is even.",
          rationale:
            "Odd N (3, 5) is actually preferred for quorums because even N gives worse fault tolerance for the same quorum size."
        },
        {
          id: "d",
          text: "It cannot—W + R > N mathematically guarantees full linearizability in all network conditions.",
          rationale:
            "Common interview trap! W + R > N does not guarantee linearizability in Dynamo-style leaderless stores without additional mechanisms (like synchronous read-repair before returning or Raft/Paxos consensus)."
        }
      ],
      correctId: "b",
      explanation:
        "This is a classic Staff-level distinction: W + R > N ensures quorum intersection under steady-state strict quorums, but edge cases—sloppy quorums during partitions, concurrent writes with unsynchronized clocks, or a write that succeeded on 1 node before failing—can still yield non-linearizable reads.",
      followUpQuestion:
        "Interviewer follow-up: If you truly need linearizability, what should you use instead?",
      followUpAnswer:
        "Use a consensus-backed store (Raft or Paxos, e.g., etcd, CockroachDB, Spanner) with leader leases or quorum reads, accepting higher write latency and reduced availability during network partitions (CP in CAP)."
    },
    {
      id: "sd-backpressure-retry",
      topic: "Messaging & Reliability",
      difficulty: "Senior",
      prompt:
        "A downstream Payment Service experiences a brief 5-second brownout. Immediately, upstream services retry failed requests in a tight loop, causing a 10x traffic surge that keeps the Payment Service down for 30 minutes even after the original issue clears. Which combination best prevents this retry storm?",
      hint:
        "Think about spacing out retries, desynchronizing clients, and shedding load when a dependency is clearly unhealthy.",
      options: [
        {
          id: "a",
          text: "Exponential backoff with full jitter, bounded retry budgets, and a circuit breaker on the caller.",
          rationale:
            "Correct. Exponential backoff reduces retry rate, jitter prevents synchronized waves, retry budgets cap total retry amplification (e.g., <=10% of requests), and circuit breakers stop hammering an unhealthy dependency."
        },
        {
          id: "b",
          text: "Increase client HTTP timeouts from 2 seconds to 120 seconds and remove retries.",
          rationale:
            "Very long timeouts tie up upstream worker threads/connections and cause cascading upstream exhaustion."
        },
        {
          id: "c",
          text: "Use fixed 100ms retries with unlimited attempts so no payment ever fails.",
          rationale:
            "Tight fixed-interval retries are the exact cause of retry storms and metastable failure."
        },
        {
          id: "d",
          text: "Add more DNS A-records pointing to the same Payment Service cluster.",
          rationale:
            "More DNS records do not reduce request volume or prevent synchronized retries against an overloaded service."
        }
      ],
      correctId: "a",
      explanation:
        "Retry storms are a textbook metastable failure: the recovery workload is heavier than steady-state traffic. Combining exponential backoff + jitter + a client-side retry budget + circuit breaking allows the downstream service to recover quickly.",
      followUpQuestion:
        "Interviewer follow-up: Why is retrying a payment charge dangerous even with backoff?",
      followUpAnswer:
        "A timeout doesn't tell you whether the payment already succeeded before the network dropped the response. Every mutating retry must carry a client-generated Idempotency-Key persisted atomically with the payment record."
    },
    {
      id: "sd-cdn-edge",
      topic: "Scaling & Edge",
      difficulty: "Core",
      prompt:
        "A global news platform serves static article images and user-specific breaking-news feeds to 50M DAU. Traffic spikes 20x during major elections. Which edge architecture keeps origin load flat while keeping personalized feeds fresh?",
      hint:
        "Separate immutable/cacheable static assets from dynamic personalized responses, and use cache-friendly URLs.",
      options: [
        {
          id: "a",
          text: "Cache every user's personalized HTML page at the CDN with a 24-hour TTL.",
          rationale:
            "Caching personalized pages at shared CDN edges risks cross-user data leaks and serves stale breaking news for up to 24 hours."
        },
        {
          id: "b",
          text: "Serve content-hashed static assets from a pull CDN with long TTLs + immutable Cache-Control, and route personalized feed APIs through L7 gateways with short-TTL/per-segment edge caching or Redis-backed origin tiers.",
          rationale:
            "Correct. Content-hashed assets (app.a1b2c3.jpg) achieve ~99% CDN hit rates with instant invalidation via new URLs, while dynamic personalized feeds stay isolated in fast API/cache tiers."
        },
        {
          id: "c",
          text: "Pre-push every article image to every CDN edge PoP before publishing.",
          rationale:
            "Standard cloud CDNs (CloudFront, Cloudflare, Fastly) are pull CDNs and don't even expose a push mode; push CDNs (like Netflix Open Connect) only make sense for huge predictable catalogs, not long-tail news images."
        },
        {
          id: "d",
          text: "Serve all images directly from PostgreSQL BYTEA columns behind an L4 load balancer.",
          rationale:
            "Serving binary media from a relational DB saturates DB I/O, memory, and connections immediately under a 20x spike."
        }
      ],
      correctId: "b",
      explanation:
        "High-scale web systems strictly separate static/immutable media (object storage + pull CDN with content-hashed URLs and long Cache-Control: immutable) from dynamic/personalized APIs (L7 load balancer + stateless services + Redis cache).",
      followUpQuestion:
        "Interviewer follow-up: What is Origin Shield in a CDN and why does it help during a 20x election spike?",
      followUpAnswer:
        "Origin Shield inserts a regional mid-tier cache between hundreds of edge PoPs and your origin. Instead of 200 PoPs all missing simultaneously on a newly published breaking-news image, they collapse into 1 origin fetch."
    }
  ];

  function formatNumber(n) {
    if (!Number.isFinite(n) || n < 0) return "0";
    if (n >= 1e9) return (n / 1e9).toFixed(2) + "B";
    if (n >= 1e6) return (n / 1e6).toFixed(2) + "M";
    if (n >= 1e3) return (n / 1e3).toFixed(1) + "K";
    return n < 10 ? n.toFixed(1) : Math.round(n).toLocaleString("en-US");
  }

  function formatBytes(bytes) {
    if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
    const units = ["B", "KB", "MB", "GB", "TB", "PB"];
    let val = bytes;
    let idx = 0;
    while (val >= 1000 && idx < units.length - 1) {
      val /= 1000;
      idx += 1;
    }
    return (val >= 100 ? val.toFixed(0) : val.toFixed(2)) + " " + units[idx];
  }

  function calculateCapacity(params) {
    const dau = Math.max(0, Number(params.dau) || 0);
    const reqPerUser = Math.max(0, Number(params.reqPerUser) || 0);
    const peakMultiplier = Math.max(1, Number(params.peakMultiplier) || 1);
    const payloadKb = Math.max(0, Number(params.payloadKb) || 0);
    const writeRatioPct = Math.min(100, Math.max(0, Number(params.writeRatioPct) || 0));

    const dailyRequests = dau * reqPerUser;
    const avgQps = dailyRequests / 86400;
    const peakQps = avgQps * peakMultiplier;
    const dailyWrites = dailyRequests * (writeRatioPct / 100);
    const dailyStorageBytes = dailyWrites * payloadKb * 1000;
    const fiveYearStorageBytes = dailyStorageBytes * 365 * 5;
    const peakBandwidthBytesPerSec = peakQps * payloadKb * 1000;

    return {
      dailyRequests,
      avgQps,
      peakQps,
      dailyStorageBytes,
      fiveYearStorageBytes,
      peakBandwidthBytesPerSec
    };
  }

  function gradeAnswer(question, selectedOptionId) {
    if (!question || !selectedOptionId) {
      return { valid: false, isCorrect: false, selectedOption: null, correctOption: null };
    }
    const selectedOption = question.options.find(function (o) {
      return o.id === selectedOptionId;
    });
    const correctOption = question.options.find(function (o) {
      return o.id === question.correctId;
    });
    if (!selectedOption || !correctOption) {
      return { valid: false, isCorrect: false, selectedOption: null, correctOption: null };
    }
    return {
      valid: true,
      isCorrect: selectedOption.id === question.correctId,
      selectedOption: selectedOption,
      correctOption: correctOption
    };
  }

  function loadProgress() {
    try {
      const raw = window.localStorage.getItem(STORAGE_KEY);
      if (!raw) return {};
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === "object" ? parsed : {};
    } catch (_err) {
      return {};
    }
  }

  function saveProgress(progress) {
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(progress));
    } catch (_err) {
      // Ignore storage quota or private-mode errors
    }
  }

  function initEstimator(container) {
    if (!container) return;

    const presets = [
      { label: "URL Shortener (10M DAU)", dau: 10000000, reqPerUser: 10, peakMultiplier: 3, payloadKb: 1, writeRatioPct: 1 },
      { label: "Social Feed (100M DAU)", dau: 100000000, reqPerUser: 25, peakMultiplier: 3, payloadKb: 8, writeRatioPct: 5 },
      { label: "Chat App (50M DAU)", dau: 50000000, reqPerUser: 40, peakMultiplier: 4, payloadKb: 2, writeRatioPct: 50 }
    ];

    container.innerHTML =
      '<div class="sd-widget__header">' +
        '<div>' +
          '<h4 class="sd-widget__title">Interactive Capacity Estimator</h4>' +
          '<p class="sd-widget__subtitle">Sanity-check QPS, storage, and peak bandwidth live during interview practice.</p>' +
        '</div>' +
      '</div>' +
      '<div class="sd-estimator-presets" role="group" aria-label="Capacity presets"></div>' +
      '<div class="sd-estimator-grid">' +
        '<div class="sd-field"><label for="sd-dau">Daily Active Users (DAU)</label><input id="sd-dau" type="number" min="0" step="100000" value="10000000"></div>' +
        '<div class="sd-field"><label for="sd-rpu">Requests / User / Day</label><input id="sd-rpu" type="number" min="1" step="1" value="20"></div>' +
        '<div class="sd-field"><label for="sd-peak">Peak Multiplier (x)</label><input id="sd-peak" type="number" min="1" max="50" step="0.5" value="3"></div>' +
        '<div class="sd-field"><label for="sd-payload">Avg Payload (KB)</label><input id="sd-payload" type="number" min="0.1" step="0.5" value="4"></div>' +
        '<div class="sd-field"><label for="sd-writes">Write Ratio (%)</label><input id="sd-writes" type="number" min="0" max="100" step="1" value="10"></div>' +
      '</div>' +
      '<div class="sd-metrics-grid" aria-live="polite">' +
        '<div class="sd-metric-card"><span class="sd-metric-label">Avg QPS</span><span class="sd-metric-value" data-metric="avgQps">—</span></div>' +
        '<div class="sd-metric-card"><span class="sd-metric-label">Peak QPS</span><span class="sd-metric-value" data-metric="peakQps">—</span></div>' +
        '<div class="sd-metric-card"><span class="sd-metric-label">Daily Storage</span><span class="sd-metric-value" data-metric="dailyStorage">—</span></div>' +
        '<div class="sd-metric-card"><span class="sd-metric-label">5-Year Storage</span><span class="sd-metric-value" data-metric="fiveYearStorage">—</span></div>' +
        '<div class="sd-metric-card"><span class="sd-metric-label">Peak Bandwidth</span><span class="sd-metric-value" data-metric="peakBw">—</span></div>' +
      '</div>';

    const dauEl = container.querySelector("#sd-dau");
    const rpuEl = container.querySelector("#sd-rpu");
    const peakEl = container.querySelector("#sd-peak");
    const payloadEl = container.querySelector("#sd-payload");
    const writesEl = container.querySelector("#sd-writes");
    const presetsEl = container.querySelector(".sd-estimator-presets");

    function update() {
      const res = calculateCapacity({
        dau: dauEl.value,
        reqPerUser: rpuEl.value,
        peakMultiplier: peakEl.value,
        payloadKb: payloadEl.value,
        writeRatioPct: writesEl.value
      });
      container.querySelector('[data-metric="avgQps"]').textContent = formatNumber(res.avgQps) + " req/s";
      container.querySelector('[data-metric="peakQps"]').textContent = formatNumber(res.peakQps) + " req/s";
      container.querySelector('[data-metric="dailyStorage"]').textContent = formatBytes(res.dailyStorageBytes);
      container.querySelector('[data-metric="fiveYearStorage"]').textContent = formatBytes(res.fiveYearStorageBytes);
      container.querySelector('[data-metric="peakBw"]').textContent = formatBytes(res.peakBandwidthBytesPerSec) + "/s";
    }

    presets.forEach(function (preset) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "sd-preset-btn";
      btn.textContent = preset.label;
      btn.addEventListener("click", function () {
        dauEl.value = preset.dau;
        rpuEl.value = preset.reqPerUser;
        peakEl.value = preset.peakMultiplier;
        payloadEl.value = preset.payloadKb;
        writesEl.value = preset.writeRatioPct;
        update();
      });
      presetsEl.appendChild(btn);
    });

    [dauEl, rpuEl, peakEl, payloadEl, writesEl].forEach(function (input) {
      input.addEventListener("input", update);
    });

    update();
  }

  function initPracticeLab(container) {
    if (!container) return;

    let activeTopic = "All";
    let progress = loadProgress();
    const pendingSelections = {};

    const topics = ["All"].concat(
      Array.from(
        new Set(
          QUESTIONS.map(function (q) {
            return q.topic;
          })
        )
      )
    );

    container.innerHTML =
      '<div class="sd-widget__header">' +
        '<div>' +
          '<h4 class="sd-widget__title">Interactive System Design Practice Lab</h4>' +
          '<p class="sd-widget__subtitle">Test your intuition on real interview tradeoffs with per-option feedback and staff-level follow-ups.</p>' +
        '</div>' +
      '</div>' +
      '<div class="sd-dashboard" aria-live="polite">' +
        '<div class="sd-stats">' +
          '<div class="sd-stat"><span class="sd-stat__label">Answered</span><span class="sd-stat__value" data-stat="answered">0 / ' + QUESTIONS.length + '</span></div>' +
          '<div class="sd-stat"><span class="sd-stat__label">Correct</span><span class="sd-stat__value" data-stat="correct">0</span></div>' +
          '<div class="sd-stat"><span class="sd-stat__label">Accuracy</span><span class="sd-stat__value" data-stat="accuracy">—</span></div>' +
        '</div>' +
        '<div class="sd-progress-wrap">' +
          '<div class="sd-progress-bar" role="progressbar" aria-valuemin="0" aria-valuemax="' + QUESTIONS.length + '" aria-valuenow="0" aria-label="Practice completion">' +
            '<div class="sd-progress-fill" data-progress-fill></div>' +
          '</div>' +
        '</div>' +
        '<button type="button" class="sd-btn" data-reset-progress>Reset Progress</button>' +
      '</div>' +
      '<div class="sd-filters" role="group" aria-label="Filter practice questions by topic"></div>' +
      '<div class="sd-question-list" data-question-list></div>';

    const filtersEl = container.querySelector(".sd-filters");
    const listEl = container.querySelector("[data-question-list]");
    const resetBtn = container.querySelector("[data-reset-progress]");

    function updateStats() {
      let answered = 0;
      let correct = 0;
      QUESTIONS.forEach(function (q) {
        const entry = progress[q.id];
        if (entry && entry.submitted) {
          answered += 1;
          if (entry.isCorrect) correct += 1;
        }
      });
      const pct = answered > 0 ? Math.round((correct / answered) * 100) + "%" : "—";
      const fillPct = Math.round((answered / QUESTIONS.length) * 100);
      container.querySelector('[data-stat="answered"]').textContent = answered + " / " + QUESTIONS.length;
      container.querySelector('[data-stat="correct"]').textContent = String(correct);
      container.querySelector('[data-stat="accuracy"]').textContent = pct;
      const bar = container.querySelector(".sd-progress-bar");
      bar.setAttribute("aria-valuenow", String(answered));
      container.querySelector("[data-progress-fill]").style.width = fillPct + "%";
    }

    function renderFilters() {
      filtersEl.innerHTML = "";
      topics.forEach(function (topic) {
        const count =
          topic === "All"
            ? QUESTIONS.length
            : QUESTIONS.filter(function (q) {
                return q.topic === topic;
              }).length;
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "sd-filter-btn";
        btn.setAttribute("aria-pressed", topic === activeTopic ? "true" : "false");
        btn.setAttribute("data-topic", topic);
        btn.textContent = topic + " (" + count + ")";
        btn.addEventListener("click", function () {
          activeTopic = topic;
          renderFilters();
          renderQuestions();
        });
        filtersEl.appendChild(btn);
      });
    }

    function renderQuestions() {
      listEl.innerHTML = "";
      const visible =
        activeTopic === "All"
          ? QUESTIONS
          : QUESTIONS.filter(function (q) {
              return q.topic === activeTopic;
            });

      visible.forEach(function (q, idx) {
        const saved = progress[q.id] || null;
        const isSubmitted = Boolean(saved && saved.submitted);
        const selectedId = isSubmitted ? saved.selectedId : pendingSelections[q.id] || null;

        const card = document.createElement("article");
        card.className = "sd-question-card";
        card.setAttribute("data-question-id", q.id);
        if (isSubmitted) {
          card.classList.add(saved.isCorrect ? "is-correct" : "is-incorrect");
        }

        const meta = document.createElement("div");
        meta.className = "sd-question-meta";

        const numBadge = document.createElement("span");
        numBadge.className = "sd-badge sd-badge--topic";
        numBadge.textContent = "Q" + (idx + 1) + " · " + q.topic;
        meta.appendChild(numBadge);

        const diffBadge = document.createElement("span");
        diffBadge.className = "sd-badge sd-badge--" + q.difficulty.toLowerCase();
        diffBadge.textContent = q.difficulty;
        meta.appendChild(diffBadge);

        card.appendChild(meta);

        const promptEl = document.createElement("p");
        promptEl.className = "sd-question-prompt";
        promptEl.textContent = q.prompt;
        card.appendChild(promptEl);

        const optionsWrap = document.createElement("div");
        optionsWrap.className = "sd-options";
        optionsWrap.setAttribute("role", "radiogroup");
        optionsWrap.setAttribute("aria-label", "Options for " + q.id);

        q.options.forEach(function (opt) {
          const btn = document.createElement("button");
          btn.type = "button";
          btn.className = "sd-option";
          btn.setAttribute("role", "radio");
          btn.setAttribute("data-option-id", opt.id);
          btn.setAttribute("aria-checked", selectedId === opt.id ? "true" : "false");

          if (isSubmitted) {
            btn.disabled = true;
            if (opt.id === q.correctId) {
              btn.classList.add("is-correct-choice");
            } else if (opt.id === selectedId) {
              btn.classList.add("is-wrong-choice");
            }
          } else if (selectedId === opt.id) {
            btn.classList.add("is-selected");
          }

          const keySpan = document.createElement("span");
          keySpan.className = "sd-option__key";
          keySpan.textContent = opt.id.toUpperCase();

          const textSpan = document.createElement("span");
          textSpan.textContent = opt.text;

          btn.appendChild(keySpan);
          btn.appendChild(textSpan);

          btn.addEventListener("click", function () {
            if (isSubmitted) return;
            pendingSelections[q.id] = opt.id;
            renderQuestions();
          });

          optionsWrap.appendChild(btn);
        });

        card.appendChild(optionsWrap);

        const actions = document.createElement("div");
        actions.className = "sd-actions";

        if (!isSubmitted) {
          const checkBtn = document.createElement("button");
          checkBtn.type = "button";
          checkBtn.className = "sd-btn sd-btn--primary";
          checkBtn.setAttribute("data-action", "check");
          checkBtn.disabled = !selectedId;
          checkBtn.textContent = "Check Answer";
          checkBtn.addEventListener("click", function () {
            const result = gradeAnswer(q, pendingSelections[q.id]);
            if (!result.valid) return;
            progress[q.id] = {
              submitted: true,
              selectedId: result.selectedOption.id,
              isCorrect: result.isCorrect
            };
            saveProgress(progress);
            updateStats();
            renderQuestions();
          });
          actions.appendChild(checkBtn);
        } else {
          const retryBtn = document.createElement("button");
          retryBtn.type = "button";
          retryBtn.className = "sd-btn";
          retryBtn.setAttribute("data-action", "retry");
          retryBtn.textContent = "Try Again";
          retryBtn.addEventListener("click", function () {
            delete progress[q.id];
            delete pendingSelections[q.id];
            saveProgress(progress);
            updateStats();
            renderQuestions();
          });
          actions.appendChild(retryBtn);
        }

        const hintBtn = document.createElement("button");
        hintBtn.type = "button";
        hintBtn.className = "sd-btn";
        hintBtn.setAttribute("data-action", "hint");
        hintBtn.setAttribute("aria-expanded", "false");
        hintBtn.textContent = "Show Hint";

        const hintBox = document.createElement("div");
        hintBox.className = "sd-hint-box";
        hintBox.hidden = true;
        hintBox.textContent = q.hint;

        hintBtn.addEventListener("click", function () {
          const isHidden = hintBox.hidden;
          hintBox.hidden = !isHidden;
          hintBtn.setAttribute("aria-expanded", isHidden ? "true" : "false");
          hintBtn.textContent = isHidden ? "Hide Hint" : "Show Hint";
        });

        actions.appendChild(hintBtn);
        card.appendChild(actions);
        card.appendChild(hintBox);

        if (isSubmitted) {
          const result = gradeAnswer(q, selectedId);
          const fb = document.createElement("div");
          fb.className = "sd-feedback " + (result.isCorrect ? "sd-feedback--correct" : "sd-feedback--incorrect");
          fb.setAttribute("role", "status");

          const title = document.createElement("p");
          title.className = "sd-feedback__title";
          title.textContent = result.isCorrect
            ? "Correct (" + result.correctOption.id.toUpperCase() + ")"
            : "Not quite — you chose " + result.selectedOption.id.toUpperCase() + ", best answer is " + result.correctOption.id.toUpperCase();
          fb.appendChild(title);

          const body = document.createElement("p");
          body.className = "sd-feedback__body";
          body.textContent = q.explanation;
          fb.appendChild(body);

          if (!result.isCorrect && result.selectedOption) {
            const whyWrong = document.createElement("p");
            whyWrong.className = "sd-feedback__selected";
            whyWrong.textContent =
              "Why " + result.selectedOption.id.toUpperCase() + " falls short: " + result.selectedOption.rationale;
            fb.appendChild(whyWrong);
          }

          const followup = document.createElement("details");
          followup.className = "sd-followup";
          const summary = document.createElement("summary");
          summary.textContent = q.followUpQuestion;
          const answerP = document.createElement("p");
          answerP.textContent = q.followUpAnswer;
          followup.appendChild(summary);
          followup.appendChild(answerP);
          fb.appendChild(followup);

          card.appendChild(fb);
        }

        listEl.appendChild(card);
      });
    }

    resetBtn.addEventListener("click", function () {
      progress = {};
      Object.keys(pendingSelections).forEach(function (k) {
        delete pendingSelections[k];
      });
      saveProgress(progress);
      updateStats();
      renderQuestions();
    });

    renderFilters();
    updateStats();
    renderQuestions();
  }

  function bootstrap() {
    if (typeof document === "undefined") return;
    initEstimator(document.getElementById("sd-capacity-estimator"));
    initPracticeLab(document.getElementById("sd-practice-lab"));
  }

  if (typeof document !== "undefined") {
    if (document.readyState === "loading") {
      document.addEventListener("DOMContentLoaded", bootstrap);
    } else {
      bootstrap();
    }
  }

  return {
    QUESTIONS: QUESTIONS,
    calculateCapacity: calculateCapacity,
    formatNumber: formatNumber,
    formatBytes: formatBytes,
    gradeAnswer: gradeAnswer,
    initEstimator: initEstimator,
    initPracticeLab: initPracticeLab,
    bootstrap: bootstrap
  };
});
