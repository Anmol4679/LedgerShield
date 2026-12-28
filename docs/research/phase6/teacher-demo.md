# Phase 6 teacher demo

1. Open the local dashboard at [127.0.0.1:5173](http://127.0.0.1:5173) using a bank reviewer credential. The [Phase 5 startup guide](../../teacher-demo.md#start-the-services) lists the required local services.
2. In **ML Analytics**, compare the original Phase 4A report with **Phase 6 model evaluation**. Expand **Show benchmark figures**. Explain that the new holdout uses a new synthetic seed with the existing simulator, while the deployed forest still uses its original artifact.
3. Open the ablation chart and compare each single feature group against the same transaction-only forest. In the threshold chart, point to the dashed operational cutoff. Discuss how precision, recall and review workload change as the cutoff moves.
4. In **System Health**, distinguish the live services at the top from the recorded single-host benchmark. Expand the benchmark figures. Compare throughput and commit latency at 1, 2, 4 and 8 clients. Then show the separate shared-sender trials and the invalid validation counts.
5. If a live illustration is useful, rerun the [browser payment demo](../../teacher-demo.md#walkthrough). Review a held synthetic payment with the two bank principals. Show report verification and the modified-copy result. The Phase 6 research metrics stay offline and do not alter that decision.

Use the [evaluation report](README.md#reproduce) to reproduce the benchmark and generate the charts after the session. A full run submits bounded synthetic workload transactions and keeps them in the ledger. For a presentation, use the recorded artifacts so results remain comparable and the dashboard can demonstrate live behavior separately.
