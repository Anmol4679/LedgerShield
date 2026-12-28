import { useEffect, useState } from "react";
import { z } from "zod";
import { useAuth, useRead } from "./api";
import { date } from "./format";
import { Data, Empty, Panel, Table } from "./ui";

const labels: Record<string,string> = {
  "model-comparison": "Model comparison", "confusion-matrices": "Confusion matrices", "precision-recall": "Precision–recall curves",
  "roc": "ROC curves", "graph-feature-importance": "Graph model feature importance",
  "phase6-model-comparison": "Phase 6 model comparison", "phase6-ablation": "Graph feature ablation",
  "phase6-precision-recall": "Independent holdout precision–recall", "phase6-threshold-sensitivity": "Validation threshold sensitivity",
  "phase6-throughput": "Fabric validated throughput", "phase6-ledger-latency": "Commit and indexer delay",
  "phase6-contention": "Shared-sender contention", "phase6-ml-latency": "Pinned ML latency breakdown",
};

export function ResearchChart({name}:{name:string}) {
  const token = useAuth().session!.token;
  const [src,setSrc] = useState("");
  const [error,setError] = useState(false);
  const title = labels[name] ?? name;
  useEffect(() => {
    const control = new AbortController();
    let url = "";
    const base = name.startsWith("phase6-") ? "/api/research/phase6/charts/" : "/api/research/charts/";
    void fetch(base + encodeURIComponent(name), { headers: {Authorization:"Bearer " + token}, redirect:"error", signal:control.signal })
      .then(r => { if (!r.ok) throw new Error(); return r.blob(); })
      .then(blob => { if (!control.signal.aborted) { url = URL.createObjectURL(blob); setSrc(url); } })
      .catch(() => { if (!control.signal.aborted) setError(true); });
    return () => { control.abort(); if (url) URL.revokeObjectURL(url); };
  }, [name,token]);
  return <Panel title={title}>{error ? <Empty message="Chart unavailable."/> : src ? <img className="research-figure" src={src} alt={title}/>
    : <div className="skeleton" role="status" aria-label="Loading chart"><i/><i/><i/></div>}</Panel>;
}

const count = z.number().int().nonnegative();
const scores = z.object({accuracy:z.number(),precision:z.number(),recall:z.number(),f1:z.number(),
  averagePrecision:z.number(),rocAuc:z.number(),confusionMatrix:z.array(z.array(count).length(2)).length(2)});
const researchMl = z.object({operationalThreshold:count,datasetConfig:z.object({test_seed:count}),
  panels:z.object({test:z.object({rows:count,suspicious:count})}),
  models:z.record(z.string(),z.object({label:z.string(),test:scores})),
  pairedTestApDelta:z.object({observedDelta:z.number(),lower95:z.number(),upper95:z.number()}),charts:z.array(z.string())});
const latency = z.object({n:count,medianMs:z.number().nullable(),p95Ms:z.number().nullable()});
const run = z.object({valid:count,validTps:z.number(),validLatency:latency,indexDelay:latency});
const researchLedger = z.object({completedAt:z.string(), synthetic:z.array(z.object({concurrency:count,combined:run,
  stages:z.object({reservation:run, attestation:run, settlement:run})})),
  contention:z.array(z.object({concurrency:count,waves:count,mvcc:count,invalid:count})),
  ml:z.array(z.object({concurrency:count, attemptedPayments:count,verifiedPayments:count,lifecycle:latency,verificationHttp:latency})),
  charts:z.array(z.string())});
const mlPath = "/research/phase6/ml";
const ledgerPath = "/research/phase6/ledger";
const ms = (value: number | null | undefined) => value == null ? "—" : value.toFixed(1);
const fraction = (value: number) => value.toFixed(3);

function Figures({names}:{names:string[]}) {
  const [open,setOpen] = useState(false);
  return <details className="panel panel-pad" onToggle={event => setOpen(event.currentTarget.open)}>
    <summary>Show benchmark figures</summary>
    {open && (names.length ? <div className="split even research-figures">{names.map(name => <ResearchChart key={name} name={name}/>)}</div>
      : <Empty message="No measurement figures are available."/>)}
  </details>;
}

export function Phase6Models() {
  const query = useRead(mlPath,researchMl);
  const data = query.data;
  return <><Panel title="Phase 6 model evaluation">
    <Data loading={query.isPending} error={query.error} retry={query.refetch}>{data && <>
      <p className="panel-pad">Synthetic holdout of {data.panels.test.rows.toLocaleString()} payments with {data.panels.test.suspicious.toLocaleString()} labeled suspicious. Test seed {data.datasetConfig.test_seed}. The operational cutoff is {data.operationalThreshold.toLocaleString()}.</p>
      <Table columns={["Model or ablation","Accuracy","Precision","Recall","F1","Average precision","ROC-AUC","FP","FN"]}>
        {Object.entries(data.models).map(([key,{label,test}]) => <tr key={key}><td><strong>{label}</strong></td>
          {[test.accuracy,test.precision,test.recall,test.f1,test.averagePrecision,test.rocAuc].map((value,i) => <td key={i}>{fraction(value)}</td>)}
          <td>{test.confusionMatrix[0][1]}</td><td>{test.confusionMatrix[1][0]}</td></tr>)}
      </Table>
      <p className="panel-pad meta">Complete graph minus transaction-only forest average precision {fraction(data.pairedTestApDelta.observedDelta)}. Paired episode bootstrap 95% interval {fraction(data.pairedTestApDelta.lower95)} to {fraction(data.pairedTestApDelta.upper95)}.</p>
    </>}</Data>
  </Panel>{data && <Figures names={data.charts}/>}</>;
}

export function Phase6Ledger() {
  const query = useRead(ledgerPath,researchLedger);
  const data = query.data;
  return <><Panel title="Phase 6 ledger benchmark">
    <Data loading={query.isPending} error={query.error} retry={query.refetch}>{data && <>
      <p className="panel-pad">Local synthetic benchmark completed {date(data.completedAt)}. The table summarizes a recorded run. Service health uses the live checks above.</p>
      <Table columns={["Clients","Valid commits","Valid tx/s","Reservation p95 ms","Attestation p95 ms","Settlement p95 ms","Index p95 ms","Contended MVCC","ML verified","ML p95 ms"]}>
        {data.synthetic.map(({concurrency,combined,stages}) => {
          const contention = data.contention.find(row => row.concurrency === concurrency);
          const ml = data.ml.find(row => row.concurrency === concurrency);
          return <tr key={concurrency}><td>{concurrency}</td><td>{combined.valid}</td><td>{combined.validTps.toFixed(2)}</td>
            <td>{ms(stages.reservation.validLatency.p95Ms)}</td><td>{ms(stages.attestation.validLatency.p95Ms)}</td>
            <td>{ms(stages.settlement.validLatency.p95Ms)}</td><td>{ms(combined.indexDelay.p95Ms)}</td><td>{contention?.mvcc ?? "—"}</td>
            <td>{ml ? ml.verifiedPayments + " / " + ml.attemptedPayments : "—"}</td><td>{ms(ml?.lifecycle.p95Ms)}</td></tr>;
        })}
      </Table>
    </>}</Data>
  </Panel>{data && <Figures names={data.charts}/>}</>;
}
