"""Offline synthetic payment panels. Scenario membership defines the simulated labels."""

import hashlib
import json
from dataclasses import asdict, dataclass
from datetime import UTC, datetime
from pathlib import Path

import numpy as np
import pandas as pd

SPLITS = ("train", "validation", "test")
SETTLEMENT_STATUSES = ("SETTLED", "HOLD", "REJECTED", "AWAITING_ASSESSMENTS")
GENERATOR_VERSION = "synthetic-panels-v1"


@dataclass(frozen=True)
class DatasetConfig:
    count: int = 15_000
    accounts_per_panel: int = 260
    seed: int = 339
    test_seed: int = 7207
    suspicious_episode_rate: float = 0.13

    def validate(self):
        if not 300 <= self.count <= 100_000 or not 32 <= self.accounts_per_panel <= 10_000:
            raise ValueError("Use 300–100000 transactions and 32–10000 accounts per panel")
        if min(self.seed, self.test_seed) < 0 or self.seed == self.test_seed or not 0.03 <= self.suspicious_episode_rate <= 0.5:
            raise ValueError("Use distinct nonnegative seeds and a suspicious episode rate between 0.03 and 0.5")


def utc_text(epoch: int) -> str:
    return datetime.fromtimestamp(epoch, UTC).strftime("%Y-%m-%dT%H:%M:%S.000000000Z")


def episode_pairs(rng, accounts: int, suspicious: bool):
    names = ("chain", "circle", "fan_in", "fan_out", "forward")
    kind = str(rng.choice(names)) if suspicious else str(rng.choice(
        ("direct", *names), p=(0.60, 0.07, 0.04, 0.13, 0.09, 0.07),
    ))
    size = int(rng.integers(4, 8)) if kind != "forward" else 3
    if kind == "direct":
        sender = int(rng.integers(accounts))
        # The recurring merchant group competes with payments to ordinary accounts.
        pool = range(accounts // 8) if rng.random() < 0.48 else range(accounts)
        receiver = int(rng.choice([index for index in pool if index != sender]))
        return kind, [(sender, receiver)]
    nodes = rng.choice(accounts, size=size, replace=False).tolist()
    if kind in ("fan_in", "fan_out") and (not suspicious or rng.random() < 0.25):
        # Businesses are often hubs, and a suspicious motif can reuse the same hub category.
        hub = int(rng.integers(accounts // 8))
        nodes = [hub, *[node for node in nodes if node != hub]][:size]
    if kind == "fan_in":
        return kind, [(source, nodes[0]) for source in nodes[1:]]
    if kind == "fan_out":
        return kind, [(nodes[0], target) for target in nodes[1:]]
    if kind == "circle":
        return kind, list(zip(nodes, nodes[1:] + nodes[:1], strict=True))
    return kind, list(zip(nodes[:-1], nodes[1:], strict=True))


def panel(config: DatasetConfig, split: str, count: int, rng, start: int, ordinal: int):
    rows = []
    origin = start
    group = 0
    while len(rows) < count:
        suspicious = rng.random() < config.suspicious_episode_rate
        kind, pairs = episode_pairs(rng, config.accounts_per_panel, suspicious)
        origin += int(rng.integers(25, 250))
        interval = int(rng.integers(3, 160 if suspicious else 320))
        base_amount = float(rng.lognormal(mean=10.65, sigma=1.0))
        for step, (sender, receiver) in enumerate(pairs[:count - len(rows)]):
            payment = f"syn-{split}-pay-{len(rows):06d}"
            reserved_time = origin + step * interval + int(rng.integers(0, 3))
            # Timings and statuses overlap between classes. Outcomes are future information.
            status = str(rng.choice(SETTLEMENT_STATUSES, p=(0.91, 0.04, 0.035, 0.015)))
            settle_time = reserved_time + int(rng.choice(
                (rng.integers(1, 18), rng.integers(18, 90), rng.integers(90, 850)),
                p=(0.59, 0.33, 0.08),
            ))
            amount = max(100, round(base_amount * float(rng.lognormal(0, 0.21 if kind != "direct" else 0.36))))
            rows.append({
                "split": split, "episode": f"{split}-{group}", "scenario": kind, "label": int(suspicious),
                "paymentId": payment, "creationTransactionId": hashlib.sha256(f"synthetic:{payment}".encode()).hexdigest(),
                "senderAccountId": f"syn-{split}-acct-{sender:05d}",
                "receiverAccountId": f"syn-{split}-acct-{receiver:05d}",
                "senderMSP": f"Org{1 + sender % 2}MSP", "receiverMSP": f"Org{1 + receiver % 2}MSP",
                "currency": "INR", "amountPaise": amount, "status": status,
                "_reservation": reserved_time, "_settlement": settle_time if status == "SETTLED" else None,
                "settledBlockNumber": None, "settledTransactionPosition": None, "settledAt": None,
            })
        group += 1
    timeline = []
    for index, row in enumerate(rows):
        timeline.append((row["_reservation"], index, False))
        if row["_settlement"] is not None:
            timeline.append((row["_settlement"], index, True))
    for position, (epoch, index, settled) in enumerate(sorted(timeline), start=ordinal):
        block, tx_position = divmod(position, 8)
        row = rows[index]
        if settled:
            row.update(settledAt=utc_text(epoch), settledBlockNumber=block, settledTransactionPosition=tx_position)
        else:
            row.update(createdAt=utc_text(epoch), blockNumber=block, transactionPosition=tx_position)
    for row in rows:
        del row["_reservation"], row["_settlement"]
    return rows, max(event[0] for event in timeline), ordinal + len(timeline)


def generate_dataset(config: DatasetConfig) -> pd.DataFrame:
    config.validate()
    train_seed, validation_seed = np.random.SeedSequence(config.seed).spawn(2)
    sizes = (config.count * 6 // 10, config.count * 2 // 10)
    sizes += (config.count - sum(sizes),)
    start, ordinal = 1_735_689_600, 0  # 2025-01-01 UTC
    rows = []
    for split, size, seed in zip(SPLITS, sizes, (train_seed, validation_seed, config.test_seed), strict=True):
        panel_rows, end, ordinal = panel(config, split, size, np.random.default_rng(seed), start, ordinal)
        rows.extend(panel_rows)
        start = end + 2 * 86_400
    result = pd.DataFrame(rows)
    for field in ("settledBlockNumber", "settledTransactionPosition"):
        result[field] = result[field].astype("Int64")
    return result.sort_values(["blockNumber", "transactionPosition"], ignore_index=True)


def save_dataset(config: DatasetConfig, destination: Path):
    destination.parent.mkdir(parents=True, exist_ok=True)
    frame = generate_dataset(config)
    frame.to_csv(destination, index=False, lineterminator="\n")
    manifest = {"generatorVersion": GENERATOR_VERSION, "config": asdict(config),
                "datasetSha256": hashlib.sha256(destination.read_bytes()).hexdigest()}
    destination.with_suffix(".manifest.json").write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf-8")
    return frame
