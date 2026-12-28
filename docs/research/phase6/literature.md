# Literature mapping and contribution claim

The repository contains the Phase 4A research report and references to implementation documentation. No standalone literature survey, BibTeX library, or paper copies were found in the checkout. The bibliography below uses identifiable publications and distinguishes papers from implementation documentation. No source is treated as a comprehensive prior-art search.

| Paper | Existing approach | Relevant limitation for this project | Adopted or adapted component | Proposed LedgerShield contribution | Evaluation and evidence |
| --- | --- | --- | --- | --- | --- |
| Androulaki et al. [1] | Permissioned ledger with modular membership and execution, ordering, and validation. | The paper evaluates ledger infrastructure. A two-bank payment risk and review workflow is outside its reported experiments. | Fabric MSP identities, chaincode endorsement, validated commitment and MVCC. | Apply an existing Fabric execution model to a reservation and settlement policy with role-separated attestations and review. | Closed-loop commit benchmark and synchronized shared-sender validation trials. [Ledger artifact](artifacts/ledger.json) |
| Weber et al. [2] | Time-series transaction graph and graph classification on the Elliptic dataset, including logistic regression and random forests. | Their public-chain graph and illicit-transaction classification task differ from permissioned interbank reservation and settlement. | Compare conventional models with features derived from a temporal graph. | Evaluate strictly pre-reservation graph features in a synthetic account-based workflow and bind risk scores to authorized ledger attestations. | New seeded holdout, fixed forest ablation, precision–recall comparison, and a validation threshold sweep. [ML artifact](artifacts/ml.json) |
| Altman et al. [3] | Agent-based synthetic financial networks for evaluating AML models with generated ground truth. | Synthetic labels reflect simulation choices. Their calibration cannot be transferred to this repository's independent generator or workflow. | Use controlled synthetic transaction panels and known labels without customer data. | Separate model-quality evaluation from decision enforcement and evaluate both through reproducible experiments. | Episode-disjoint chronological panels, a previously unused test seed, and independently measured live relay and worker timing. [Evaluation](README.md) |

LedgerShield's proposed contribution is a reproducibly evaluated architecture linking temporal graph risk evidence to pre-settlement enforcement, separately authenticated bank attestations and tamper-evident reports. The experiments evaluate workflow invariants, predictive trade-offs and local performance. They do not establish priority, novelty of individual mechanisms, statistical independence between the banks' model scores, or real-world AML effectiveness.

## References

[1] E. Androulaki *et al.*, “Hyperledger Fabric: A distributed operating system for permissioned blockchains,” in *Proc. 13th EuroSys Conf. (EuroSys)*, Porto, Portugal, 2018, Art. no. 30, doi: 10.1145/3190508.3190538. [Author manuscript](https://web.eecs.umich.edu/~manosk/assets/papers/hyperledger-fabric.pdf)

[2] M. Weber, G. Domeniconi, J. Chen, D. K. I. Weidele, C. Bellei, T. Robinson, and C. E. Leiserson, “Anti-money laundering in Bitcoin: Experimenting with graph convolutional networks for financial forensics,” presented at the Anomaly Detection in Finance Workshop, 25th ACM SIGKDD Conf., 2019, arXiv:1908.02591. [arXiv record](https://arxiv.org/abs/1908.02591)

[3] E. Altman, J. Blanuša, L. von Niederhäusern, B. Egressy, A. Anghel, and K. Atasu, “Realistic synthetic financial transactions for anti-money laundering models,” in *Advances in Neural Information Processing Systems*, vol. 36, Datasets and Benchmarks Track, 2023, doi: 10.52202/075280-1300. [Proceedings](https://proceedings.neurips.cc/paper_files/paper/2023/hash/5f38404edff6f3f642d6fa5892479c42-Abstract-Datasets_and_Benchmarks.html)

[4] Hyperledger Fabric, “Fabric Gateway,” *Hyperledger Fabric Documentation*, release 2.5. [Documentation](https://hyperledger-fabric.readthedocs.io/en/release-2.5/gateway.html)

[5] Hyperledger Fabric, “Read-write set semantics,” *Hyperledger Fabric Documentation*, release 2.5. [Documentation](https://hyperledger-fabric.readthedocs.io/en/release-2.5/readwrite.html)
