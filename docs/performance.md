---
title: Performance
description: Latency, memory and throughput next to Cloudflare's workerd.
group: Inside
order: 11
---

On a laptop with an NVMe disk: 0.1 ms for a call to an object that reads 20 rows, 1 ms for one that writes, which is how long
the disk takes, 4 ms to create an object, 0.5 ms to wake one, 60 MB/s into R2. A cell takes 26 MB, and 0.3 MB more per object in
memory. The slowest 1% next to Cloudflare's workerd, whose V8 runs JavaScript faster:

![BLADE and workerd compared: latency, memory and throughput](bench.svg)
